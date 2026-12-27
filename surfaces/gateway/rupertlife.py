"""Read-only RupertLife adapter. Upstream credentials never enter tablet payloads."""
import json, re, ssl, urllib.request
from datetime import datetime, timezone
from urllib.parse import urlsplit
from server import private_json, valid_interface
import protocol_validators as pv

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def text(value, limit=160):
    if not isinstance(value,str): return ''
    value=' '.join(value.split())
    encoded=value.encode('utf-16-le',errors='replace')
    return value if len(encoded)<=limit*2 else encoded[:(limit-1)*2].decode('utf-16-le',errors='ignore')+'…'

def stamp(value):
    if value is None: return 'unavailable'
    if not isinstance(value,str) or len(value)>40: raise ValueError('timestamp')
    when=datetime.fromisoformat(value.replace('Z','+00:00'))
    if when.tzinfo is None: raise ValueError('timestamp zone')
    return when.astimezone(timezone.utc).strftime('%b %d %H:%M UTC')

def render(feed, notifications, fetched_at, stale=False, fixture=False):
    if not isinstance(feed,dict) or not isinstance(feed.get('insights'),list) or len(feed['insights'])>5: raise ValueError('feed shape')
    if not isinstance(notifications,dict) or not isinstance(notifications.get('items'),list) or len(notifications['items'])>50: raise ValueError('notification shape')
    controls=[]
    def add(label): controls.append({'id':f'line-{len(controls)}','type':'text','label':text(label) or 'No text supplied'})
    add(('FIXTURE PREVIEW · ' if fixture else '')+('STALE · showing last successful fetch' if stale else 'Read-only RupertLife display'))
    add('Fetched: '+stamp(fetched_at))
    add('Brain tick: '+stamp(feed.get('lastTickAt')))
    add('Latest feed item: '+stamp(feed.get('lastInsightAt')))
    add(f"Latest feed · showing {min(3,len(feed['insights']))} of {len(feed['insights'])}")
    if not feed['insights']: add('No feed entries returned')
    for item in feed['insights'][:3]:
        if not isinstance(item,dict) or not isinstance(item.get('title'),str) or not isinstance(item.get('message'),str): raise ValueError('feed entry')
        add(item['title'] or 'Untitled entry'); add(item['message'])
    add(f"Recent notifications · showing {min(3,len(notifications['items']))} of {len(notifications['items'])}")
    if not notifications['items']: add('No notifications returned')
    for item in notifications['items'][:3]:
        if not isinstance(item,dict) or not isinstance(item.get('content'),str): raise ValueError('notification entry')
        add(stamp(item.get('deliveredAt'))+' · '+text(item.get('channel'),24)); add(item['content'])
    return valid_interface({'version':1,'title':'RupertLife · status','controls':controls})

def rupert_surface_v1(payload):
    """Translate versioned domain data into this client's existing display model. The document
    is checked against its contract (protocol/schemas/rupert-surface-integration-v1.json) first."""
    pv.check('rupert-surface-integration-v1','status',payload)
    if not isinstance(payload,dict) or type(payload.get('version')) is not int or payload['version']!=1:
        raise ValueError('unsupported Rupert Surface integration version')
    if not isinstance(payload.get('generatedAt'),str): raise ValueError('integration generation time')
    stamp(payload['generatedAt']);stamp(payload['lastBrainTickAt'])
    entries=payload['feed'];notifications=payload['notifications']
    if not isinstance(entries,list) or len(entries)>5 or not isinstance(notifications,list) or len(notifications)>10:
        raise ValueError('integration item bounds')
    def field(item,key,maximum):
        value=item[key]
        if not isinstance(value,str) or len(value)>maximum: raise ValueError('integration text bounds')
        return value
    feed=[];notes=[]
    for item in entries:
        if not isinstance(item,dict): raise ValueError('integration feed item')
        field(item,'id',1500);stamp(item['createdAt'])
        feed.append({'title':field(item,'title',160),'message':field(item,'body',1024)})
    for item in notifications:
        if not isinstance(item,dict): raise ValueError('integration notification item')
        field(item,'id',1500);stamp(item['deliveredAt'])
        notes.append({'channel':field(item,'channel',64),'content':field(item,'body',1024),'deliveredAt':item['deliveredAt']})
    return ({'insights':feed,'lastTickAt':payload['lastBrainTickAt'],'lastInsightAt':entries[0]['createdAt'] if entries else None},{'items':notes})

