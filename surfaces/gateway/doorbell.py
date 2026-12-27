"""Doorbell (doorbell-v1): the front door's Nest Doorbell, as Home Assistant reports it.

Home Assistant holds the Google link. The gateway keeps one WebSocket connection to Home
Assistant (/api/websocket, the private token) with two subscriptions: `nest_event`, and a state
trigger on exactly the doorbell's two event entities, so Home Assistant sends this gateway nothing
of any other entity. A chime is a `ring`, a person seen is a `person`, anything else is nothing. It never talks to Google or to the doorbell, and nothing is
ever polled: events arrive when Home Assistant fires them. See protocol/doorbell-v1.md.

Two paths, the fast one first. Home Assistant fires `nest_event` only once it has downloaded the
clip: on 2026-12-09 a ring reached the gateway 20.8 s after the press that way, while the
doorbell's event entity (`event.<doorbell>_chime`) changed 1.5 s after it. So a ring, or a person,
starts from the entity's change; the `nest_event` that follows for the same kind is bound to it
and only brings its clip, under the same tablet id. A `nest_event` with no entity event to bind to
(the entity path missed it) is a new event, as before; an entity change that comes after such a
`nest_event` of its kind is bound to that one instead of ringing again.

A Nest event is identified by its `nest_event_id`, an entity event by its entity and the time it
reports. Either is new once: a later firing can only bring the clip. Nothing older than 60
seconds when it arrives rings, so a reconnect or a restart restoring state never rings for
something past. A tablet is never told either identity: it is told a keyed hash of it, with a key
that lives only in this process.

The clip is the attachment's `image` (an animated GIF thumbnail; never the MP4 at `video`),
at most 2 MiB, asked for once and, if that fails, once more 3 seconds later, never a third time;
it is kept in memory with its event: the 8 most recent events, 15 minutes each. A tablet asks for
it after being told `clip: true` and is sent it in parts.

The standard library only: a minimal RFC 6455 client over asyncio streams, enough for Home
Assistant's API (text messages, ping and pong, close), and urllib for the clip requests.
"""
import asyncio,base64,collections,concurrent.futures,datetime,hashlib,hmac,json,os,re,secrets,ssl,time,urllib.error,urllib.parse,urllib.request
import protocol_validators as pv

ID='[a-z][a-z0-9_]{0,23}'                  # the doorbell's id, as tablets are told it
DEVICE='[a-z][a-z0-9_-]{0,63}'             # a tablet, as in every other private configuration
HA_DEVICE='[0-9a-f]{32}'                   # a Home Assistant device registry id
ENTITY=r'event\.[a-z0-9_]{1,128}'          # a Home Assistant event entity
EVENT_ID='[A-Za-z0-9_-]{1,64}'             # an event id as a tablet is told it and asks for it
NEST_ID='[\x21-\x7e]{1,1024}'              # a nest_event_id: printable ASCII; never sent anywhere
KINDS={'doorbell_chime':'ring','camera_person':'person'}
# The event entity each kind comes from, and the event_type it then reports. camera_motion and
# camera_sound on the motion entity are nothing.
ENTITY_KINDS={'chime':('doorbell_chime','ring'),'motion':('camera_person','person')}
NOT_THERE=('unavailable','unknown')         # a state a restart or a reload passes through
BIND_SECONDS=120.0                          # a nest_event this long after its entity event is bound to it
RETRY_SECONDS=3.0                           # the one second clip request comes this long after the first failed
CONFIG_FIELDS={'base_url','token','allow_local_http','allowed_devices','doorbell'}
FRESH=60.0                                 # a new event older than this when it arrives is dropped
KEEP=8                                     # events kept, with their clips
KEEP_SECONDS=900.0                         # and for this long each
SEEN_MOST=256                              # Nest ids remembered, so an evicted event never rings again
CLIP_MOST=2*1024*1024
CLIP_SECONDS=20.0                          # the whole clip request, start to last byte
# Bytes per doorbell_clip part: 48 KiB, a multiple of three, so every part's base64 stands alone
# and a 2 MiB clip is at most 43 parts. Its base64 alone is 65536 characters, so a clip frame is
# the one line that is longer than 65536 bytes (server.DOORBELL_CLIP_LINE); a tablet that
# advertises doorbell-v1 takes lines of up to 70000 bytes.
PART=48*1024
FIRST_WAIT,LONGEST_WAIT=1.0,30.0           # reconnect back-off: 1, 2, 4 ... 30 seconds
HANDSHAKE=10.0                             # each step of connecting, authenticating, subscribing
QUIET=90.0                                 # silence before one ping of our own (Home Assistant pings every 55 s)
PONG=30.0                                  # and then, still silent this long, the connection is gone
MESSAGE_MOST=262144                        # one Home Assistant message; an event of ours is a few hundred bytes
GUID=b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

