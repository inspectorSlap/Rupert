#!/usr/bin/env python3
"""Development TLS gateway with mock controls or read-only RupertLife display.

The gateway authenticates each tablet's session, checks every message it sends with the
validators generated from protocol/schemas, and dispatches it by type to the one capability that
handles it (gateway/capabilities: lights, light-groups, room-lights, tv, rupertlife, doorbell,
tv-text, tv-titles, home-data, and transport for what every gateway takes). What an instance has comes from its room file
(--room, protocol/room-v1.md) or from the options it ran with before (room.py)."""
import argparse, asyncio, collections, hmac, json, re, ssl, stat, time
from pathlib import Path
from light_trace import trace
# Every message a tablet sends, every file the gateway reads, is checked by the validators
# generated from protocol/schemas (tools/codegen/generate.py). The module is installed beside
# this file; in the repository gateway/protocol_validators.py links to the generated one.
import protocol_validators as pv
MAX_LINE = 65536
# Connections. A connection that has finished TLS has AUTH_DEADLINE seconds to send a
# valid hello. At most PENDING_MOST connections wait for their hello at once, apart from the
# tablets' sessions: a new one past that closes the oldest waiting connection of the address
# that holds the most, so connections that never authenticate cannot fill the gateway or keep an
# enrolled tablet out. At most SESSIONS_MOST authenticated sessions, one per enrolled tablet.
# The numbers are protocol/schemas/constants.json's.
AUTH_DEADLINE = pv.CONSTANTS['auth_deadline_seconds']
PENDING_MOST = pv.CONSTANTS['unauthenticated_most']
SESSIONS_MOST = pv.CONSTANTS['sessions_most']
# What a client may advertise (constants.json capability_*): nothing, or the light capability
# followed by any of the optional ones in this order. Each optional one only ever accompanies
# the light capability; the doorbell call comes after all of them, and only after the doorbell.
# light-attempts-v1: this client reads one more field in a lamp result, `attempts`, 1 or 2:
# whether the request was sent once more after the lamps did not follow the first. A client
# that does not advertise it is sent results exactly as before.
# room-lights-v1: this client takes `room_lights` frames and may send `room_light_set` to a gateway
# with room lights (protocol/room-lights-v1.md). It comes after the others but the doorbell; such
# a gateway sends no `lighting` frames, so a light-state-v1 before it brings nothing there.
# room-names-v1: this client reads what the room's own settings call things: `lights` in a group row,
# `label`, `season` and `levels` in a scene row and `name` in a TV row (protocol/room-names-v1.md).
# doorbell-v1: this client takes `doorbell` and `doorbell_event` frames and may send
# `doorbell_clip_get` (protocol/doorbell-v1.md). It comes last. Only a gateway with the doorbell
# takes it: anywhere else it is refused, as it was before there was a doorbell.
# doorbell-call-v1: this client may ask to listen to and watch the door (protocol/doorbell-call-v1.md)
# and takes `doorbell_call_ready`, `doorbell_call`, `doorbell_call_video` and `doorbell_call_audio`
# frames. It comes after doorbell-v1 and only with it, so only a gateway with the doorbell takes it.
import capabilities
from capabilities import HANDLERS,ORDER,BUILD_ORDER,private_json
from capabilities.lights import LIGHT_PACE_MAX,LampRequests,light_pace,light_second_attempt
from capabilities.doorbell import DOORBELL_CLIP_LINE
CLASSES=capabilities.load()
# The start options and the room file are read by room.py (the room description); these names
# stay here for the callers that know them from here.
import room
from room import start_options,start_members,start_room,start_room_lights,start_call_window,ROOM_LIGHTS_REFUSES
def valid_actions(actions):
    """Is this a capability list a tablet may advertise (transport-v1 capabilities, actions)?"""
    return pv.valid('transport-v1','capabilities',{'v':1,'type':'capabilities','runtime':pv.CONSTANTS['runtime_name'],
                    'schema_versions':pv.CONSTANTS['schema_versions'],'controls':['text'],'actions':actions})

