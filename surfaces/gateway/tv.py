"""Opt-in one-TV key adapter. Enabled only by explicit private configuration.

A tablet sends one named key at a time. The names, and what each one asks Home Assistant to
do, are fixed in KEYS below: the tablet cannot name a service, an entity or a key code, and the
private configuration can only choose a subset of these names for its one TV.

EXTRA_KEYS are a few more names that do not exist for a gateway unless it is started with
them (--tv-extra-keys). Without that option the list is KEYS and nothing else, exactly as
before: a private configuration that names an extra key is refused.

Keys go through one ordered lane per TV: requests begin in order and a minimum interval
apart, a short bounded queue, and a queued key that has waited too long is dropped, not sent
late. Nothing is ever sent twice. See protocol/tv-keys-v1.md.

Home Assistant's Samsung integration answers each key a fixed second after it has already
gone to the TV (the library's key-press delay), so waiting for one answer before sending the
next key held the lane to one key a second. A few ordinary keys may therefore be awaiting
their answers at once. A power key still goes alone.

Whether the TV is on is asked once, at the moment of a tap that depends on it (an app key, On):
of the TV itself where its local API is configured, because Home Assistant's state trailed a
wake by 10 to 20 seconds, and otherwise of Home Assistant as before (Tv.on_now). An app
tapped on a TV that says standby turns the TV on first and then goes (Tv.rouse). After
a power-on, ONE request the TV is not yet on for is held and tried once more, the read and then
the send (Tv.hold); a newer tap takes its place. Nothing reads the TV
on a timer, nothing is held past a session's end or a restart, and a held request is still sent
at most once.
"""
import asyncio,collections,concurrent.futures,datetime,json,os,re,ssl,threading,time,urllib.error,urllib.parse,urllib.request
import protocol_validators as pv

def _remote(code):return ('remote','send_command',{'command':[code]})
# name -> (which entity, Home Assistant service, extra service data). The remote codes are the
# Samsung integration's own key names.
KEYS={
    # On is the ordinary power key, sent only while the TV reports off (ONLY_WHEN_OFF). In
    # standby a paired Samsung TV keeps its remote channel open and wakes to this key; it did
    # not wake to any wake packet or to Home Assistant's turn_on, which only sends one. The key
    # is a toggle, so the gate is what keeps On from ever turning a TV off.
    'power_on':_remote('KEY_POWER'),
    'power_off':('media_player','turn_off',{}),
    'power_toggle':_remote('KEY_POWER'),
    'volume_up':('media_player','volume_up',{}),
    'volume_down':('media_player','volume_down',{}),
    'mute_on':('media_player','volume_mute',{'is_volume_muted':True}),
    'mute_off':('media_player','volume_mute',{'is_volume_muted':False}),
    'mute_toggle':_remote('KEY_MUTE'),
    'up':_remote('KEY_UP'),'down':_remote('KEY_DOWN'),'left':_remote('KEY_LEFT'),'right':_remote('KEY_RIGHT'),
    'ok':_remote('KEY_ENTER'),'back':_remote('KEY_RETURN'),'home':_remote('KEY_HOME'),
    'play':('media_player','media_play',{}),
    'pause':('media_player','media_pause',{}),
    'channel_up':_remote('KEY_CHUP'),'channel_down':_remote('KEY_CHDOWN'),
    'source':_remote('KEY_SOURCE'),
}
# Opt-in keys. None of these is in the allowlist of a gateway that was not started with it
# (--tv-extra-keys NAME,NAME): there it cannot be configured, offered, asked for or sent.
#
# Tried on one TV with a person watching: fast-forward and rewind scan until play is pressed,
# as on the TV's own remote; play/pause pauses, resumes and ends a scan.
# This table is the one place each code is written.
EXTRA_KEYS={
    'rewind':_remote('KEY_REWIND'),             # works on the TV tried
    'fast_forward':_remote('KEY_FF'),           # works on the TV tried
    'play_pause':_remote('KEY_PLAY_BACK'),      # works on the TV tried
}
# Streaming apps, also opt-in. Each opens one app through the TV's OWN local API (port 8001,
# POST /api/v2/applications/<Tizen app id>), not through Home Assistant: a TV that ignored Home
# Assistant's launch requests (by listed name and by id) opened YouTube at once from this request,
# and its per-app status (GET of the same path) said which app was in front (`visible`). A gateway
# with an app key needs the TV's address in its private configuration (`tv.local_api.host`).
# An app key is sent only when a read made just before sending says the TV is on (Tv.on_now: the
# TV itself where it answers, else Home Assistant); otherwise it ends unavailable, unsent. All
# seven ids were read back from one TV that had the apps installed.
APPS={
    'app_hulu':('Hulu','3201601007625'),
    'app_netflix':('Netflix','3201907018807'),
    'app_prime':('Prime Video','3201910019365'),
    'app_hbo':('HBO Max','3202301029760'),
    'app_disney':('Disney+','3201901017640'),
    'app_plex':('Plex','3201512006963'),
    'app_youtube':('YouTube','111299001912'),
}
EXTRA_KEYS.update({key:('local','launch',{'app':app_id}) for key,(_,app_id) in APPS.items()})

def extra_keys(names):
    """The opt-in keys a gateway was started with, checked, in the order given. Anything that
    is not a name in EXTRA_KEYS, or a name twice, is a ValueError."""
    if isinstance(names,str) or not isinstance(names,(list,tuple)):raise ValueError('TV extra keys')
    for name in names:
        if not isinstance(name,str) or name not in EXTRA_KEYS:raise ValueError('TV extra keys: not one of '+', '.join(EXTRA_KEYS))
    if len(set(names))!=len(names):raise ValueError('TV extra keys: a key is named twice')
    return tuple(names)

def parse_extra_keys(text):
    """The --tv-extra-keys value, 'name,name'. Strict: no spaces and no empty item."""
    if not isinstance(text,str) or not text:raise ValueError('TV extra keys: name,name')
    return extra_keys(text.split(','))