def trace(stage,**fields):
    """Content-free diagnostics: no Nest id, device id, token, path, payload or exception text."""
    record={'event':'doorbell_trace','stage':stage,'utc':datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds'),'mono_ms':round(time.monotonic()*1000)}
    allowed={'kind','clip','available','error','http_status','wait_s','bytes','age_s','source','attempt'}
    record.update({k:v for k,v in fields.items() if k in allowed and (v is None or type(v) in (bool,int,float,str))})
    try:print(json.dumps(record,separators=(',',':')),flush=True)
    except OSError:pass # Logging must never change what the doorbell does.

def failure(exc):
    if isinstance(exc,urllib.error.HTTPError):return {'error':'http','http_status':exc.code}
    if isinstance(exc,(TimeoutError,asyncio.TimeoutError)):return {'error':'timeout'}
    if isinstance(exc,Refused):return {'error':'refused'}
    if isinstance(exc,(urllib.error.URLError,ConnectionError,OSError,asyncio.IncompleteReadError)):return {'error':'connection'}
    return {'error':'protocol'}

class Refused(Exception):
    """Home Assistant turned the token away."""

def text(value,most):
    """A label: printable, no control characters, 1 to `most` characters as the tablet counts
    them (UTF-16 units), like every other label a tablet is shown."""
    return isinstance(value,str) and value.isprintable() and 1<=len(value.encode('utf-16-le'))//2<=most

def parse_doorbell(config):
    """The private --doorbell configuration, checked. Anything not understood is a ValueError
    whose message never repeats a private value."""
    def need(ok,why):
        if not ok:raise ValueError('doorbell: '+why)
    need(isinstance(config,dict) and set(config)==CONFIG_FIELDS,'the configuration is {base_url, token, allow_local_http, allowed_devices, doorbell}')
    need(type(config['allow_local_http']) is bool,'allow_local_http is true or false')
    base=config['base_url']
    u=urllib.parse.urlsplit(base) if isinstance(base,str) else None
    need(u is not None and u.scheme in ('https','http') and u.hostname and not u.username and not u.password and not u.query and not u.fragment and u.path in ('','/'),
         'base_url is http(s)://host[:port] and nothing else')
    try:u.port
    except ValueError:need(False,'base_url is http(s)://host[:port] and nothing else')
    need(u.scheme=='https' or config['allow_local_http'],'an http base_url needs allow_local_http: true (a trusted home network)')
    token=config['token']
    need(isinstance(token,str) and re.fullmatch('[\x21-\x7e]{1,4096}',token),'the token is printable ASCII')
    devices=config['allowed_devices']
    need(isinstance(devices,list) and 1<=len(devices)<=4 and all(isinstance(d,str) and re.fullmatch(DEVICE,d) for d in devices) and len(set(devices))==len(devices),
         'allowed_devices is 1 to 4 tablet names')
    bell=config['doorbell']
    need(isinstance(bell,dict) and set(bell)=={'id','label','device_id','events'},'doorbell is {id, label, device_id, events}')
    need(isinstance(bell['id'],str) and re.fullmatch(ID,bell['id']),'the doorbell id is a lower-case letter, then up to 23 lower-case letters, digits or underscores')
    need(text(bell['label'],24),'the label is 1 to 24 printable characters')
    need(isinstance(bell['device_id'],str) and re.fullmatch(HA_DEVICE,bell['device_id']),'device_id is the Home Assistant device id of the doorbell (32 hexadecimal digits)')
    events=bell['events']
    need(isinstance(events,dict) and set(events)==set(ENTITY_KINDS) and all(isinstance(e,str) and re.fullmatch(ENTITY,e) for e in events.values()) and events['chime']!=events['motion'],
         'events is {chime: event.<x>, motion: event.<y>}, the doorbell\'s two event entities')
    # Last, the configuration against its contract (protocol/schemas/doorbell-v1.json,
    # doorbell_config): whatever the parse above takes, the contract decides. Its messages name
    # the field and the rule, never a value.
    try:pv.check('doorbell-v1','doorbell_config',config)
    except pv.Invalid as error:raise ValueError('doorbell: '+str(error)) from None
    return {'base_url':base.rstrip('/'),'token':token,'devices':frozenset(devices),'id':bell['id'],'label':bell['label'],'device_id':bell['device_id'],
            'entities':{events[name]:ENTITY_KINDS[name] for name in ENTITY_KINDS}}

def moment(value):
    """An ISO-8601 time with its offset, or None."""
    if not isinstance(value,str) or len(value)>64:return None
    try:at=datetime.datetime.fromisoformat(value)
    except ValueError:return None
    return at if at.tzinfo is not None else None

def masked(payload,mask):
    n=len(payload)
    if not n:return b''
    return (int.from_bytes(payload,'big')^int.from_bytes((mask*(n//4+1))[:n],'big')).to_bytes(n,'big')

class Socket:
    """One WebSocket client connection: text messages out (masked, as a client must), text
    messages in (unmasked, as a server must send them), pings answered."""
    def __init__(self,reader,writer):self.reader,self.writer=reader,writer
    @classmethod
    async def open(cls,base,timeout=HANDSHAKE):
        u=urllib.parse.urlsplit(base);secure=u.scheme=='https'
        port=u.port or (443 if secure else 80)
        context=ssl.create_default_context() if secure else None
        reader,writer=await asyncio.wait_for(asyncio.open_connection(u.hostname,port,ssl=context,server_hostname=u.hostname if secure else None,limit=MESSAGE_MOST+16),timeout)
        try:
            key=base64.b64encode(os.urandom(16))
            writer.write(b'GET /api/websocket HTTP/1.1\r\nHost: '+u.netloc.encode('ascii')+b'\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: '+key+b'\r\nSec-WebSocket-Version: 13\r\n\r\n')
            await asyncio.wait_for(writer.drain(),timeout)
            head=await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'),timeout)
            if len(head)>16384:raise ValueError('handshake')
            lines=head.decode('latin-1').split('\r\n')
            if not re.fullmatch(r'HTTP/1\.1 101( .*)?',lines[0]):raise ValueError('handshake status')
            headers={}
            for line in lines[1:]:
                if line:
                    name,_,value=line.partition(':');headers[name.strip().lower()]=value.strip()
            accept=base64.b64encode(hashlib.sha1(key+GUID).digest()).decode()
            if headers.get('upgrade','').lower()!='websocket' or 'upgrade' not in headers.get('connection','').lower() or headers.get('sec-websocket-accept')!=accept:raise ValueError('handshake headers')
            # No extension or subprotocol was asked for, so none may be answered.
            if 'sec-websocket-extensions' in headers or 'sec-websocket-protocol' in headers:raise ValueError('handshake extension')
        except BaseException:
            writer.close();raise
        return cls(reader,writer)
    async def send_frame(self,opcode,payload):
        n=len(payload);mask=os.urandom(4)
        head=bytes([0x80|opcode])+(bytes([0x80|n]) if n<126 else bytes([0x80|126])+n.to_bytes(2,'big') if n<65536 else bytes([0x80|127])+n.to_bytes(8,'big'))
        self.writer.write(head+mask+masked(payload,mask))
        await asyncio.wait_for(self.writer.drain(),HANDSHAKE)
    async def send(self,obj):await self.send_frame(0x1,json.dumps(obj,separators=(',',':')).encode())
    async def frame(self,first):
        """(fin, opcode, payload). Only the wait for a frame to begin is `first`: a timeout there
        has consumed nothing, so the stream stays aligned for the next try."""
        b0,b1=await asyncio.wait_for(self.reader.readexactly(2),first)
        if b0&0x70 or b1&0x80:raise ValueError('websocket frame')       # no extension; a server never masks
        fin,opcode,n=bool(b0&0x80),b0&0x0f,b1&0x7f
        if n==126:n=int.from_bytes(await asyncio.wait_for(self.reader.readexactly(2),HANDSHAKE),'big')
        elif n==127:n=int.from_bytes(await asyncio.wait_for(self.reader.readexactly(8),HANDSHAKE),'big')
        if opcode>=8 and (n>125 or not fin):raise ValueError('websocket control frame')
        if n>MESSAGE_MOST:raise ValueError('websocket message size')
        return fin,opcode,(await asyncio.wait_for(self.reader.readexactly(n),HANDSHAKE) if n else b'')
    async def message(self,wait,pong=None):
        """The next message, a JSON object. Pings are answered. Without `pong`, `wait` seconds
        with nothing is a TimeoutError; with it, they bring one ping of our own, and `pong` more
        seconds with nothing after it end the connection: Home Assistant answers any ping."""
        parts=[];size=0;pinged=False
        while True:
            try:fin,opcode,payload=await self.frame(pong if pinged else wait)
            except asyncio.TimeoutError:
                if pong is None or pinged:raise
                await self.send_frame(0x9,b'');pinged=True;continue
            pinged=False
            if opcode==0x9:await self.send_frame(0xA,payload);continue
            if opcode==0xA:continue
            if opcode==0x8:raise ConnectionError('closed by Home Assistant')
            # A text frame begins a message and a continuation carries one on; anything else
            # (binary, a text frame inside a message, a continuation of nothing) is not Home Assistant.
            if not (opcode==0x1 and not parts or opcode==0x0 and parts):raise ValueError('websocket message')
            parts.append(payload);size+=len(payload)
            if size>MESSAGE_MOST:raise ValueError('websocket message size')
            if fin:
                message=json.loads(b''.join(parts).decode('utf-8'))
                if not isinstance(message,dict):raise ValueError('websocket message')
                return message
    def close(self):self.writer.close()

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

class Doorbell:
    """The one doorbell: whether Home Assistant is connected, and its recent events."""
    def __init__(self,config,wall=time.time,clock=time.monotonic):
        c=parse_doorbell(config)
        self.base,self.token,self.devices=c['base_url'],c['token'],c['devices']
        self.id,self.label,self.device_id=c['id'],c['label'],c['device_id']
        self.entities=c['entities']             # event entity -> (event_type, kind)
        self.wall,self.clock=wall,clock
        self.available=False
        self.key=secrets.token_bytes(32)        # this process's only: ids differ after a restart
        # Each event is kept under the identity that started it: its Nest id, or ('entity', entity,
        # reported time). An entity-started event names the Nest id bound to it in 'nest'.
        self.events=collections.OrderedDict()   # identity -> event, oldest first
        self.seen=collections.OrderedDict()     # identity or Nest id -> when it was first taken
        self.first,self.longest=FIRST_WAIT,LONGEST_WAIT
        self.quiet,self.pong=QUIET,PONG
        self.retry=RETRY_SECONDS
        self.waits=collections.deque(maxlen=16) # the last reconnect waits, for diagnostics and tests
        self.changed=None                       # async (): `available` changed
        self.deliver=None                       # async (frame): a doorbell_event for the tablets
        self.fetches=set()
        self.opener=urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=ssl.create_default_context()))
        self.pool=concurrent.futures.ThreadPoolExecutor(max_workers=1,thread_name_prefix='doorbell-clip')
    def row(self):return {'id':self.id,'label':self.label,'available':self.available}
    def tablet_id(self,identity):
        """What a tablet is told for an event's identity (a Nest id, or ('entity', entity, time)):
        a keyed hash, 24 characters of base64url. The two kinds can never give the same text."""
        text=identity if isinstance(identity,str) else '\n'.join(identity)
        return base64.urlsafe_b64encode(hmac.new(self.key,text.encode('ascii'),hashlib.sha256).digest()[:18]).decode('ascii')
    def expire(self):
        now=self.clock()
        for table in (self.events,self.seen):
            while table and now-self.stamp(next(iter(table.values())))>KEEP_SECONDS:table.popitem(last=False)
        while len(self.seen)>SEEN_MOST:self.seen.popitem(last=False)
    @staticmethod
    def stamp(value):return value['kept'] if isinstance(value,dict) else value
    def frame(self,event):
        return {'v':1,'type':'doorbell_event','event':{'id':event['id'],'kind':event['kind'],'at':event['at'],'clip':event['clip'] is not None}}
    # ---- Home Assistant ------------------------------------------------------------------------
    async def run(self):
        """Connected, subscribed and listening, or waiting to try again. Runs until cancelled."""
        wait=self.first
        while True:
            self.subscribed=False
            try:await self.session()
            except asyncio.CancelledError:raise
            except Exception as exc:trace('disconnected',**failure(exc))
            await self.set_available(False)
            if self.subscribed:wait=self.first      # a connection that worked starts the back-off again
            self.waits.append(wait);trace('reconnect_wait',wait_s=wait)
            await asyncio.sleep(wait);wait=min(wait*2,self.longest)
    async def session(self):
        ws=await Socket.open(self.base)
        try:
            if (await ws.message(HANDSHAKE)).get('type')!='auth_required':raise ValueError('not Home Assistant')
            await ws.send({'type':'auth','access_token':self.token})
            reply=(await ws.message(HANDSHAKE)).get('type')
            if reply=='auth_invalid':raise Refused()
            if reply!='auth_ok':raise ValueError('authentication')
            # 1: the Nest events (with their media); 2: a state trigger on exactly the doorbell's
            # two event entities, so nothing of any other entity of the house is ever sent here.
            # Available once both are in place.
            for number,request in ((1,{'type':'subscribe_events','event_type':'nest_event'}),
                                   (2,{'type':'subscribe_trigger','trigger':{'platform':'state','entity_id':list(self.entities)}})):
                await ws.send({'id':number,**request})
                while True:
                    reply=await ws.message(HANDSHAKE)
                    if reply.get('type')!='event':break        # an event of subscription 1 may come before the second result
                    if reply.get('id')==1:await self.take(reply.get('event'))
                if reply.get('id')!=number or reply.get('type')!='result' or reply.get('success') is not True:raise ValueError('subscription')
            self.subscribed=True
            await self.set_available(True)
            while True:
                message=await ws.message(self.quiet,self.pong)
                if message.get('type')!='event':continue
                if message.get('id')==1:await self.take(message.get('event'))
                elif message.get('id')==2:await self.take_state(message.get('event'))
        finally:ws.close()
    async def set_available(self,available):
        if available==self.available:return
        self.available=available;trace('available',available=available)
        if self.changed is not None:
            try:await self.changed()
            except Exception:trace('announce_error')   # a lost tablet must never stop the doorbell
    async def announce(self,event):
        if self.deliver is not None:
            try:await self.deliver(self.frame(event))
            except Exception:trace('announce_error')
    async def new_event(self,identity,kind,at,source):
        """A new ring or person: kept, remembered, and told to the tablets."""
        event={'key':identity,'id':self.tablet_id(identity),'kind':kind,'at':at.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
               'clip':None,'fetching':False,'kept':self.clock(),'source':source,
               'nest':identity if source=='nest' else None,'entity':identity if source=='entity' else None}
        self.events[identity]=event;self.seen[identity]=event['kept']
        while len(self.events)>KEEP:self.events.popitem(last=False)
        trace('event',kind=kind,source=source)
        await self.announce(event)
        return event
    async def take_state(self,event):
        """One firing of the state trigger: a new ring or person only from one of the doorbell's
        two event entities, changing from a time it reported before to a new time within 60 s of
        now, with the event_type of that entity's kind. An entity that was not there before
        (from_state null: a restart restoring its state) or was unavailable or unknown never rings."""
        variables=event.get('variables') if isinstance(event,dict) else None
        data=variables.get('trigger') if isinstance(variables,dict) else None
        if not isinstance(data,dict):return
        entity=data.get('entity_id')
        if entity not in self.entities:return                          # the trigger names only these two
        event_type,kind=self.entities[entity]
        old,new=data.get('from_state'),data.get('to_state')
        if not isinstance(old,dict) or not isinstance(new,dict):return
        if old.get('state') in NOT_THERE or not isinstance(old.get('state'),str) or new.get('state')==old.get('state'):return
        if not isinstance(new.get('attributes'),dict) or new['attributes'].get('event_type')!=event_type:return    # camera_motion, sound ...: nothing
        state=new.get('state');at=moment(state)
        if at is None or len(state)>64 or not re.fullmatch('[\x21-\x7e]+',state):trace('undated_dropped',kind=kind,source='entity');return
        age=self.wall()-at.timestamp()
        if abs(age)>FRESH:trace('stale_dropped',kind=kind,age_s=round(age),source='entity');return
        identity=('entity',entity,state)
        self.expire()
        if identity in self.events or identity in self.seen:return
        known=self.unbound(kind,'nest')
        if known is not None:
            # The nest_event came first this time (the entity path was late): the same ring or
            # person, already told. Bound, never rung again.
            known['entity']=identity;self.seen[identity]=self.clock();trace('bound',kind=kind,source='entity');return
        await self.new_event(identity,kind,at,'entity')
    def unbound(self,kind,source):
        """The oldest event of this kind started from `source` ('entity' or 'nest'), still kept,
        not yet bound to the other path, begun at most BIND_SECONDS ago; or None."""
        now=self.clock();other='nest' if source=='entity' else 'entity'
        return next((e for e in self.events.values() if e['source']==source and e['kind']==kind and e[other] is None and now-e['kept']<=BIND_SECONDS),None)
    async def take(self,event):
        """One `nest_event` as Home Assistant fired it."""
        if not isinstance(event,dict) or event.get('event_type')!='nest_event' or not isinstance(event.get('data'),dict):return
        data=event['data']
        if data.get('device_id')!=self.device_id:return               # another camera
        kind=KINDS.get(data.get('type'))
        if kind is None:return                                          # motion, sound, ...: nothing
        nest_id=data.get('nest_event_id')
        if not isinstance(nest_id,str) or not re.fullmatch(NEST_ID,nest_id):trace('malformed',kind=kind);return
        self.expire()
        known=next((e for e in self.events.values() if e['nest']==nest_id),None)
        if known is None:
            if nest_id in self.seen:return                              # already rung, then let go: never again
            known=self.unbound(kind,'entity')
            if known is not None:
                # The same ring (or person) the entity already reported: no second one for the
                # tablets; from here on it is this event, and its clip comes to that tablet id.
                known['nest']=nest_id;self.seen[nest_id]=self.clock();trace('bound',kind=kind)
            else:
                at=moment(data.get('timestamp'))
                if at is None:trace('undated_dropped',kind=kind,source='nest');return
                age=self.wall()-at.timestamp()
                if age>FRESH:trace('stale_dropped',kind=kind,age_s=round(age),source='nest');return
                known=await self.new_event(nest_id,kind,at,'nest')
        path=self.image(data.get('attachment'))
        if path is not None and not known['fetching']:
            known['fetching']=True                                      # one fetch per event, whatever becomes of it
            task=asyncio.create_task(self.get_clip(known,path))
            self.fetches.add(task);task.add_done_callback(self.fetches.discard)
    def image(self,attachment):
        """The attachment's GIF thumbnail path, for this doorbell only; anything else is None.
        The token is only ever sent to this one path shape on the configured Home Assistant."""
        path=attachment.get('image') if isinstance(attachment,dict) else None
        if not isinstance(path,str) or not re.fullmatch(r'/api/nest/event_media/%s/[A-Za-z0-9_.~=+-]{1,1024}/thumbnail'%self.device_id,path) or '..' in path:return None
        return path
    async def get_clip(self,event,path):
        """The clip: one request and, if it fails, one more RETRY_SECONDS later (on 2026-12-09 a
        second ring's first request was answered 404), never a third."""
        for attempt in (1,2):
            try:clip=await asyncio.get_running_loop().run_in_executor(self.pool,self.fetch,path)
            except Exception as exc:
                trace('clip_failed',kind=event['kind'],attempt=attempt,**failure(exc))
                if attempt==2:return
                await asyncio.sleep(self.retry)
                self.expire()
                if self.events.get(event['key']) is not event:return    # expired or evicted meanwhile
                continue
            break
        self.expire()
        if self.events.get(event['key']) is not event:return            # expired or evicted meanwhile
        event['clip']=clip;trace('clip',kind=event['kind'],bytes=len(clip))
        await self.announce(event)
    def fetch(self,path):
        """One GET of the thumbnail with the token: a GIF of at most CLIP_MOST bytes, read to the
        end within CLIP_SECONDS, or an exception."""
        deadline=time.monotonic()+CLIP_SECONDS
        request=urllib.request.Request(self.base+path,headers={'Authorization':'Bearer '+self.token})
        try:response=self.opener.open(request,timeout=HANDSHAKE)
        except urllib.error.HTTPError as exc:
            exc.close();raise
        with response:
            length=response.headers.get('Content-Length')
            if length is not None and (not length.isdigit() or int(length)>CLIP_MOST):raise ValueError('clip size')
            data=bytearray()
            while True:
                if time.monotonic()>deadline:raise TimeoutError('clip')
                chunk=response.read(65536)
                if not chunk:break
                data+=chunk
                if len(data)>CLIP_MOST:raise ValueError('clip size')
        if not data.startswith((b'GIF87a',b'GIF89a')):raise ValueError('not a GIF')
        return bytes(data)
    # ---- the tablets ---------------------------------------------------------------------------
    def clip_frames(self,tablet_id):
        """The doorbell_clip frames answering a request, in order. An id that is unknown, expired,
        or whose clip has not arrived is one part with parts 0. Yields lazily: a 2 MiB clip is
        never held as base64 all at once."""
        self.expire()
        clip=next((e['clip'] for e in self.events.values() if e['id']==tablet_id),None)
        if not clip:
            yield {'v':1,'type':'doorbell_clip','id':tablet_id,'part':0,'parts':0,'data':''};return
        parts=(len(clip)+PART-1)//PART
        for n in range(parts):
            yield {'v':1,'type':'doorbell_clip','id':tablet_id,'part':n,'parts':parts,'data':base64.b64encode(clip[n*PART:(n+1)*PART]).decode('ascii')}
    def close(self):
        for task in list(self.fetches):task.cancel()
        self.pool.shutdown(wait=True,cancel_futures=True)