def valid_interface(obj):
    """An interface (transport-v1 interface): the --interface file and every snapshot. Title and
    labels count UTF-16 units, as the tablet does. Raises pv.Invalid, a ValueError."""
    pv.check('transport-v1','interface',obj)
    return obj

# The messages a tablet may send after hello, by type: the contract and message that check it
# (each handled by one capability, capabilities.HANDLERS).
MESSAGES={kind:(contract,name) for kind,(contract,name,_) in HANDLERS.items()}

class Gateway:
    def __init__(self, devices, interface, lighting=None, tv=None, groups=None, room_lights=None, doorbell=None, calls=None, rupertlife=None, tv_text=None, tv_titles=None, comms=None, home_data=None, groceries=None, house=None, scene_save=None, recipes=None):
        if not isinstance(devices,dict) or not 1 <= len(devices) <= 32: raise ValueError('device count')
        for ident,token in devices.items():
            if not re.fullmatch('[a-z][a-z0-9_-]{0,63}',ident) or not isinstance(token,str) or not re.fullmatch('[A-Za-z0-9_-]{43,128}',token): raise ValueError('credential format')
        self.devices=devices
        self.writers={}             # tablet -> its session's writer, while it lasts
        # Every lamp request, whichever capability carries it: one at a time per tablet.
        self.lamp_requests=LampRequests(self)
        self.transport=CLASSES['transport'](self,None)
        # The room's capabilities, in ORDER, each checked against the gateway as it is attached.
        self.caps={}
        given={'lights':lighting,'light-groups':groups,'room-lights':room_lights,'tv':tv,'rupertlife':rupertlife,'doorbell':doorbell,'tv-text':tv_text,'tv-titles':tv_titles,'comms':comms,'home-data':home_data,'groceries':groceries,'house':house,'scene-save':scene_save,'recipes':recipes}
        for name in ORDER:
            if given[name] is None:continue
            capability=CLASSES[name](self,given[name],calls) if name=='doorbell' else CLASSES[name](self,given[name])
            self.caps[name]=capability
            capability.check();capability.attached()
        # The doorbell call (doorbell_call.DoorbellCalls): only with the doorbell, for its tablets.
        if calls is not None and (doorbell is None or not calls.devices.issubset(doorbell.devices)):raise ValueError('doorbell calls need the doorbell')
        self.states={k:json.loads(json.dumps(valid_interface(interface))) for k in devices}
        self.events={k:collections.OrderedDict() for k in devices}
        self.capabilities={}
        self.health={}
        self.active=set()
        self.connections=0          # open connections, authenticated or not
        self.pending={}             # writer -> its peer address: connections still waiting for hello, oldest first
    def capability_list(self):
        """The room's capabilities, in the gateway's order."""
        return [self.caps[name] for name in ORDER if name in self.caps]
    def context(self,ident):
        """What a tablet's message is checked against (protocol/schemas/README.md): this gateway's
        configuration, today's room scenes, the interface this tablet was given and what its
        session advertised (nothing until it has). Which tablets each part of the configuration
        serves is authorization, checked where the message is handled."""
        context={'doorbell':False,'calls':False,
                 'capabilities':list(self.capabilities.get(ident,{}).get('actions',[])),
                 'controls':{c['id']:c['type'] for c in self.states[ident]['controls']}}
        for capability in self.capability_list():capability.context(ident,context)
        return context
    def capabilities_context(self):
        """What a capability list is checked against: doorbell-v1 only with the doorbell,
        tv-text-v1 only with the keyboard path to the TV, tv-titles-v1 only with the room's
        titles (and only with one of the two is tv given)."""
        context={'doorbell':'doorbell' in self.caps}
        if 'tv-text' in self.caps:context['tv']={'text':True}
        if 'tv-titles' in self.caps:context.setdefault('tv',{})['titles']=True
        if 'comms' in self.caps:context['comms']=True
        return context
    def admit(self,writer):
        """A connection that finished TLS waits for its hello on its own small budget. Past
        PENDING_MOST, the oldest waiting connection of the address holding the most waiting ones
        is closed at once: one address cannot hold the budget, and a tablet that sends its hello
        as soon as TLS is up is not pushed out by connections that never send one."""
        peer=writer.get_extra_info('peername') if hasattr(writer,'get_extra_info') else None
        self.pending[writer]=peer[0] if isinstance(peer,tuple) and peer else None
        if len(self.pending)<=PENDING_MOST:return
        held=collections.Counter(self.pending.values());most=max(held.values())
        oldest=next(w for w,address in self.pending.items() if held[address]==most)
        del self.pending[oldest]
        print(json.dumps({'event':'unauthenticated_closed','reason':'pending_limit'}),flush=True)
        transport=getattr(oldest,'transport',None)
        if transport is not None:transport.abort()
        else:oldest.close()
    async def read(self, reader, timeout=20):
        line=await asyncio.wait_for(reader.readline(),timeout)
        if not line or len(line)>MAX_LINE or not line.endswith(b'\n'): raise ValueError('frame')
        obj=json.loads(line,parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite')))
        if not isinstance(obj,dict) or type(obj.get('v')) is not int or obj['v'] != 1: raise ValueError('version')
        return obj
    async def write(self, writer, obj, most=MAX_LINE):
        line=json.dumps(obj,separators=(',',':'),ensure_ascii=False).encode()+b'\n'
        if len(line)>most: raise ValueError('frame size')
        writer.write(line); await asyncio.wait_for(writer.drain(),5)
    def can(self,ident,action):
        return action in self.capabilities.get(ident,{}).get('actions',[])
    async def client(self, reader, writer):
        identity=None
        sessions={}                 # capability name -> its state for this session
        self.connections+=1
        self.admit(writer)
        try:
            hello=await self.read(reader,AUTH_DEADLINE)
            pv.check('transport-v1','hello',hello)
            # The credential itself in constant time, here rather than by the validator.
            ident=hello['device_id']; token=hello['token']
            if not hmac.compare_digest(token,self.devices.get(ident,'')) or ident not in self.devices: raise ValueError('auth')
            if ident in self.active: raise ValueError('device already connected')
            if len(self.active)>=SESSIONS_MOST: raise ValueError('session limit')
            self.pending.pop(writer,None)
            identity=ident; self.active.add(ident); self.writers[ident]=writer; self.capabilities.pop(ident,None)
            await self.write(writer,{'v':1,'type':'snapshot','interface':self.states[ident]})
            print(json.dumps({'event':'authenticated_session'}),flush=True)
            window=asyncio.get_running_loop().time(); count=0
            while True:
                message=await self.read(reader)
                now=asyncio.get_running_loop().time()
                if now-window >= 1: window=now; count=0
                count+=1
                if count>64: raise ValueError('rate')
                kind=message.get('type')
                if not isinstance(kind,str) or kind not in HANDLERS: raise ValueError('message type')
                contract,name,owner=HANDLERS[kind]
                # The message against its contract, this gateway and what this session
                # advertised; anything it refuses ends the session. What follows, in the one
                # capability that handles it, is who may send it and the session's own state
                # (one light request at a time, ids used twice).
                if kind=='capabilities':pv.check(contract,name,message,self.capabilities_context())
                elif kind!='interaction':pv.check(contract,name,message,self.context(ident))
                capability=self.transport if owner=='transport' else self.caps.get(owner)
                if capability is None: raise ValueError('not a capability of this gateway')
                if owner=='transport':state={'now':now}
                else:
                    if owner not in sessions:sessions[owner]=capability.session()
                    state=sessions[owner]
                await capability.handle(kind,ident,writer,message,state)
        except (ValueError,TypeError,KeyError,RecursionError,ConnectionError,asyncio.TimeoutError):
            pass
        finally:
            self.pending.pop(writer,None)
            if identity is not None:
                # Each capability forgets what this session had waiting (its clips, its call,
                # its TV keys); nothing is written.
                for capability in self.capability_list():capability.ended(identity,writer,sessions.get(capability.NAME))
                self.active.discard(identity); self.writers.pop(identity,None)
            self.connections-=1
            writer.close()
            try: await writer.wait_closed()
            except (ConnectionError,asyncio.TimeoutError,ssl.SSLError): pass

    # ---- the gateway as callers knew it before the capability registry -----------------------------
    # Its adapters by their old names (set one to replace that capability's adapter, None to take
    # the capability away; nothing is wired, as before), the lamp requests' slot and pacing, and
    # the capabilities' reads and broadcasts.
    def adapter(self,name):
        capability=self.caps.get(name)
        return None if capability is None else capability.adapter
    def replace(self,name,adapter,**more):
        if adapter is None:self.caps.pop(name,None)
        else:self.caps[name]=CLASSES[name](self,adapter,**more)
    lighting=property(lambda self:self.adapter('lights'),lambda self,v:self.replace('lights',v))
    groups=property(lambda self:self.adapter('light-groups'),lambda self,v:self.replace('light-groups',v))
    room_lights=property(lambda self:self.adapter('room-lights'),lambda self,v:self.replace('room-lights',v))
    tv=property(lambda self:self.adapter('tv'),lambda self,v:self.replace('tv',v))
    doorbell=property(lambda self:self.adapter('doorbell'),lambda self,v:self.replace('doorbell',v,calls=getattr(self.caps.get('doorbell'),'calls',None)))
    @property
    def calls(self):return getattr(self.caps.get('doorbell'),'calls',None)
    @calls.setter
    def calls(self,calls):
        if 'doorbell' in self.caps:self.caps['doorbell'].calls=calls
        elif calls is not None:raise ValueError('doorbell calls need the doorbell')
    def _cap_attr(name,attribute):
        return property(lambda self:getattr(self.caps[name],attribute) if name in self.caps else None,
                        lambda self,v:setattr(self.caps[name],attribute,v) if name in self.caps else None)
    light_states=_cap_attr('lights','states')
    group_frame=_cap_attr('light-groups','frame')
    room_frame=_cap_attr('room-lights','frame')
    del _cap_attr
    light_busy=property(lambda self:self.lamp_requests.busy)
    light_tasks=property(lambda self:self.lamp_requests.tasks)
    light_pace=property(lambda self:self.lamp_requests.pace,lambda self,v:setattr(self.lamp_requests,'pace',v))
    light_sent=property(lambda self:self.lamp_requests.sent,lambda self,v:setattr(self.lamp_requests,'sent',v))
    def pace_lights(self,seconds):self.lamp_requests.pace_lights(seconds)
    async def light_hold(self,ident,writer,event,control):return await self.lamp_requests.hold(ident,writer,event,control)
    async def refresh_groups(self):await self.caps['light-groups'].refresh()
    async def refresh_room_lights(self):await self.caps['room-lights'].refresh()
    async def tv_result(self,ident,writer,action,outcome):await self.caps['tv'].result(ident,writer,action,outcome)
    async def broadcast_tv(self):
        if 'tv' in self.caps:await self.caps['tv'].broadcast()
    async def broadcast_tv_apps(self):
        if 'tv' in self.caps:await self.caps['tv'].broadcast_apps()
    async def broadcast_doorbell(self):
        if 'doorbell' in self.caps:await self.caps['doorbell'].broadcast()
    async def broadcast_doorbell_event(self,frame):
        if 'doorbell' in self.caps:await self.caps['doorbell'].broadcast_event(frame)

# The capabilities' Home Assistant reads, by the names they had (tests start them on a gateway).
async def poll_lights(gateway,interval=3):await gateway.caps['lights'].poll(interval)
async def poll_room_lights(gateway,interval=3):await gateway.caps['room-lights'].poll(interval)
async def poll_tv(gateway,interval=5):await gateway.caps['tv'].poll(interval)

def build(args):
    """Everything the gateway these options describe is made of, built in the order the gateway
    always built it: its description (--room, or the old options), the interface, then each
    capability (capabilities.BUILD_ORDER: the RupertLife adapter, the lights, the lamp group, the
    TV, the doorbell), then the gateway itself with its tablets' credentials, its pacing and its
    second-attempt policy. Nothing is listened on. Returns (gateway, RupertLife adapter or None,
    the description)."""
    description=room.describe(args)
    interface=valid_interface(json.loads(Path(args.interface).read_text()))
    if description['name'] is not None:interface=valid_interface({**interface,'title':description['name']})
    built={}
    for name in BUILD_ORDER:
        made=CLASSES[name].build(description,built,interface)
        if name=='rupertlife':made,interface=made
        built[name]=made
    gateway=Gateway(private_json(args.credentials),interface,built['lights'],built['tv'],built['light-groups'],built['room-lights'],
                    built['doorbell'],built.get('calls'),rupertlife=built['rupertlife'],tv_text=built['tv-text'],tv_titles=built['tv-titles'],comms=built['comms'],home_data=built['home-data'],groceries=built['groceries'],house=built['house'],scene_save=built['scene-save'],recipes=built['recipes'])
    pace=light_pace(description['pacing'])
    if pace and gateway.lighting is None:raise ValueError('--light-min-interval needs --home-assistant-config')
    if pace:gateway.pace_lights(pace)
    # A room-lights gateway sends nothing twice whatever this says; it has no lamp adapter to set.
    if gateway.room_lights is None:light_second_attempt(gateway.lighting,description['second_attempt'])
    return gateway,built['rupertlife'],description

async def run(args):
    gateway,adapter,description=build(args)
    context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.minimum_version=ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(args.cert,args.key)
    bind=args.bind
    if args.bind_interface:
        from network import interface_ipv4
        bind=interface_ipv4(args.bind_interface)
    server=await asyncio.start_server(gateway.client,bind,args.port,ssl=context,limit=MAX_LINE,ssl_handshake_timeout=5,ssl_shutdown_timeout=3)
    print(json.dumps({'event':'gateway_listening','adapter':'rupertlife-read-only' if adapter is not None else 'mock-only'}),flush=True)
    gateway.bind=bind       # the address this gateway listens on: a capability with a listener of its own (tv-titles) uses the same
    # Each capability's reads and lanes, in the gateway's order.
    tasks=[asyncio.create_task(work) for capability in gateway.capability_list() for work in capability.tasks()]
    if args.bind_interface:
        from network import watch_interface
        tasks.append(asyncio.create_task(watch_interface(args.bind_interface,bind)))
    try:
        async with server:
            tasks.append(asyncio.create_task(server.serve_forever()))
            done,_=await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
            for task in done: task.result()
    finally:
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks,return_exceptions=True)
        await asyncio.gather(*list(gateway.light_tasks),return_exceptions=True)
        for capability in gateway.capability_list():await capability.close()