# Keys whose effect Home Assistant can report back: (state field, value it should reach).
EXPECT={'power_on':('power',True),'power_off':('power',False),'mute_on':('muted',True),'mute_off':('muted',False)}
# Sent only when a read made just before sending says the TV is off (Tv.on_now).
ONLY_WHEN_OFF=('power_on',)
# Sent only when a read made just before sending says the TV is on (Tv.on_now).
ONLY_WHEN_ON=tuple(APPS)
# A power key is answered only once the TV has dealt with it: 2.5 s when it woke the TV.
SLOW=('power_on','power_off','power_toggle')
# Keys after which no app is in front: the TV's home screen, its inputs, or off.
LEAVES_APP=('home','source','power_off')
# Keys that change something Home Assistant may report, without a value to wait for.
TOGGLES=('power_toggle','mute_toggle')
# An explicit mute is only truthful while the TV reports whether it is muted.
NEEDS_MUTE_STATE=('mute_on','mute_off')
# Not sent: refused (lane full, or not offered right now), expired (waited too long, or an
# earlier key's result was uncertain), unavailable. Sent: Home Assistant accepted the request;
# this is not proof the TV acted. unknown: the request may or may not have reached the TV.
# confirmed / unconfirmed: a later, fresh report did or did not reach the expected state.
OUTCOMES=('refused','expired','unavailable','sent','unknown','confirmed','unconfirmed')
UNKNOWN={'available':False,'power':None,'muted':None}

def trace(stage,**fields):
    """Content-free diagnostics: no entity, credential, payload or exception text."""
    record={'event':'tv_trace','stage':stage,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'mono_ms':round(time.monotonic()*1000)}
    allowed={'action_id','key','outcome','error','http_status','queue_ms','elapsed_ms','available','power','muted','source','reason'}
    record.update({k:v for k,v in fields.items() if k in allowed and (v is None or type(v) in (bool,int,float,str))})
    try:print(json.dumps(record,separators=(',',':')),flush=True)
    except OSError:pass # Logging must never change key delivery.

def failure(exc):
    if isinstance(exc,urllib.error.HTTPError):return {'error':'http','http_status':exc.code}
    if isinstance(exc,TimeoutError):return {'error':'timeout'}
    if isinstance(exc,urllib.error.URLError):return {'error':'connection'}
    return {'error':'backend'}

def no_answer(exc):
    """True when a read of the TV got no answer at all: no connection, or a timeout. An HTTP
    error or a malformed body is an answer, and leaves Home Assistant's word in charge."""
    if isinstance(exc,urllib.error.HTTPError):return False
    return isinstance(exc,(OSError,urllib.error.URLError))

class NotSent(Exception):
    """The gateway's own power key (tv_power.py): nothing reached the TV."""

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

class LocalTv:
    """The TV's own local API: open an app, say which one is in front, and say whether the TV
    is on. Plain HTTP on the home network to the one address in the private configuration, no
    redirects, no proxy. Nothing it returns is logged."""
    def __init__(self,host,port=8001):
        if not isinstance(host,str) or not re.fullmatch(r'[0-9]{1,3}(\.[0-9]{1,3}){3}',host) or any(int(p)>255 for p in host.split('.')):
            raise ValueError('TV local API address')
        if type(port) is not int or not 1<=port<=65535:raise ValueError('TV local API port')
        self.base='http://%s:%d/api/v2/applications/'%(host,port)
        self.device='http://%s:%d/api/v2/'%(host,port)
        self.opener=lambda:urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}))
        self.reader=self.opener();self.senders=threading.local()
    def status(self,app_id,timeout=3):
        """(running, visible) for one installed app; None if the TV says it is not installed."""
        try:
            with self.reader.open(self.base+app_id,timeout=timeout) as response:raw=response.read(4097)
        except urllib.error.HTTPError as exc:
            if exc.code==404:return None
            raise
        if len(raw)>4096:raise ValueError('response bounds')
        data=json.loads(raw)
        if not isinstance(data,dict) or data.get('id')!=app_id:raise ValueError('app identity')
        return (data.get('running') is True,data.get('visible') is True)
    def power(self,timeout=1.5):
        """What the TV itself says of its power, in one read of its own description (`device`,
        `PowerState`): True for `on`, False for `standby`, None for anything else. A TV that
        does not answer in time raises. The time is short because a tap is waiting on it: the
        caller then asks Home Assistant instead, as it did before this read existed."""
        with self.reader.open(self.device,timeout=timeout) as response:raw=response.read(65537)
        if len(raw)>65536:raise ValueError('response bounds')
        data=json.loads(raw)
        device=data.get('device') if isinstance(data,dict) else None
        state=device.get('PowerState') if isinstance(device,dict) else None
        if state not in ('on','standby'):           # which word it is has never been seen: kept for the record
            trace('power_word',word=state if isinstance(state,str) and re.fullmatch('[A-Za-z_-]{1,20}',state) else 'missing' if state is None else 'other')
        return {'on':True,'standby':False}.get(state) if isinstance(state,str) else None
    def close(self,app_id,timeout=4):
        """One request to close one app (DELETE). Returning means the TV answered 200."""
        if getattr(self.senders,'http',None) is None:self.senders.http=self.opener()
        with self.senders.http.open(urllib.request.Request(self.base+app_id,method='DELETE'),timeout=timeout) as response:
            status=response.status;response.read(257)
        if status!=200:raise ValueError('close not accepted')
    def launch(self,app_id,timeout=8):
        """One request to open one app. Returning means the TV accepted it."""
        if getattr(self.senders,'http',None) is None:self.senders.http=self.opener()
        with self.senders.http.open(urllib.request.Request(self.base+app_id,data=b'',method='POST'),timeout=timeout) as response:
            raw=response.read(257)
        if raw.strip()!=b'true':raise ValueError('launch not accepted')