class RupertLife:
    def __init__(self,path,cache_path=None):
        cfg=private_json(path)
        if set(cfg) not in ({'base_url','token'},{'base_url','token','contract'}): raise ValueError('adapter config')
        self.contract=cfg.get('contract','bridge-read-v0')
        if self.contract not in ('bridge-read-v0','rupert-surface-v1'): raise ValueError('adapter contract')
        url=urlsplit(cfg['base_url'])
        if url.scheme!='https' or not url.hostname or not re.fullmatch(r'[a-z0-9-]{1,63}\.cloudfunctions\.net',url.hostname) or url.path not in ('','/') or url.query or url.fragment or url.username or url.password or url.port not in (None,443): raise ValueError('upstream URL')
        self.base=cfg['base_url'].rstrip('/')
        self.token=cfg['token']
        if not isinstance(self.token,str) or not 16<=len(self.token)<=4096 or not self.token.isascii() or '\r' in self.token or '\n' in self.token: raise ValueError('upstream credential')
        self.opener=urllib.request.build_opener(NoRedirect(),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.last=None
        self.cache=None
        if cache_path:
            from display_cache import DisplayCache, source_fingerprint
            self.cache=DisplayCache(cache_path,source_fingerprint(self.base if self.contract=='bridge-read-v0' else self.base+'\0'+self.contract,self.token))
            try:
                record=self.cache.load()
                if record:
                    if record['interface']['controls'][1]['label'] != 'Fetched: '+stamp(record['fetched_at']):
                        raise ValueError('cache fetch time mismatch')
                    self.last=(record['interface'],record['fetched_at'])
            except (OSError,ValueError,TypeError,UnicodeError):
                print(json.dumps({'event':'source_cache_rejected'}),flush=True)

    def cached_interface(self):
        if self.last is None: return None
        interface=json.loads(json.dumps(self.last[0]))
        interface['controls'][0]['label']='STALE · showing last successful fetch'
        return interface
    def get(self,endpoint):
        allowed=('getRupertSurfaceStatusV1',) if self.contract=='rupert-surface-v1' else ('getBrainInsights','getNotificationLog')
        if endpoint not in allowed: raise ValueError('endpoint not allowed')
        req=urllib.request.Request(self.base+'/'+endpoint,headers={'Authorization':'Bearer '+self.token,'Accept':'application/json'},method='GET')
        with self.opener.open(req,timeout=10) as response:
            if response.status!=200 or response.headers.get_content_type()!='application/json': raise ValueError('upstream response')
            raw=response.read(262145)
            if len(raw)>262144: raise ValueError('upstream response too large')
        return json.loads(raw)
    def refresh(self):
        try:
            if self.contract=='rupert-surface-v1':
                feed,notes=rupert_surface_v1(self.get('getRupertSurfaceStatusV1'))
            else:
                feed=self.get('getBrainInsights'); notes=self.get('getNotificationLog')
            fetched=datetime.now(timezone.utc).isoformat()
            interface=render(feed,notes,fetched)
        except Exception:
            # Do not log HTTP errors or bodies: they can contain personal content.
            cached=self.cached_interface()
            if cached is not None: return cached,False
            return valid_interface({'version':1,'title':'RupertLife · status','controls':[{'id':'offline','type':'text','label':'RupertLife unavailable · no successful fetch yet'}]}),False
        self.last=(interface,fetched)
        if self.cache:
            try:self.cache.save(interface,fetched)
            except (OSError,ValueError,TypeError):
                # A storage failure must not mislabel a successful live fetch as stale.
                print(json.dumps({'event':'source_cache_write_failed'}),flush=True)
        return interface,True