def parser():
    p=argparse.ArgumentParser()
    for name in ('credentials','interface','cert','key'): p.add_argument('--'+name,required=True)
    p.add_argument('--home-assistant-config',help='Private opt-in one-room configuration of one to three lights')
    p.add_argument('--light-ledger',help='Private durable action ledger path')
    p.add_argument('--light-min-interval',type=float,default=0.0,help='Opt-in pacing: least seconds between two lamp requests reaching Home Assistant (0 to 5; 0 is off)')
    p.add_argument('--light-second-attempt',choices=('on','off'),default='on',help='A lamp request that Home Assistant accepted and the lamps did not follow is sent once more, never a third time, and not once anything newer has been asked (on by default; off sends every request exactly once)')
    p.add_argument('--light-group',help='Opt-in room level, tone and scenes for the configured lamps, under this group id')
    p.add_argument('--light-group-entity',help='The one Home Assistant light that is all of the lamp group\'s lamps as a group: room commands go to it as one request, and room power is offered')
    p.add_argument('--light-group-members',help='The lights of the configuration that are the room\'s lamp group, as id,id (control ids). Level, tone, scenes and room power are for these only; any other light keeps only its own on/off. Required when the configuration binds three lights; absent, the group is every light. Needs --light-group')
    p.add_argument('--light-scenes',help='This gateway\'s own scenes in place of the default four, as name=level,name=level: 1 to 8 scenes, a level 0 (off) to 100 for the whole room. Needs --light-group')
    p.add_argument('--room-scenes',help='Whole-room scenes in place of the lamp-only ones: a non-secret JSON file (protocol/room-scenes-v1.md) of scenes that each set the lamps (a level and a tone, or a tone per lamp) and, with --light-ceiling-group, the ceiling, some only in a season of dates. Needs --light-group and --light-group-entity; not with --light-scenes')
    p.add_argument('--light-ceiling-group',help='A second group row, under this id, for the one light of the configuration that is not in the lamp group: a level while it is on, and on or off. Needs --room-scenes')
    p.add_argument('--room-lights',help='Room lights (protocol/room-lights-v1.md) in place of the lamp adapter and any light group: a non-secret JSON file of 1 to 8 independent lights and the room\'s scenes, each of which sets every light; the private --home-assistant-config binds each light (and names the mode select and script of a light with modes). Needs --home-assistant-config; not with --light-group or its options, --light-scenes, --room-scenes or --light-min-interval')
    p.add_argument('--tv-config',help='Private opt-in one-TV configuration')
    p.add_argument('--tv-recents',help='File where the TV keeps the apps seen in front lately and hand-written pins (tv-app-v1). Needs an app key in --tv-extra-keys')
    p.add_argument('--tv-follow-front',action='store_true',help='Ask the TV every few seconds which streaming app is in front (what is on, Recents). Off by default: on 2026-12-09 that polling made the TVs\' apps fail')
    p.add_argument('--tv-direct-power',action='store_true',help='Send the TV\'s power key over the gateway\'s own paired connection to the TV (the keyboard\'s, --tv-text) instead of through Home Assistant, and confirm it with the TV\'s own answer. Home Assistant drops keys for about twenty seconds after a power-off and loses some power-ons (2026-12-11). Needs --tv-text and the TV\'s local API address')
    p.add_argument('--tv-extra-keys',help='Opt-in TV keys beyond the fixed list, as name,name from rewind, fast_forward, play_pause and the streaming apps app_hulu, app_netflix, app_prime, app_hbo, app_disney, app_plex, app_youtube. Each must also be listed in the TV configuration. Needs --tv-config')
    p.add_argument('--tv-text',help='Private opt-in keyboard path to the TV (tv-text-v1): an owner-only JSON file {"host": the TV\'s IPv4, "pairing_file": the owner-only file `tv_text.py pair` wrote}. Tablets that advertise tv-text-v1 may then type into the text box the TV has open, over the gateway\'s own connection to the TV, opened only while a tablet has its keyboard open. Missing or not valid, the gateway runs as without it. Needs --tv-config')
    p.add_argument('--tv-titles',help='Private opt-in TV titles (tv-titles-v1): an owner-only JSON file {"host": the TV\'s IPv4, "family": its family in the launch table, "helper": {"key", "port"}, "services": [app keys], "catalogue": {...}}. Tablets that advertise tv-titles-v1 may then search a catalogue and open a title on the TV through the helper app installed on it, by the reviewed launch table only. Missing or not valid, the gateway runs as without it. Needs --tv-config and --tv-titles-state')
    p.add_argument('--tv-titles-state',help='File where the TV keeps the titles opened from its tablets (owner-only; this TV\'s only); the catalogue cache is the directory beside it. Needs --tv-titles')
    p.add_argument('--tv-name',help='What the TV is called on tablets that ask for the room\'s names (room-names-v1); without it they say the room\'s name and TV. Needs --tv-config')
    p.add_argument('--room-name',help='What the room is called on its tablets, in place of the title of the --interface file')
    p.add_argument('--comms',metavar='CLIENT',help='The family\'s messages (comms-v1): the name this gateway has among the clients of the messages service on this machine. Without it the gateway takes no messages.')
    p.add_argument('--comms-socket',help='Where that service listens (default /run/rupert-comms/comms.sock); only with --comms.')
    p.add_argument('--doorbell',help='Private opt-in doorbell configuration (protocol/doorbell-v1.md): the Nest doorbell\'s events from Home Assistant\'s WebSocket API, a ring or a person seen, and the clip of each, for the tablets it allows that advertise doorbell-v1. With a "camera" (protocol/doorbell-call-v1.md) those tablets may also listen to and watch the door')
    p.add_argument('--doorbell-call-window',type=int,default=180,help='Seconds after a ring or a person at the door in which a tablet may start a call (doorbell-call-v1): 0 to 3600, 0 for never. Default 180. Needs --doorbell')
    p.add_argument('--home-data',help='Private opt-in display data from RupertHome, the weather (home-data-v1): an owner-only JSON file {"base_url": RupertHome\'s house endpoint, "token": its home-data credential}. Missing or not valid, the gateway runs without it. Needs --home-data-state')
    p.add_argument('--home-data-state',help='File where the last good copy is kept (owner-only). Needs --home-data')
    p.add_argument('--groceries',help='Private opt-in groceries from RupertHome (groceries-v1): an owner-only JSON file {"base_url": RupertHome\'s house endpoint, "token": its groceries credential}. Missing or not valid, the gateway runs without')
    p.add_argument('--groceries-state',help='File where the last good copy and the changes not yet sent on are kept (owner-only). Needs --groceries')
    p.add_argument('--house',help='Private opt-in house (house-v1): an owner-only JSON file with every room\'s lights and TV, for the household\'s tablet (protocol/house-v1.md). Needs --light-ledger. Missing or not valid, the gateway runs without')
    p.add_argument('--saved-scenes',help='Opt-in saved scenes (scene-save-v1): the file, in the room\'s state directory, where the room\'s scenes are kept as a tablet saved them by holding one, with the last 20 versions of each (protocol/scene-save-v1.md). The household\'s gateway may name the same file in house.json: both write it under its lock. Needs --room-lights or --room-scenes')
    p.add_argument('--recipes',metavar='SOCKET',help='Opt-in recipes on this gateway\'s tablets (recipes-v1): the socket of the recipe service on this machine, /run/rupert-recipes/recipes.sock (recipes/README.md)')
    p.add_argument('--rupertlife-config',help='Owner-only read-only upstream adapter configuration')
    p.add_argument('--rupertlife-cache',help='Private durable last-display cache; only used with the read-only adapter')
    p.add_argument('--bind-interface',help='Bind only the current IPv4 of this Linux interface; restart on address change')
    p.add_argument('--room',help='The room description (protocol/room-v1.md): a non-secret JSON file of the capabilities this instance has and their settings, in place of every option from --home-assistant-config to --rupertlife-cache, none of which is then taken. Files it names are beside it; its private files (lights.json, tv.json, tvtext.json, tvtitles.json, doorbell.json, homedata.json, adapter.json) keep their entity ids and tokens')
    p.add_argument('--bind',default='127.0.0.1'); p.add_argument('--port',type=int,default=9443)
    return p

if __name__=='__main__':
    p=parser()
    args=p.parse_args()
    # A scene set or key list that is not understood, or a room file that is not one, stops the
    # gateway here, with one line.
    try:
        if args.room is None:
            start_room_lights(args);start_options(args);start_members(args);start_room(args);start_call_window(args);room.start_saved(args)
            if args.tv_text and not args.tv_config:raise ValueError('--tv-text needs --tv-config')
            room.start_titles(args);room.start_names(args)
        else:room.describe(args)
    except ValueError as error:p.error(str(error))
    asyncio.run(run(args))