class HomeAssistantTv:
    """Blocking Home Assistant calls for one TV. read() is called from one worker thread and
    send() from a few, so reads have one connection opener and each sending thread its own."""
    def __init__(self,base_url,token,media_player,remote,allow_local_http=False,extra=(),local=None):
        # What this adapter can send: KEYS, and the opt-in keys its gateway was started with.
        self.keys={**KEYS,**{name:EXTRA_KEYS[name] for name in extra_keys(extra)}}
        self.local=local
        if self.local is None and any(self.keys[k][0]=='local' for k in self.keys):raise ValueError('an app key needs the TV local API address')
        self.app_keys=tuple(k for k in self.keys if k in APPS)
        u=urllib.parse.urlsplit(base_url)
        if u.scheme not in ('https','http') or not u.hostname or u.username or u.password or u.query or u.fragment or u.path not in ('','/'):
            raise ValueError('Home Assistant base URL')
        if u.scheme=='http' and not allow_local_http:raise ValueError('HTTP requires explicit trusted-LAN configuration')
        if not isinstance(token,str) or not token or '\n' in token or '\r' in token:raise ValueError('token')
        if not isinstance(media_player,str) or not re.fullmatch(r'media_player\.[a-z0-9_]{1,128}',media_player):raise ValueError('media player entity')
        if not isinstance(remote,str) or not re.fullmatch(r'remote\.[a-z0-9_]{1,128}',remote):raise ValueError('remote entity')
        self.base=base_url.rstrip('/');self.token=token
        self.entities={'media_player':media_player,'remote':remote}
        opener=lambda:urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.reader=opener();self.opener=opener;self.senders=threading.local()
    def request(self,http,path,payload,timeout):
        data=None if payload is None else json.dumps(payload).encode()
        req=urllib.request.Request(self.base+path,data=data,headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json'})
        with http.open(req,timeout=timeout) as response:
            raw=response.read(65537)
            if len(raw)>65536:raise ValueError('response bounds')
            return json.loads(raw)
    def read(self,timeout=3):
        """What Home Assistant reports now. Anything but a plain on or off is not available."""
        entity=self.entities['media_player']
        data=self.request(self.reader,'/api/states/'+entity,None,timeout)
        if not isinstance(data,dict) or data.get('entity_id')!=entity:raise ValueError('state identity')
        if data.get('state') not in ('on','off'):return dict(UNKNOWN)
        attributes=data.get('attributes') if isinstance(data.get('attributes'),dict) else {}
        muted=attributes.get('is_volume_muted')
        return {'available':True,'power':data['state']=='on','muted':muted if type(muted) is bool else None}
    def send(self,key,timeout=None):
        """One service request for one key. Returning means Home Assistant accepted it."""
        domain,service,extra=self.keys[key]
        if domain=='local':
            self.local.launch(extra['app']);return
        if timeout is None:timeout=8 if key in SLOW or key in ONLY_WHEN_ON else 3
        if getattr(self.senders,'http',None) is None:self.senders.http=self.opener()
        self.request(self.senders.http,'/api/services/%s/%s'%(domain,service),{'entity_id':self.entities[domain],**extra},timeout)

    def power(self):
        """The TV's own word on whether it is on (LocalTv.power), or None where the room has no
        local API configured. A failed read raises. Only ever called for a tap (Tv.on_now)."""
        return None if self.local is None else self.local.power()
    def nudge(self):
        """A wake packet for a TV that does not answer on the network: Home Assistant's
        turn_on, which for these TVs sends only that packet and no key. Not a toggle: a TV that
        is on takes no notice of it."""
        if getattr(self.senders,'http',None) is None:self.senders.http=self.opener()
        self.request(self.senders.http,'/api/services/media_player/turn_on',{'entity_id':self.entities['media_player']},4)
    def front(self):
        """The app key of the opted-in app the TV shows now, or None. A failed read raises."""
        for key in self.app_keys:
            status=self.local.status(APPS[key][1])
            if status is not None and status[1]:return key
        return None

RECENT_MAX=8
def utc_now():return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
def valid_recents(data,apps):
    """The recents file: {"version":1,"recent":[{"app","at"}],"pins":[{"label","app"}]}, every app
    one of this TV's app keys. Pins are written by hand on the gateway, never by a tablet."""
    pv.check('tv-keys-v1','tv_recents_file',data,{'apps':list(apps)})
    return {'version':1,'recent':[dict(r) for r in data['recent']],'pins':[dict(p) for p in data['pins']]}

Item=collections.namedtuple('Item','device writer action key queued')

class Tv:
    """One TV: its reported state, the keys it offers, and the ordered lane its keys go through."""
    # The wait after a power-on. Seconds.
    # wake_window: how long after a power-on went out a request the TV is not yet on for is
    #   held instead of ending unavailable. 20: Home Assistant itself reported one TV on within
    #   20 s of the key and another at 12, so a TV that is coming on is on by then; later than
    #   that, not on is the honest answer.
    # hold_delay: how long the one held request waits for its second attempt. 4: with the key's
    #   own answer (2.5 s) that is 6 to 7 s after the tap on power, and the result still reaches
    #   the tablet before it gives a key up at 8 s (tv_result_timeout_ms).
    # own_lag: how long the TV's own "on" stands against Home Assistant's "off" in the row. 30:
    #   past the slowest report measured (Home Assistant said on 10 to 20 s after the key), and
    #   bounded so a TV turned off by another hand is shown off again.
    wake_window=20.0;hold_delay=4.0;own_lag=30.0
    # The power key sent by the gateway itself (tv_power.py; a room asks with --tv-direct-power).
    # own_looks: after such a key the TV itself is asked whether it got there, at these gaps
    #   and no more: on at 3, 7 and 12 s (it said on within 6 s of the key on 2026-12-11), off
    #   at 1.5 and 4 s. The first answer that agrees is the key's `confirmed`; none is
    #   `unconfirmed`. Looks for one tap, each once: never a timer on the TV.
    # off_window: how long after our own power-off the TV may still say on while it goes down.
    #   A power-on tapped in that time waits `off_settle` seconds and asks once more.
    own_looks={'power_on':(3.0,4.0,5.0),'power_off':(1.5,2.5)}
    off_window=6.0;off_settle=2.0
    # A tap that needs the TV on turns it on first. See rouse().
    # reach_looks: a TV that did not answer is sent a wake packet and asked again at these gaps.
    # wake_looks: after a power key the TV is asked at these gaps whether it is on; one group per
    #   key, so two keys at most, the second only if the TV still says standby 10 s after the
    #   first (both TVs said on within 8 s of a key that reached them; Home Assistant drops keys
    #   for about 20 s after it turned a TV off, and says it sent them).
    #   One TV said on only 22 s after its key: the second group reaches 24 s.
    # ready_settle: from the TV saying on to the app being sent.
    reach_looks=(1.0,2.0,2.0,3.0)
    wake_looks=((2.0,)*5,(2.0,)*7)
    ready_settle=3.0
    # ha_deaf: how long Home Assistant drops keys after it turned a TV off, still answering that it
    #   sent them. A key that goes through it waits that long after our own power-off; the
    #   gateway's own power key does not.
    ha_deaf=20.0
    # key_stands: how long our own power-on key stands against Home Assistant's off, for a TV that
    #   answers with neither on nor standby. The key is a toggle, and on one such TV a tap turned
    #   it on and the next turned it off: it still gave neither word, and Home Assistant still
    #   said off. In this time such a TV is taken to be on and is sent no key. Past it Home
    #   Assistant's off counts again, so a TV the key never reached is not stuck off.
    key_stands=180.0
    said=None       # the TV's own word at the newest tap that asked: True, False or None
    rousing=None    # the task turning the TV on for a tap (rouse), or None
    give_up=False   # a power-off was tapped while the TV was being turned on: no more keys for it
    power_key=None  # async (): one KEY_POWER over the gateway's own connection, or None (Home Assistant sends it)
    own_off=None    # loop time the TV itself last said standby while Home Assistant still said on
    off_sent=None   # loop time our own power-off last went out
    ha_power=None   # Home Assistant's own last word on power, before the TV's word is laid over it
    woke=None       # loop time a power-on last went out, or None
    held=None       # (Item, the task of its second attempt): never more than this one request
    second=None     # the action id on its second attempt: it is not held again
    own_on=None     # loop time the TV itself last said on while Home Assistant had not yet
    # loop time the TV last did not answer the gateway's one read while Home Assistant said off:
    # the row says unknown (power null) until the TV or Home Assistant says on, or the TV answers.
    # Nothing is held back for it: the person can see the TV. The tablet shows a small mark.
    quiet=None
    silent=False    # the newest read made for a tap (own_word) got no answer from the TV at all
    def __init__(self,config,adapter=None,interval=.25,expiry=1.0,depth=4,confirm=(1,1,2,2,3,3,4,4),overlap=4,extra=(),recents=None,follow_front=True,power_key=None):
        # The names this gateway knows: KEYS, and the opt-in keys it was started with. An
        # opt-in key must also be listed in the private configuration, like any other key,
        # so the option and the configuration never say two different things.
        extra=extra_keys(extra);known=tuple(KEYS)+extra
        if not isinstance(config,dict) or set(config)!={'base_url','token','allow_local_http','allowed_devices','tv'}:raise ValueError('TV config fields')
        tv=config['tv']
        if not isinstance(tv,dict) or set(tv)-{'local_api'}!={'id','media_player','remote','keys'}:raise ValueError('TV fields')
        local=None
        if 'local_api' in tv:
            if not isinstance(tv['local_api'],dict) or set(tv['local_api'])!={'host'}:raise ValueError('TV local API fields')
            local=LocalTv(tv['local_api']['host'])
        if type(config['allow_local_http']) is not bool:raise ValueError('HTTP setting')
        if not isinstance(tv['id'],str) or not re.fullmatch('[a-z][a-z0-9_-]{0,31}',tv['id']):raise ValueError('TV id')
        keys=tv['keys']
        if not isinstance(keys,list) or not 1<=len(keys)<=len(known) or any(not isinstance(k,str) or k not in known for k in keys) or len(set(keys))!=len(keys):raise ValueError('TV keys')
        if any(k not in keys for k in extra):raise ValueError('TV extra keys: every opt-in key must also be listed in the TV configuration')
        devices=config['allowed_devices']
        if not isinstance(devices,list) or not 1<=len(devices)<=4 or any(not isinstance(d,str) or not re.fullmatch('[a-z][a-z0-9_-]{0,63}',d) for d in devices):raise ValueError('device allowlist required')
        if any(k in APPS for k in extra) and local is None and adapter is None:raise ValueError('TV app keys need tv.local_api.host')
        self.adapter=adapter or HomeAssistantTv(config['base_url'],config['token'],tv['media_player'],tv['remote'],config['allow_local_http'],extra,local)
        self.id=tv['id'];self.keys=list(keys);self.devices=frozenset(devices)
        self.interval=interval;self.expiry=expiry;self.depth=depth;self.confirm_delays=tuple(confirm)
        # How many keys may be awaiting Home Assistant's answer at once. 1 is one at a time.
        if type(overlap) is not int or not 1<=overlap<=4:raise ValueError('overlap')
        self.overlap=overlap;self.flights=set();self.solo=None;self.last=None
        self.state=dict(UNKNOWN)
        self.read_begun=0;self.read_applied=0   # reads are numbered so an older one never overwrites a newer
        self.queue=collections.deque();self.wake=None;self.followers=set()
        # The gateway's own power key needs the TV's own word (a toggle is sent only to a TV
        # that says which way it is): without the local API it stays off.
        self.power_key=power_key if getattr(self.adapter,'power',None) is not None else None
        self.via_ha=set()   # action ids of power keys that go through Home Assistant after all
        self.left={}        # device -> when its session last ended (drop): nothing of it is held after
        self.deliver=None   # async (device, writer, action id, outcome): set by the gateway
        self.changed=None   # async (): the reported row changed
        # Two plain callbacks for a capability that follows this TV without using its lane
        # (tv-titles): a key's result as it is delivered, and a changed report of the TV. Unset
        # (None) on every gateway without such a capability, and then nothing here differs.
        self.key_seen=None      # (key, outcome)
        self.state_seen=None    # (state)
        # Apps (tv-app-v1): which opted-in app is in front, the ones seen there lately, newest
        # first, and hand-written pins. Only a gateway with an app key has any of this.
        self.app_keys=tuple(k for k in keys if k in APPS)
        self.front=None;self.recents_path=recents;self.apps_changed=None
        # Asking the TV which app is in front means up to one read per app every poll, and that
        # crashed the TVs' apps: the gateway turns it off unless asked.
        self.follow_front=follow_front
        self.saved={'version':1,'recent':[],'pins':[]}
        if recents is not None:
            if not self.app_keys:raise ValueError('--tv-recents needs an app key')
            try:
                with open(recents) as f:self.saved=valid_recents(json.load(f),self.app_keys)
            except FileNotFoundError:pass
        self.commands=concurrent.futures.ThreadPoolExecutor(max_workers=self.overlap,thread_name_prefix='tv-command')
        self.reads=concurrent.futures.ThreadPoolExecutor(max_workers=1,thread_name_prefix='tv-state')
    def row(self):
        s=self.state
        keys=[k for k in self.keys if k not in NEEDS_MUTE_STATE or s['muted'] is not None] if s['available'] else []
        return {'id':self.id,'available':s['available'],'power':s['power'],'muted':s['muted'],'keys':keys}
    async def refresh(self):
        """Read the TV's state; True if the reported row changed. A failed read is unavailable.
        Reads run one at a time in the order they were asked for, but their results can reach
        the event loop out of that order when two overlap (a poll and a follow-up). A result
        from a read begun before one already applied is dropped: it is the older view."""
        self.read_begun+=1;mine=self.read_begun
        try:state=await asyncio.get_running_loop().run_in_executor(self.reads,self.adapter.read)
        except Exception as exc:
            if self.state['available']:trace('state_error',**failure(exc))
            state=dict(UNKNOWN)
        if not isinstance(state,dict) or set(state)!=set(UNKNOWN) or type(state['available']) is not bool or any(state[k] is not None and type(state[k]) is not bool for k in ('power','muted')):
            state=dict(UNKNOWN)
        if not state['available']:state=dict(UNKNOWN)
        if mine<self.read_applied:
            trace('stale_read_dropped');return False
        self.read_applied=mine
        await self.second_opinion(state)
        state=self.lagging(state)
        if state==self.state:return False
        self.state=state;trace('state_changed',**state)
        if self.state_seen is not None:
            try:self.state_seen(dict(state))
            except Exception:trace('announce_error')
        return True
    async def second_opinion(self,state):
        """Home Assistant's word went from on to off and no power-off of ours explains it: the
        TV itself is asked, once, before the row says off. Seen: forty seconds after a power-on
        Home Assistant reported a TV off for ten seconds while it was on, and the tablet would not
        open a title. One read for one change of Home Assistant's report (not a timer: Home
        Assistant has to change its mind again for another). Only where the gateway sends the
        power key itself."""
        now=asyncio.get_running_loop().time()
        raw=state['power'] if state['available'] else None
        was,self.ha_power=self.ha_power,raw
        if self.power_key is None or was is not True or raw is not False or self.state['power'] is not True:return
        if self.own_on is not None or self.own_off is not None:return            # the TV's own word already stands
        if self.off_sent is not None and now-self.off_sent<self.own_lag:return   # our own power-off: off is expected
        silent=False
        try:own=await asyncio.get_running_loop().run_in_executor(self.reads,self.adapter.power)
        except Exception as exc:own,silent=None,no_answer(exc)
        trace('second_opinion',source='tv',power=own if type(own) is bool else None)
        if own is True:self.own_on=asyncio.get_running_loop().time()
        elif silent:self.quiet=asyncio.get_running_loop().time()
    def lagging(self,state):
        """Home Assistant's off, read less than `own_lag` seconds after the TV itself said on,
        is its lag after a wake and not news: the row stays on. Its on ends the matter, and so
        does the time. The same the other way round for the TV's own standby (own_off), which
        only a gateway that sends the power key itself keeps."""
        now=asyncio.get_running_loop().time()
        if self.own_on is not None:
            if state['power'] is True or now-self.own_on>=self.own_lag:self.own_on=None
            elif state['available']:state={**state,'power':True}
        if self.own_off is not None:
            if state['power'] is False or not state['available'] or now-self.own_off>=self.own_lag:self.own_off=None
            else:state={**state,'power':False}
        if self.quiet is not None:
            if state['power'] is not False or not state['available']:self.quiet=None
            else:state={**state,'power':None}
        return state
    def unanswered(self):
        """The TV did not answer a tap's read while the row says off: the row says unknown
        instead, and the tap is sent all the same. True if the row changed. Called only after a
        read of the TV's local API that got no answer: elsewhere Home Assistant's word is all
        there is."""
        if not self.state['available'] or self.state['power'] is not False:return False
        self.quiet=asyncio.get_running_loop().time()
        self.state={**self.state,'power':None};trace('state_changed',**self.state)
        self.tell_state()
        return True
    def saw(self,on):
        """The TV itself answered a tap's read. On: the row says on at once, whatever Home
        Assistant still says, so every tablet stops waiting. Standby: nothing is kept, the row
        stays Home Assistant's. True if the row changed. Either answer ends an unknown row."""
        if self.quiet is not None and type(on) is bool:
            self.quiet=None
            if self.state['available'] and self.state['power'] is None:
                self.state={**self.state,'power':on}
                if on:self.own_on=asyncio.get_running_loop().time()
                trace('state_changed',**self.state);self.tell_state()
                return True
        if on is not True:
            self.own_on=None
            # Where the gateway sends the power key itself the TV's standby is taken too: a row
            # still on (Home Assistant has not noticed yet) says off at once.
            if self.power_key is None or on is not False or not self.state['available'] or self.state['power'] is not True:return False
            self.own_off=asyncio.get_running_loop().time()
            self.state={**self.state,'power':False};trace('state_changed',**self.state)
            self.tell_state()
            return True
        self.own_on=asyncio.get_running_loop().time();self.own_off=None
        if not self.state['available'] or self.state['power'] is not False:return False
        self.state={**self.state,'power':True};trace('state_changed',**self.state)
        return True
    def tell_state(self):
        if self.state_seen is not None:
            try:self.state_seen(dict(self.state))
            except Exception:trace('announce_error')
    async def on_now(self,item):
        """Is the TV on: asked once, now, for the one tap in hand. True, False, or None when
        nobody says. The TV itself answers where its local API is configured; where there is
        none, or it does not answer, it is Home Assistant's state, read again, as before.
        Called only from the lane for a key that depends on the answer: never on a timer."""
        own=await self.own_word(item)
        if own is None:
            if await self.refresh():await self.announce()
            trace('on_read',action_id=item.action,key=item.key,source='home_assistant',power=self.state['power'])
            return self.state['power']
        return own
    async def own_word(self,item):
        """The TV's own answer for the tap in hand: True (on), False (standby), or None when
        it has no local API or did not say. What it said is laid over the row (saw)."""
        ask=getattr(self.adapter,'power',None);own=None;self.silent=False;self.said=None
        if ask is not None:
            try:own=await asyncio.get_running_loop().run_in_executor(self.reads,ask)
            except Exception as exc:
                self.silent=no_answer(exc);trace('own_read_error',action_id=item.action,key=item.key,**failure(exc))
        if type(own) is not bool:return None
        self.said=own
        trace('on_read',action_id=item.action,key=item.key,source='tv',power=own)
        if self.saw(own):await self.announce()
        return own
    def note_power(self,key):
        """A power key is on its way to the TV. On, or a toggle of a TV not reported on, opens
        the window in which one request may be held. Off, or a toggle of a TV that is on, closes
        it, and the TV's earlier "on" no longer stands against Home Assistant's off."""
        if key=='power_off' or (key=='power_toggle' and self.state['power'] is True):
            self.woke=self.own_on=self.quiet=None;self.off_sent=asyncio.get_running_loop().time()
        else:
            self.woke=asyncio.get_running_loop().time();self.off_sent=self.own_off=None
    def going_off(self):
        """True for `off_window` seconds after our own power-off went out."""
        return self.off_sent is not None and asyncio.get_running_loop().time()-self.off_sent<self.off_window
    def waking(self):
        """True for `wake_window` seconds after a power-on went out."""
        return self.woke is not None and asyncio.get_running_loop().time()-self.woke<self.wake_window
    def hold(self,item):
        """Keep ONE request the TV is not yet on for, when a power-on went out less than
        `wake_window` seconds ago: it gets one second attempt `hold_delay` seconds from now (the
        read, then the send) and then the honest result. False: it is not held and ends
        unavailable now, because no power-on went out lately, this was already its second
        attempt, or its tablet's session has ended. The lane has already let go of any request
        held before (unhold), so there is never a queue of them."""
        loop=asyncio.get_running_loop()
        if item.action==self.second:
            self.second=None;return False
        if not self.waking():return False
        if self.left.get(item.device,float('-inf'))>=item.queued:return False
        self.held=(item,loop.create_task(self.again(item)))
        trace('held',action_id=item.action,key=item.key)
        return True
    async def again(self,item):
        """The held request's one second attempt: back at the head of the lane, which reads
        once more and sends it or gives the honest result. Not a timer on the TV: one delay,
        for one tap, once."""
        await asyncio.sleep(self.hold_delay)
        self.back(item)
    def back(self,item):
        """A held request goes back to the head of the lane for its one second attempt."""
        self.held=None;self.second=item.action
        trace('held_attempt',action_id=item.action,key=item.key)
        self.queue.appendleft(item._replace(queued=time.monotonic()))
        if self.wake is not None:self.wake.set()
    async def unhold(self,reason):
        """Let go of the held request, unsent: a newer tap took its place, or a key's answer
        was uncertain. It ends expired, like any key dropped before it began."""
        if self.held is None:return
        item,task=self.held;self.held=None;task.cancel()
        trace('held_dropped',action_id=item.action,key=item.key,reason=reason)
        await self.finish(item,'expired')
    # ---- a tap on a TV that is off turns it on first ------------------------------------------
    def can_rouse(self):
        """Only where the TV itself can be asked (the key is a toggle) and the room offers On."""
        return getattr(self.adapter,'power',None) is not None and 'power_on' in self.keys
    def off_by_report(self):
        """For a TV that answered a tap's read with neither on nor standby, Home Assistant having
        just been read: its off stands for standby, as it does for the On key. Some TVs answer so
        when they are off (a title was refused and the TV never turned on); a TV that is on says
        so. Only where the gateway sends the power key itself: Home Assistant loses some, and says
        it sent them. Not after our own power-on key (key_stands): the key would turn it off
        again."""
        return not self.just_turned_on() and self.power_key is not None and self.can_rouse() and self.state['available'] and self.state['power'] is False
    def just_turned_on(self):
        """Our own power-on key went out less than `key_stands` ago and no power-off since."""
        return self.power_key is not None and self.woke is not None and asyncio.get_running_loop().time()-self.woke<self.key_stands
    async def rouse(self,own=None,silent=False):
        """Turn the TV on for a tap that needs it on. True once the TV itself says on; False when
        it still says standby, or a power-off was tapped meanwhile; None when it never answered, or
        its last answer after the key was neither word.
        One at a time: a second tap waits for the same one. `own` and `silent` are what the
        tap's own read just said, so the TV is not asked twice for it."""
        if not self.can_rouse():return False
        if self.rousing is None:
            self.give_up=False
            self.rousing=asyncio.create_task(self.turn_on(own,silent))
            def over(task):
                if self.rousing is task:self.rousing=None
            self.rousing.add_done_callback(over)
        return await asyncio.shield(self.rousing)
    async def turn_on(self,own,silent):
        if own is None and not silent:own=await self.ask()
        if own is None:own=await self.reach()
        if own is None:return None
        for attempt,looks in enumerate(self.wake_looks):
            if own is True:return True
            # Never a toggle on a guess: the key goes only while the TV's own last word is standby.
            # A key that went out for another tap moments ago is the first one.
            if own is False and not self.give_up and not (attempt==0 and self.woke is not None and asyncio.get_running_loop().time()-self.woke<sum(looks)):
                trace('rouse_key',reason='first' if attempt==0 else 'second')
                await self.press_on()
            for gap in looks:
                await asyncio.sleep(gap)
                if self.give_up:return False
                own=await self.ask()
                if own is True:
                    trace('roused');return True
        trace('rouse_failed',power=own)
        return False if own is False else None
    async def ask(self):
        """The TV's own word, once, for the tap in hand: True, False, or None (no answer)."""
        try:own=await asyncio.get_running_loop().run_in_executor(self.reads,self.adapter.power)
        except Exception:own=None
        if type(own) is not bool:return None
        self.said=own
        if self.saw(own):await self.announce()
        return own
    async def reach(self):
        """A TV that does not answer: one wake packet, then asked again at `reach_looks` until it
        says which way it is. None when it never did."""
        nudge=getattr(self.adapter,'nudge',None)
        if nudge is not None:
            try:await asyncio.get_running_loop().run_in_executor(self.commands,nudge);trace('nudged')
            except Exception as exc:trace('nudge_error',**failure(exc))
        for gap in self.reach_looks:
            await asyncio.sleep(gap)
            own=await self.ask()
            if own is not None:return own
        return None
    async def press_on(self):
        """The power key of rouse(), alone in the lane like any power key."""
        if self.power_key is None and self.off_sent is not None:
            await asyncio.sleep(max(0,self.off_sent+self.ha_deaf-asyncio.get_running_loop().time()))
        while self.flights:await asyncio.wait(list(self.flights),return_when=asyncio.FIRST_COMPLETED)
        if self.give_up:return
        task=asyncio.create_task(self.fly_on());self.flights.add(task);self.solo=task
        task.add_done_callback(self.landed)
        await asyncio.wait([task])
    async def fly_on(self):
        loop=asyncio.get_running_loop();self.last=loop.time();self.note_power('power_on')
        try:
            if self.power_key is not None:
                try:await self.power_key();return
                except NotSent:trace('power_fallback',key='power_on')
            await loop.run_in_executor(self.commands,self.adapter.send,'power_on')
        except Exception as exc:trace('rouse_key_error',**failure(exc))       # it may have arrived: the looks decide
    def hold_for_on(self,item):
        """Keep ONE app tap while the TV is turned on for it; then it goes, once, through the lane.
        False: not kept (its one wait is over, or its tablet has gone)."""
        if item.action==self.second or not self.can_rouse():return False
        if self.left.get(item.device,float('-inf'))>=item.queued:return False
        self.held=(item,asyncio.get_running_loop().create_task(self.after_on(item,self.said,self.silent)))
        trace('held',action_id=item.action,key=item.key,reason='turning_on')
        return True
    async def after_on(self,item,own,silent):
        if await self.rouse(own,silent) is True:await asyncio.sleep(self.ready_settle)
        self.back(item)
    def join_on(self,item):
        task=asyncio.create_task(self.on_joined(item,self.said,self.silent))
        self.followers.add(task);task.add_done_callback(self.followers.discard)
    async def on_joined(self,item,own,silent):
        """On, answered by rouse(): its own tap, or one made while the TV is already being turned
        on (no extra key, the same answer). `sent` at once, then the TV's own word."""
        on=asyncio.create_task(self.rouse(own,silent))
        await asyncio.sleep(0)                                  # it is under way before anything else is tapped
        await self.finish(item,'sent')
        await self.finish(item,'confirmed' if await on is True else 'unconfirmed')
    def apps_frame(self):
        return {'v':1,'type':'tv_apps','tv':self.id,'front':self.front,'recent':[dict(r) for r in self.saved['recent']],'pins':[dict(p) for p in self.saved['pins']]}
    def save(self):
        if self.recents_path is None:return
        tmp=self.recents_path+'.tmp'
        try:
            with open(tmp,'w') as f:json.dump(self.saved,f)
            os.chmod(tmp,0o600);os.replace(tmp,self.recents_path)
        except OSError:trace('recents_save_error')      # history is a convenience: never stop the lane
    async def refresh_apps(self):
        """Which opted-in app is in front; True if what a tablet is shown changed. Only while the
        TV reports on. A failed read changes nothing: one TV's local API gave a malformed answer
        about every five minutes, and clearing the front for it would flicker the hero and re-date
        the recents."""
        if not self.app_keys:return False
        if not self.follow_front:
            # Not asked: the front is the app this gateway last opened, until the TV is off.
            if self.front is not None and self.state['power'] is False:
                self.front=None;trace('front_changed',key=None);return True
            return False
        front=None
        if self.state['available'] and self.state['power'] is True:
            try:front=await asyncio.get_running_loop().run_in_executor(self.reads,self.adapter.front)
            except Exception as exc:
                trace('front_error',**failure(exc));return False
        if front is not None and front not in self.app_keys:front=None
        if front==self.front:return False
        self.front=front;trace('front_changed',key=front)
        if front is not None:
            self.saved['recent']=[{'app':front,'at':utc_now()}]+[r for r in self.saved['recent'] if r['app']!=front][:RECENT_MAX-1]
            self.save()
        return True
    async def left_app(self):
        """HOME, SOURCE or power off went to the TV: no app is on it now, as far as anything
        sent from here knows (without this an app tapped earlier was still shown after HOME).
        Nothing is read from the TV. True if the front changed."""
        if self.follow_front or self.front is None:return False
        self.front=None;trace('front_changed',key=None)
        await self.announce_apps()
        return True
    async def opened(self,app):
        """The TV took this app's launch: it is what the tablets show as on, and the newest
        recent. Nothing is read from the TV (no polling); an app changed with the TV's own
        remote is not seen."""
        if app not in self.app_keys:return
        changed=app!=self.front
        self.front=app;trace('front_opened',key=app)
        self.saved['recent']=[{'app':app,'at':utc_now()}]+[r for r in self.saved['recent'] if r['app']!=app][:RECENT_MAX-1]
        self.save()
        await self.announce_apps()
    def remove_recent(self,app):
        """Take one app out of the recents; False if it was not there."""
        kept=[r for r in self.saved['recent'] if r['app']!=app]
        if len(kept)==len(self.saved['recent']):return False
        self.saved['recent']=kept;self.save();trace('recent_removed',key=app)
        return True
    async def announce_apps(self):
        if self.apps_changed is not None:
            try:await self.apps_changed()
            except Exception:trace('announce_error')
    async def announce(self):
        if self.changed is not None:
            try:await self.changed()
            except Exception:trace('announce_error')   # a lost tablet must not stop the lane
    def submit(self,device,writer,action,key):
        """Queue one key. False means it was refused and will never be sent."""
        if device not in self.devices or key not in self.row()['keys'] or len(self.queue)>=self.depth:
            trace('refused',action_id=action,key=key);return False
        self.queue.append(Item(device,writer,action,key,time.monotonic()))
        trace('queued',action_id=action,key=key)
        if self.wake is not None:self.wake.set()
        return True
    def drop(self,device):
        """Forget what a disconnected tablet had waiting. The key in flight is not recalled."""
        kept=[i for i in self.queue if i.device!=device]
        for i in self.queue:
            if i.device==device:trace('dropped',action_id=i.action,key=i.key)
        self.queue=collections.deque(kept)
        # Nothing is held across a session's end.
        self.left[device]=time.monotonic()
        if self.held is not None and self.held[0].device==device:
            item,task=self.held;self.held=None;task.cancel()
            trace('held_dropped',action_id=item.action,key=item.key,reason='session')
    async def finish(self,item,outcome,**fields):
        trace('result',action_id=item.action,key=item.key,outcome=outcome,**fields)
        if outcome in ('sent','unknown','confirmed','unconfirmed') and item.key in LEAVES_APP:await self.left_app()
        if self.key_seen is not None:
            try:self.key_seen(item.key,outcome)
            except Exception:trace('announce_error')
        if self.deliver is not None:
            try:await self.deliver(item.device,item.writer,item.action,outcome)
            except Exception:trace('deliver_error',action_id=item.action)   # nor a lost result
    async def run(self):
        """The lane. Runs until cancelled."""
        loop=asyncio.get_running_loop();self.wake=asyncio.Event()
        while True:
            while not self.queue:
                self.wake.clear();await self.wake.wait()
            if self.last is not None and loop.time()-self.last<self.interval:
                await asyncio.sleep(self.interval-(loop.time()-self.last))
                continue                      # the queue may have been dropped while waiting
            # A power key goes alone: it starts only when nothing is awaiting an answer, and
            # nothing starts until its own answer is in. Other keys may overlap, up to a few.
            alone=self.queue[0].key in SLOW or self.queue[0].key in ONLY_WHEN_ON
            if self.flights and (alone or self.solo is not None or len(self.flights)>=self.overlap):
                await asyncio.wait(list(self.flights),return_when=asyncio.FIRST_COMPLETED)
                continue
            item=self.queue.popleft()
            waited=time.monotonic()-item.queued
            # An app tapped while the power-on's own answer was still awaited (2.5 s) has waited
            # behind it for longer than a key may: it is not dropped as late, it goes on to the
            # read and the hold below.
            if waited>self.expiry and not (item.key in ONLY_WHEN_ON and self.waking()):
                await self.finish(item,'expired',queue_ms=round(waited*1000));continue
            if self.rousing is not None:
                if item.key in ('power_on','power_toggle'):
                    self.join_on(item);continue
                if item.key=='power_off':self.give_up=True
            # A newer power or app tap takes the place of a request held across a power-on.
            if self.held is not None and (item.key in SLOW or item.key in ONLY_WHEN_ON):await self.unhold('replaced')
            if item.key in ONLY_WHEN_OFF and self.state['available']:
                # The key toggles. Ask again now (on_now), so a TV that came on since the last
                # poll is never sent it: neither the TV nor the row may say anything but off.
                on=await self.on_now(item)
                if on is True and self.power_key is not None and self.going_off():
                    # Our own power-off went out a moment ago and the TV still says on while it
                    # goes down: one more look, `off_settle` seconds on, for this one tap.
                    await asyncio.sleep(self.off_settle);on=await self.on_now(item)
                if on is not True and self.silent and self.state['power'] is not True:
                    # No answer at all: some TVs leave the network for a while after they go off,
                    # and a key sent then is lost. A wake packet, a few more looks, and then the
                    # key as before whatever came of them.
                    on=await self.reach()
                # A TV that did not answer, with a row that says off or unknown, is sent it: the
                # person can see the TV, and nobody here can.
                if on is True or self.state['power'] is True or (self.state['power'] is None and self.quiet is None):
                    await self.finish(item,'unavailable');continue
                if on is False and self.said is False and self.power_key is None and self.can_rouse():
                    # The TV says standby and the key can only go through Home Assistant, which
                    # loses some: the TV's own word decides, and one more key if it needs it.
                    self.join_on(item);continue
            if item.key=='power_off' and self.power_key is not None and self.state['available']:
                # Sent by the gateway itself, off is the toggle key too: only a TV that says it
                # is on is sent it. A TV that says standby is already off (the row now says so);
                # one that does not answer gets Home Assistant's turn_off, which is not a toggle.
                on=await self.own_word(item)
                if on is False:
                    await self.finish(item,'unavailable');continue
                if on is None:self.via_ha.add(item.action)
            if item.key in ONLY_WHEN_ON and self.state['available']:
                # An app opens only on a TV that is on now: ask just before sending (on_now).
                # Just after a power-on the request is held for one second attempt instead.
                # Only the TV itself saying standby holds an app back. One that did not answer at
                # all (no connection, a timeout) is sent the app; the row says unknown meanwhile.
                # Without a local API, or with an answer that is neither on nor standby, Home
                # Assistant's word stands (and its off turns the TV on first: off_by_report).
                if await self.on_now(item) is not True:
                    # Off by the TV's own word, or not answering while the row does not say on: it
                    # is turned on first, and this tap goes when it is (rouse).
                    if self.said is None and not self.silent and self.off_by_report():self.said=False
                    if (self.said is False or (self.silent and self.state['power'] is not True)) and self.hold_for_on(item):continue
                    if self.hold(item):continue
                    if self.said is None and not self.silent and self.just_turned_on():
                        trace('app_after_power_key',action_id=item.action,key=item.key)   # sent: no word against it
                    elif not self.silent:
                        trace('app_needs_tv_on',action_id=item.action,key=item.key)
                        await self.finish(item,'unavailable');continue
                    else:
                        trace('app_unanswered',action_id=item.action,key=item.key)
                        if self.unanswered():await self.announce()
            if not self.state['available'] or item.key not in self.row()['keys']:
                await self.finish(item,'unavailable');continue
            self.last=loop.time()
            task=asyncio.create_task(self.fly(item,waited))
            self.flights.add(task)
            if alone:self.solo=task
            task.add_done_callback(self.landed)
    def landed(self,task):
        self.flights.discard(task)
        if self.solo is task:self.solo=None
    async def fly(self,item,waited):
        """One key's one request, and what follows from its answer."""
        loop=asyncio.get_running_loop();started=time.monotonic();begun=[]
        def send(key=item.key):
            begun.append(time.monotonic());self.adapter.send(key)
        if item.key in SLOW:self.note_power(item.key)
        direct=self.power_key is not None and item.key in SLOW and item.action not in self.via_ha
        self.via_ha.discard(item.action)
        try:
            if direct:
                # The gateway's own connection to the TV (tv_power.py). Where nothing reached
                # the TV that way, Home Assistant is asked as before.
                begun.append(time.monotonic())
                try:await self.power_key()
                except NotSent:
                    direct=False;trace('power_fallback',action_id=item.action,key=item.key)
                    await loop.run_in_executor(self.commands,send)
            else:await loop.run_in_executor(self.commands,send)
            outcome,detail='sent',{}
        except Exception as exc:outcome,detail='unknown',failure(exc)
        # Space the next request from when this one really began. On a busy host the
        # worker can start late, and spacing from the hand-over alone would let two
        # requests reach the TV closer together than the interval.
        if begun and self.last is not None:self.last=max(self.last,begun[0])
        await self.finish(item,outcome,queue_ms=round(waited*1000),elapsed_ms=round((time.monotonic()-started)*1000),**detail)
        if outcome=='unknown':
            # What the TV did is uncertain, so keys queued behind it no longer mean what
            # the person meant. They are dropped, never sent. A key already on its way
            # cannot be recalled.
            while self.queue:await self.finish(self.queue.popleft(),'expired')
            await self.unhold('uncertain')
        elif item.key in APPS and not self.follow_front:
            await self.opened(item.key)
        elif item.key in APPS and len(self.followers)<4:
            task=asyncio.create_task(self.follow_app())
            self.followers.add(task);task.add_done_callback(self.followers.discard)
        elif (item.key in EXPECT or item.key in TOGGLES) and len(self.followers)<4:
            task=asyncio.create_task(self.follow_own(item) if direct and item.key in self.own_looks else self.follow(item))
            self.followers.add(task);task.add_done_callback(self.followers.discard)
    async def follow_own(self,item):
        """After a power key the gateway sent itself: the TV's own word, at `own_looks`, until
        it agrees. Confirmed or unconfirmed; the key is not sent again either way."""
        expect=EXPECT[item.key][1];loop=asyncio.get_running_loop()
        for delay in self.own_looks[item.key]:
            await asyncio.sleep(delay)
            try:own=await loop.run_in_executor(self.reads,self.adapter.power)
            except Exception:own=None
            trace('power_look',action_id=item.action,key=item.key,source='tv',power=own if type(own) is bool else None)
            if type(own) is bool and self.saw(own):await self.announce()
            if own is expect:
                await self.finish(item,'confirmed');return
        await self.finish(item,'unconfirmed')
    async def follow(self,item):
        """After an accepted key that changes reported state, read the TV again so the tablet
        sees the change promptly. A key with a value to wait for gets one more result:
        confirmed or unconfirmed. The key is not sent again either way."""
        expect=EXPECT.get(item.key)
        for delay in (self.confirm_delays if expect else self.confirm_delays[:2]):
            await asyncio.sleep(delay)
            if await self.refresh():await self.announce()
            if expect and self.state['available'] and self.state[expect[0]] is expect[1]:
                await self.finish(item,'confirmed');return
        if expect:await self.finish(item,'unconfirmed')
    async def follow_app(self):
        """After an accepted app key, look at what is in front a few times so the tablet sees
        the app arrive. Nothing is sent again."""
        for delay in self.confirm_delays[:4]:
            await asyncio.sleep(delay)
            if await self.refresh_apps():await self.announce_apps()
    def close(self):
        for task in list(self.followers)+list(self.flights)+([self.held[1]] if self.held is not None else [])+([self.rousing] if self.rousing is not None else []):task.cancel()
        self.commands.shutdown(wait=True);self.reads.shutdown(wait=True)
