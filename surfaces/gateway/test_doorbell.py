"""The doorbell (doorbell-v1) without a network beyond loopback: a fake Home Assistant that speaks
its WebSocket API and serves the Nest media path, the doorbell client against it, and the gateway
over real TLS. Nothing here says anything about a real doorbell, Home Assistant or tablet."""
import argparse,asyncio,base64,contextlib,datetime,hashlib,io,json,os,re,socket,ssl,sys,time,unittest,uuid
from pathlib import Path
import doorbell as bell
import server,test_transport
from doorbell import Doorbell,parse_doorbell

HERE=Path(__file__).resolve().parent
DEVICE='0123456789abcdef0123456789abcdef'
OTHER='fedcba9876543210fedcba9876543210'
CONFIG={'base_url':'http://127.0.0.1:8123','token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
        'doorbell':{'id':'front_door','label':'Front door','device_id':DEVICE,'events':{'chime':'event.front_door_chime','motion':'event.front_door_motion'}}}
CHIME,MOTION='event.front_door_chime','event.front_door_motion'
SUBSCRIPTIONS=[{'type':'auth','access_token':'t'},{'id':1,'type':'subscribe_events','event_type':'nest_event'},{'id':2,'type':'subscribe_trigger','trigger':{'platform':'state','entity_id':[CHIME,MOTION]}}]
def config(**changes):return {**CONFIG,**changes}
def door(**changes):return config(doorbell={**CONFIG['doorbell'],**changes})
LS=['light-state-v1'];DB=LS+['doorbell-v1']
GIF=b'GIF89a'+bytes(range(256))*400          # 102406 bytes: three parts
def thumbnail(token,device=DEVICE):return '/api/nest/event_media/%s/%s/thumbnail'%(device,token)
def utc(seconds_ago=0.0):return (datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(seconds=seconds_ago)).isoformat()
def nest(kind='doorbell_chime',nest_id='nest-event-1',device=DEVICE,ago=1.0,image=None,**extra):
    data={'device_id':device,'type':kind,'timestamp':utc(ago),'nest_event_id':nest_id,**extra}
    if image is not None:data['attachment']={'image':image,'video':image.removesuffix('/thumbnail')}
    return data
def entity(entity_id=CHIME,event_type='doorbell_chime',ago=1.0,old='2026-12-09T10:00:00.000+00:00',new=None,old_state=True):
    """One change of an event entity, as {entity_id, old_state, new_state}: its state is the time
    of its last event. FakeHomeAssistant.change sends it as the state trigger reports it."""
    new=new if new is not None else utc(ago)
    attributes={'event_type':event_type,'event_types':['doorbell_chime'] if entity_id==CHIME else ['camera_motion','camera_person','camera_sound'],'device_class':'doorbell' if entity_id==CHIME else 'motion','friendly_name':'Front door'}
    state=lambda value:{'entity_id':entity_id,'state':value,'attributes':attributes,'last_changed':value,'last_updated':value,'context':{'id':'x','parent_id':None,'user_id':None}}
    return {'entity_id':entity_id,'old_state':state(old) if old_state else None,'new_state':state(new)}
def quiet(fn,*args):
    with contextlib.redirect_stdout(io.StringIO()):return fn(*args)

# ---- a fake Home Assistant ----------------------------------------------------------------------
def frame(opcode,payload,mask=None):
    n=len(payload)
    head=bytes([0x80|opcode])+(bytes([n|(0x80 if mask else 0)]) if n<126 else bytes([126|(0x80 if mask else 0)])+n.to_bytes(2,'big') if n<65536 else bytes([127|(0x80 if mask else 0)])+n.to_bytes(8,'big'))
    return head+(mask+bell.masked(payload,mask) if mask else payload)

class FakeHomeAssistant:
    """/api/websocket as Home Assistant answers it (auth_required, auth, subscribe_events, events)
    and GET of the Nest media path, both on one loopback port as on the real host."""
    def __init__(self):
        self.token='t';self.connections=0;self.sessions=[];self.live=None;self.media={};self.media_calls=[]
        self.pongs=True;self.pings=[];self.answers=[];self.subscribed=asyncio.Event();self.port=0;self.server=None
    async def start(self):
        self.server=await asyncio.start_server(self.handle,'127.0.0.1',self.port);self.port=self.server.sockets[0].getsockname()[1]
    async def stop(self):
        """Home Assistant goes away: no listener, and the live connection dropped."""
        self.server.close()
        if self.live is not None:self.live.close()
        await self.server.wait_closed()
    @property
    def base(self):return 'http://127.0.0.1:%d'%self.port
    async def handle(self,reader,writer):
        try:
            head=(await reader.readuntil(b'\r\n\r\n')).decode('latin-1').split('\r\n')
            method,path,_=head[0].split(' ')
            headers={k.strip().lower():v.strip() for k,_,v in (l.partition(':') for l in head[1:] if l)}
            if path=='/api/websocket':await self.websocket(reader,writer,headers)
            else:await self.get(writer,path,headers)
        except (asyncio.IncompleteReadError,ConnectionError,ValueError):pass
        finally:writer.close()
    async def get(self,writer,path,headers):
        self.media_calls.append((path,headers.get('authorization')))
        answer=self.media.get(path,(404,b'',True))
        if isinstance(answer,list):answer=answer.pop(0) if len(answer)>1 else answer[0]       # one answer per request, the last kept
        status,body,length=answer
        writer.write(b'HTTP/1.1 %d X\r\nContent-Type: image/gif\r\n'%status+(b'Content-Length: %d\r\n'%len(body) if length else b'')+b'Connection: close\r\n\r\n'+body)
        await writer.drain()
    async def receive(self,reader):
        """The next client frame: (opcode, payload). A client must mask every frame."""
        b0,b1=await reader.readexactly(2)
        assert b1&0x80,'unmasked client frame'
        n=b1&0x7f
        if n==126:n=int.from_bytes(await reader.readexactly(2),'big')
        elif n==127:n=int.from_bytes(await reader.readexactly(8),'big')
        mask=await reader.readexactly(4)
        return b0&0x0f,bell.masked(await reader.readexactly(n),mask)
    async def send(self,writer,obj):writer.write(frame(0x1,json.dumps(obj).encode()));await writer.drain()
    async def websocket(self,reader,writer,headers):
        self.connections+=1
        accept=base64.b64encode(hashlib.sha1(headers['sec-websocket-key'].encode()+bell.GUID).digest())
        writer.write(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+b'\r\n\r\n')
        session=[];self.sessions.append(session)
        await self.send(writer,{'type':'auth_required','ha_version':'2026.12.0'})
        _,raw=await self.receive(reader);session.append(json.loads(raw))
        if session[-1]!={'type':'auth','access_token':self.token}:
            await self.send(writer,{'type':'auth_invalid','message':'Invalid access token or password'});return
        await self.send(writer,{'type':'auth_ok','ha_version':'2026.12.0'})
        self.live=writer
        for _ in range(2):                        # nest_event, then the state trigger
            _,raw=await self.receive(reader);session.append(json.loads(raw))
            await self.send(writer,{'id':session[-1].get('id'),'type':'result','success':True,'result':None})
        self.subscribed.set()
        while True:
            opcode,payload=await self.receive(reader)
            if opcode==0x9:
                self.pings.append(payload)
                if self.pongs:writer.write(frame(0xA,payload));await writer.drain()
            elif opcode==0xA:self.answers.append(payload)
            elif opcode==0x8:return
    async def change(self,data):
        """What subscribe_trigger sends for a state trigger that fired."""
        trigger={'id':'0','idx':'0','alias':None,'platform':'state','entity_id':data['entity_id'],'from_state':data['old_state'],'to_state':data['new_state'],
                 'for':None,'attribute':None,'description':'state of %s'%data['entity_id']}
        await self.send(self.live,{'id':2,'type':'event','event':{'variables':{'trigger':trigger},'context':{'id':'x','parent_id':None,'user_id':None}}})
    async def fire(self,data):
        await self.send(self.live,{'id':1,'type':'event','event':{'event_type':'nest_event','data':data,'origin':'LOCAL','time_fired':utc(),'context':{'id':'x','parent_id':None,'user_id':None}}})

class Case(unittest.IsolatedAsyncioTestCase):
    """A fake Home Assistant and a doorbell client for it, its waits short."""
    async def asyncSetUp(self):
        self.ha=FakeHomeAssistant();await self.ha.start()
        self.bell=Doorbell(config(base_url=self.ha.base));self.bell.first,self.bell.longest=.02,.08;self.bell.retry=.05
        self.frames=[];self.availability=[]
        async def deliver(frame):self.frames.append(frame)
        async def changed():self.availability.append(self.bell.available)
        self.bell.deliver=deliver;self.bell.changed=changed
        self.task=None;self.out=contextlib.redirect_stdout(io.StringIO());self.out.__enter__()
    async def asyncTearDown(self):
        if self.task is not None:
            self.task.cancel();await asyncio.gather(self.task,return_exceptions=True)
        await asyncio.gather(*list(self.bell.fetches),return_exceptions=True)
        self.bell.close();await self.ha.stop();self.out.__exit__(None,None,None)
    def start(self):self.task=asyncio.create_task(self.bell.run())
    async def until(self,check,timeout=5,why=''):
        for _ in range(int(timeout/.01)):
            if check():return
            await asyncio.sleep(.01)
        self.fail('waited for %s: frames %r'%(why or check,self.frames))
    async def connected(self):
        self.start();await self.until(lambda:self.bell.available,why='available')
    def events(self):return [f['event'] for f in self.frames]

# ---- the private configuration ------------------------------------------------------------------
class ConfigTests(unittest.TestCase):
    def test_a_valid_configuration(self):
        d=Doorbell(CONFIG);self.addCleanup(d.close)
        self.assertEqual(d.row(),{'id':'front_door','label':'Front door','available':False})
        self.assertEqual((d.devices,d.base,d.device_id),(frozenset(['test-tablet']),'http://127.0.0.1:8123',DEVICE))
        self.assertEqual(d.entities,{CHIME:('doorbell_chime','ring'),MOTION:('camera_person','person')})
        Doorbell(config(base_url='https://ha.example',allow_local_http=False)).close()
        Doorbell(door(label='x'*24)).close();Doorbell(door(id='a'+'b'*23)).close();Doorbell(door(label='Vordertür 🚪')).close()
    def test_anything_else_is_refused_in_one_line_without_a_private_value(self):
        bad=[{**CONFIG,'extra':1},{k:v for k,v in CONFIG.items() if k!='token'},config(allow_local_http='yes'),config(allow_local_http=False),
             config(base_url='ftp://127.0.0.1'),config(base_url='http://127.0.0.1:8123/api'),config(base_url='http://user@127.0.0.1'),config(base_url='http://127.0.0.1:x'),
             config(base_url='http://127.0.0.1?a=1'),config(base_url=None),config(token=''),config(token='a b'),config(token='a\nb'),config(token=1),
             config(allowed_devices=[]),config(allowed_devices='test-tablet'),config(allowed_devices=['Bad Name']),config(allowed_devices=['a','a']),config(allowed_devices=['a','b','c','d','e']),
             config(doorbell=None),config(doorbell={'id':'front_door','label':'Front door'}),config(doorbell={**CONFIG['doorbell'],'entity_id':'camera.x'}),
             door(id='Front'),door(id='1door'),door(id='front-door'),door(id='a'*25),door(id=''),door(label=''),door(label='x'*25),door(label='a\nb'),door(label=1),
             door(device_id=DEVICE.upper()),door(device_id=DEVICE[:-1]),door(device_id='camera.front'),door(device_id=None),None,[],
             config(doorbell={k:v for k,v in CONFIG['doorbell'].items() if k!='events'}),door(events=None),door(events={'chime':CHIME}),door(events={'chime':CHIME,'motion':MOTION,'person':MOTION}),
             door(events={'chime':CHIME,'motion':CHIME}),door(events={'chime':'binary_sensor.front_door','motion':MOTION}),door(events={'chime':CHIME,'motion':'event.Front'}),
             door(events={'chime':CHIME,'motion':'event.x/../y'}),door(events={'chime':CHIME,'motion':None}),door(events=[CHIME,MOTION])]
        for c in bad:
            with self.assertRaisesRegex(ValueError,'^doorbell: [^\n]*$',msg=c) as caught:Doorbell(c).close()
            self.assertNotIn(DEVICE,str(caught.exception))
    def test_the_gateway_takes_it_only_for_its_own_tablets(self):
        d=Doorbell(config(allowed_devices=['other-tablet']));self.addCleanup(d.close)
        interface={'version':1,'title':'t','controls':[{'id':'a','type':'text','label':'A'}]}
        with self.assertRaisesRegex(ValueError,'unknown doorbell device'):server.Gateway({'test-tablet':'x'*43},interface,doorbell=d)
        g=server.Gateway({'other-tablet':'x'*43},interface,doorbell=Doorbell(config(allowed_devices=['other-tablet'])))
        self.assertEqual((g.doorbell.changed,g.doorbell.deliver),(g.caps['doorbell'].broadcast,g.caps['doorbell'].broadcast_event));g.doorbell.close()
    def test_the_capability_list(self):
        for ok in (DB,LS+['tv-key-v1','room-lights-v1','doorbell-v1'],LS+['light-group-v1','light-room-v1','tv-key-v1','light-attempts-v1','tv-app-v1','room-lights-v1','doorbell-v1']):
            self.assertTrue(server.valid_actions(ok),ok)
        for bad in (['doorbell-v1'],['doorbell-v1']+LS,LS+['doorbell-v1','room-lights-v1'],DB+['doorbell-v1'],LS+['doorbell-v1','tv-key-v1']):
            self.assertFalse(server.valid_actions(bad),bad)
        self.assertEqual(server.pv.CONSTANTS['capability_optional_order'][-12:-3],['doorbell-v1','tv-text-v1','tv-titles-v1','comms-v1','home-data-v1','groceries-v1','groceries-shops-v1','groceries-cart-v1','house-v1'])     # the TV keyboard came after it (tv-text-v1), then titles (tv-titles-v1), then messages (comms-v1)
    def test_the_command_line(self):
        import subprocess
        text=subprocess.run([sys.executable,'server.py','--help'],cwd=HERE,capture_output=True,text=True,check=True).stdout
        self.assertIn('--doorbell',text);self.assertIn("'--doorbell'",(HERE/'server.py').read_text())      # as the room installer looks for it
    def test_the_tablet_id_is_a_keyed_hash_never_the_nest_id(self):
        a=Doorbell(CONFIG);b=Doorbell(CONFIG);self.addCleanup(a.close);self.addCleanup(b.close)
        nest_id='CjY5Y3VKaTZwR3o4Y19YbTVfMF9aRTJwT0lFEgdXZU1hY2ZjGgdkb29yYmVsbA=='
        self.assertRegex(a.tablet_id(nest_id),'^[A-Za-z0-9_-]{1,64}$');self.assertEqual(len(a.tablet_id(nest_id)),24)
        self.assertEqual(a.tablet_id(nest_id),a.tablet_id(nest_id))
        self.assertNotEqual(a.tablet_id(nest_id),a.tablet_id(nest_id+'x'))
        self.assertNotEqual(a.tablet_id(nest_id),b.tablet_id(nest_id))         # the key is this process's own
        self.assertNotIn(a.tablet_id(nest_id),nest_id);self.assertNotIn(nest_id[:16],a.tablet_id(nest_id))

# ---- Home Assistant's WebSocket API -------------------------------------------------------------
class ConnectionTests(Case):
    async def test_authentication_and_the_one_subscription(self):
        await self.connected()
        self.assertEqual(self.ha.sessions,[SUBSCRIPTIONS])
        self.assertNotIn('state_changed',json.dumps(self.ha.sessions))           # never every entity of the house
        self.assertEqual(self.availability,[True]);self.assertEqual(self.bell.row()['available'],True)
        await asyncio.sleep(.2);self.assertEqual(self.ha.connections,1);self.assertEqual(self.ha.media_calls,[])   # nothing else is asked
    async def test_a_refused_token_is_never_available_and_backs_off(self):
        self.ha.token='another'
        self.start();await self.until(lambda:self.ha.connections>=5 and len(self.bell.waits)>=5,why='five attempts and their waits')
        self.assertFalse(self.bell.available);self.assertEqual(self.availability,[]);self.assertEqual(self.frames,[])
        self.assertEqual(list(self.bell.waits)[:5],[.02,.04,.08,.08,.08])
    async def test_reconnects_back_off_while_home_assistant_is_away_and_start_again_after(self):
        await self.connected();await self.ha.stop()
        await self.until(lambda:len(self.bell.waits)>=5,why='five waits')
        self.assertFalse(self.bell.available);self.assertEqual(self.availability,[True,False])
        # The first wait after a connection that worked is the shortest; each failure doubles it.
        self.assertEqual(list(self.bell.waits)[:5],[.02,.04,.08,.08,.08])
        await self.ha.start();await self.until(lambda:self.bell.available,why='back')
        self.assertEqual(self.availability,[True,False,True]);self.assertEqual(self.ha.connections,2)
        self.bell.waits.clear();self.ha.live.close()
        await self.until(lambda:self.bell.waits,why='a wait');self.assertEqual(self.bell.waits[0],.02)
        await self.until(lambda:self.bell.available and self.ha.connections==3,why='again')
    def test_the_real_back_off_is_one_to_thirty_seconds(self):
        d=Doorbell(CONFIG);self.addCleanup(d.close)
        self.assertEqual((d.first,d.longest),(1.0,30.0))
        waits=[d.first]
        while len(waits)<8:waits.append(min(waits[-1]*2,d.longest))
        self.assertEqual(waits,[1,2,4,8,16,30,30,30])
    async def test_a_close_or_anything_not_home_assistant_ends_the_connection(self):
        await self.connected()
        for bad in (frame(0x8,b'\x03\xe8'),frame(0x2,b'\x00'),frame(0x1,b'not json'),frame(0x1,b'[1]'),frame(0x0,b'{}'),
                    bytes([0x81,0x80|2])+b'\x00\x00\x00\x00{}',bytes([0xC1,2])+b'{}',frame(0x9,b'x'*126)):
            n=self.ha.connections;self.ha.live.write(bad)
            await self.until(lambda:self.ha.connections>n and self.bell.available,why=bad[:4])
    async def test_a_fragmented_message_is_put_together(self):
        await self.connected()
        raw=json.dumps({'id':1,'type':'event','event':{'event_type':'nest_event','data':nest()}}).encode()
        self.ha.live.write(bytes([0x01,10])+raw[:10]+bytes([0x00,10])+raw[10:20]+frame(0x0,raw[20:]))
        await self.until(lambda:self.frames,why='the event');self.assertEqual(self.ha.connections,1)
    async def test_home_assistants_ping_is_answered(self):
        await self.connected()
        self.ha.live.write(frame(0x9,b'heartbeat'));await self.until(lambda:self.ha.answers==[b'heartbeat'],why='the pong')
    async def test_silence_brings_one_ping_and_a_silent_connection_is_left(self):
        self.bell.quiet,self.bell.pong=.15,.15
        await self.connected();await asyncio.sleep(.5)
        self.assertGreaterEqual(len(self.ha.pings),2);self.assertEqual(self.ha.connections,1)       # answered: kept
        self.ha.pongs=False
        await self.until(lambda:self.ha.connections>=2 and self.bell.available,why='a new connection')
        self.assertEqual(self.availability[:3],[True,False,True])

# ---- events -------------------------------------------------------------------------------------
class EventTests(Case):
    async def test_only_this_doorbell_and_only_a_ring_or_a_person(self):
        await self.connected()
        await self.ha.fire(nest(device=OTHER,nest_id='a'))
        for kind in ('camera_motion','camera_sound','camera_clip_preview','doorbell_chime_x',None):await self.ha.fire(nest(kind=kind,nest_id='b'))
        await self.ha.fire({'device_id':DEVICE,'type':'doorbell_chime'})                                     # no id
        await self.ha.fire(nest(nest_id='c'));await self.ha.fire(nest(kind='camera_person',nest_id='d'))
        await self.until(lambda:len(self.frames)==2,why='two events');await asyncio.sleep(.1)
        self.assertEqual([(e['kind'],e['clip']) for e in self.events()],[('ring',False),('person',False)])
        for e in self.events():
            self.assertEqual(set(e),{'id','kind','at','clip'});self.assertRegex(e['id'],'^[A-Za-z0-9_-]{1,64}$');self.assertRegex(e['at'],r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual([f['type'] for f in self.frames],['doorbell_event']*2);self.assertEqual({f['v'] for f in self.frames},{1})
        self.assertEqual([e['id'] for e in self.events()],[self.bell.tablet_id('c'),self.bell.tablet_id('d')])
    async def test_the_time_is_the_nest_events_in_utc(self):
        await self.connected()
        at=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=-5))).replace(microsecond=0)
        await self.ha.fire({**nest(),'timestamp':at.isoformat()})
        await self.until(lambda:self.frames)
        self.assertEqual(self.events()[0]['at'],at.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))
    async def test_an_event_older_than_a_minute_or_undated_never_rings(self):
        await self.connected()
        await self.ha.fire(nest(nest_id='old',ago=61));await self.ha.fire({**nest(nest_id='undated'),'timestamp':None})
        await self.ha.fire({**nest(nest_id='naive'),'timestamp':'2026-12-09T20:00:00'});await self.ha.fire({**nest(nest_id='junk'),'timestamp':'yesterday'})
        await self.ha.fire(nest(nest_id='fresh',ago=55))
        await self.until(lambda:self.frames);await asyncio.sleep(.1)
        self.assertEqual([e['id'] for e in self.events()],[self.bell.tablet_id('fresh')])
    async def test_a_repeated_id_is_an_update_and_only_ever_brings_the_clip(self):
        await self.connected();path=thumbnail('tok1');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='n1'))                                     # first without its media
        await self.until(lambda:len(self.frames)==1)
        await self.ha.fire(nest(kind='camera_person',nest_id='n1',ago=70,image=path))   # later, with it: not a new event, even this old
        await self.until(lambda:len(self.frames)==2,why='the clip update')
        await self.ha.fire(nest(nest_id='n1',image=path));await self.ha.fire(nest(nest_id='n1'))
        await asyncio.sleep(.2)
        first,second=self.events()
        self.assertEqual((first['clip'],second['clip']),(False,True));self.assertEqual(first['id'],second['id'])
        self.assertEqual((first['kind'],first['at']),(second['kind'],second['at']))               # the update changes only the clip
        self.assertEqual(len(self.frames),2);self.assertEqual(self.ha.media_calls,[(path,'Bearer t')])   # fetched once, with the token
    async def test_a_first_firing_with_its_media_rings_then_brings_the_clip(self):
        await self.connected();path=thumbnail('tok2');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='n2',image=path))
        await self.until(lambda:len(self.frames)==2)
        self.assertEqual([e['clip'] for e in self.events()],[False,True])
        self.assertEqual(b''.join(base64.b64decode(f['data']) for f in self.bell.clip_frames(self.events()[0]['id'])),GIF)
    async def test_an_event_let_go_never_rings_again(self):
        await self.connected()
        for n in range(bell.KEEP+1):await self.ha.fire(nest(nest_id='e%d'%n))
        await self.until(lambda:len(self.frames)==bell.KEEP+1)
        self.assertNotIn('e0',self.bell.events);self.assertEqual(len(self.bell.events),bell.KEEP)
        await self.ha.fire(nest(nest_id='e0'));await asyncio.sleep(.2)
        self.assertEqual(len(self.frames),bell.KEEP+1)
    async def test_a_lost_tablet_does_not_stop_the_doorbell(self):
        async def broken(*args):raise ConnectionResetError()
        self.bell.deliver=broken;self.bell.changed=broken
        await self.connected();await self.ha.fire(nest(nest_id='x'))
        await self.until(lambda:'x' in self.bell.events);self.assertFalse(self.task.done())

# ---- the doorbell's event entities first, then the nest_event bound to them ---------------------
class EntityTests(Case):
    async def test_a_ring_from_the_chime_entity_at_once(self):
        await self.connected()
        change=entity(ago=1.5);await self.ha.change(change)
        await self.until(lambda:self.frames,why='the ring')
        e=self.events()[0];at=datetime.datetime.fromisoformat(change['new_state']['state'])
        self.assertEqual((e['kind'],e['clip'],e['at']),('ring',False,at.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')))
        self.assertRegex(e['id'],'^[A-Za-z0-9_-]{24}$');self.assertEqual(e['id'],self.bell.tablet_id(('entity',CHIME,change['new_state']['state'])))
        await self.ha.change(change);await asyncio.sleep(.1);self.assertEqual(len(self.frames),1)                 # the same change again: nothing
    async def test_a_restart_or_reload_restoring_the_state_never_rings(self):
        await self.connected()
        await self.ha.change(entity(old_state=False))                                                          # added: restored on a restart
        for old in ('unavailable','unknown'):await self.ha.change(entity(old=old))                              # back from a reload
        await self.ha.change(entity(new='unavailable'))
        later=entity();later['new_state']['state']=later['old_state']['state'];await self.ha.change(later)     # an attribute change only
        await asyncio.sleep(.2);self.assertEqual(self.frames,[]);self.assertEqual(self.ha.connections,1)      # taken quietly, not a broken connection
        await self.ha.change(entity());await self.until(lambda:self.frames,why='a real ring after them')
    async def test_an_old_or_undated_time_never_rings(self):
        await self.connected()
        for change in (entity(ago=61),entity(ago=-61),entity(new='yesterday'),entity(new='2026-12-09T20:00:00')):await self.ha.change(change)
        await asyncio.sleep(.2);self.assertEqual(self.frames,[])
        await self.ha.change(entity(ago=59));await self.until(lambda:self.frames,why='a ring within the minute')
    async def test_motion_is_nothing_and_a_person_is_a_person(self):
        await self.connected()
        for kind in ('camera_motion','camera_sound','doorbell_chime'):await self.ha.change(entity(MOTION,kind,ago=2))
        await self.ha.change(entity(CHIME,'camera_person',ago=2))                                              # the chime entity is for rings only
        await self.ha.change(entity('event.another_camera_motion',ago=2))                                       # not one the trigger was for
        await asyncio.sleep(.2);self.assertEqual(self.frames,[]);self.assertEqual(self.ha.connections,1)
        await self.ha.change(entity(MOTION,'camera_person'))
        await self.until(lambda:self.frames);self.assertEqual(self.events()[0]['kind'],'person')
    async def test_the_later_nest_event_is_bound_and_only_brings_the_clip(self):
        await self.connected();path=thumbnail('bound');self.ha.media[path]=(200,GIF,True)
        await self.ha.change(entity());await self.until(lambda:self.frames)
        ring=self.events()[0]
        await self.ha.fire(nest(nest_id='n-bound',ago=20,image=path))                                          # 20 s after the press, with the clip
        await self.until(lambda:len(self.frames)==2,why='the clip update');await asyncio.sleep(.1)
        self.assertEqual(self.events(),[ring,{**ring,'clip':True}])                                             # no second ring: the same id, now with its clip
        self.assertEqual(b''.join(base64.b64decode(f['data']) for f in self.bell.clip_frames(ring['id'])),GIF)
        await self.ha.fire(nest(nest_id='n-bound',image=path));await asyncio.sleep(.1)
        self.assertEqual(len(self.frames),2);self.assertEqual(len(self.ha.media_calls),1)
    async def test_binding_is_by_kind_in_order_and_within_two_minutes(self):
        now=[1000.0];self.bell.clock=lambda:now[0]
        await self.connected()
        await self.ha.change(entity(ago=3,new=utc(3)));await self.ha.change(entity(ago=1,old=utc(3),new=utc(1)))
        await self.until(lambda:len(self.frames)==2)
        first,second=self.events()
        await self.ha.fire(nest(kind='camera_person',nest_id='p1'))                                            # another kind: a person of its own
        await self.until(lambda:len(self.frames)==3);self.assertEqual(self.events()[2]['kind'],'person')
        await self.ha.fire(nest(nest_id='r1'))                                                                 # bound to the first ring, the oldest
        await self.ha.fire(nest(nest_id='r2'))                                                                 # and this to the second
        await asyncio.sleep(.2);self.assertEqual(len(self.frames),3)
        self.assertEqual([e['nest'] for e in self.bell.events.values() if e['kind']=='ring'],['r1','r2'])
        await self.ha.change(entity(ago=1,old=utc(1),new=utc(.5)));await self.until(lambda:len(self.frames)==4)
        now[0]+=bell.BIND_SECONDS+1
        await self.ha.fire(nest(nest_id='r3'))                                                                 # too late to be bound: a ring of its own
        await self.until(lambda:len(self.frames)==5);self.assertEqual(self.events()[4]['id'],self.bell.tablet_id('r3'))
    async def test_a_nest_event_the_entity_path_missed_still_rings(self):
        await self.connected();path=thumbnail('missed');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='missed',image=path))
        await self.until(lambda:len(self.frames)==2)
        self.assertEqual([(e['id'],e['kind'],e['clip']) for e in self.events()],[(self.bell.tablet_id('missed'),'ring',False),(self.bell.tablet_id('missed'),'ring',True)])
        await self.ha.fire(nest(nest_id='too-old',ago=61));await asyncio.sleep(.1);self.assertEqual(len(self.frames),2)
    async def test_a_message_larger_than_any_of_ours_ends_the_connection(self):
        await self.connected()
        big=entity();big['new_state']['attributes']['list']=['x'*1000]*400                                     # about 400 kB
        await self.ha.change(big)
        await self.until(lambda:self.ha.connections==2 and self.bell.available,why='a new connection');self.assertEqual(self.frames,[])
    async def test_an_entity_change_after_its_nest_event_is_bound_not_rung_again(self):
        await self.connected();path=thumbnail('first');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='nest-first',image=path))
        await self.until(lambda:len(self.frames)==2,why='the ring and its clip')
        await self.ha.change(entity());await asyncio.sleep(.2)                                                 # the same ring, late
        self.assertEqual(len(self.frames),2)
        event=self.bell.events['nest-first'];self.assertEqual(event['entity'][:2],('entity',CHIME))
        await self.ha.change(entity(old=event['entity'][2]));await self.until(lambda:len(self.frames)==3,why='the next ring')   # a new press rings
        self.assertNotEqual(self.events()[2]['id'],self.events()[0]['id'])
    async def test_reverse_binding_is_by_kind_and_within_two_minutes(self):
        now=[1000.0];self.bell.clock=lambda:now[0]
        await self.connected()
        await self.ha.fire(nest(kind='camera_person',nest_id='p-first'));await self.until(lambda:len(self.frames)==1)
        await self.ha.change(entity());await self.until(lambda:len(self.frames)==2,why='a ring: another kind')
        await self.ha.change(entity(MOTION,'camera_person'));await asyncio.sleep(.2)
        self.assertEqual(len(self.frames),2);self.assertIsNotNone(self.bell.events['p-first']['entity'])
        await self.ha.fire(nest(kind='camera_person',nest_id='p-second'));await self.until(lambda:len(self.frames)==3)
        now[0]+=bell.BIND_SECONDS+1
        await self.ha.change(entity(MOTION,'camera_person',old=utc(5),new=utc(.5)));await self.until(lambda:len(self.frames)==4,why='too late to bind: a person of its own')
    async def test_a_nest_event_and_its_entity_bind_only_to_each_other_once(self):
        await self.connected()
        await self.ha.change(entity(new=utc(2)));await self.until(lambda:len(self.frames)==1)
        await self.ha.fire(nest(nest_id='n1'));await asyncio.sleep(.1)                                         # bound to the entity ring
        await self.ha.fire(nest(nest_id='n2'));await self.until(lambda:len(self.frames)==2,why='a second ring by its nest_event')
        await self.ha.change(entity(old=utc(2),new=utc(1)));await asyncio.sleep(.2)                            # its late entity change: bound to n2
        self.assertEqual(len(self.frames),2)
        self.assertEqual([(e['source'],e['nest'] is not None,e['entity'] is not None) for e in self.bell.events.values()],[('entity',True,True),('nest',True,True)])

class RetryTests(Case):
    async def test_a_404_then_the_clip_on_the_second_request(self):
        await self.connected();path=thumbnail('retry');self.ha.media[path]=[(404,b'',True),(200,GIF,True)]
        await self.ha.change(entity());await self.until(lambda:self.frames)
        await self.ha.fire(nest(nest_id='retry',image=path))
        await self.until(lambda:len(self.frames)==2,why='the clip after the retry')
        self.assertIs(self.events()[1]['clip'],True);self.assertEqual([c for c,_ in self.ha.media_calls],[path,path])
    async def test_a_404_twice_stays_false_and_is_never_asked_a_third_time(self):
        await self.connected();path=thumbnail('gone');self.ha.media[path]=[(404,b'',True),(404,b'',True),(200,GIF,True)]
        await self.ha.change(entity());await self.until(lambda:self.frames)
        await self.ha.fire(nest(nest_id='gone',image=path))
        await self.until(lambda:len(self.ha.media_calls)==2 and not self.bell.fetches,why='two requests');await asyncio.sleep(.3)
        self.assertEqual(len(self.ha.media_calls),2);self.assertEqual([e['clip'] for e in self.events()],[False])
        await self.ha.fire(nest(nest_id='gone',image=path));await asyncio.sleep(.2);self.assertEqual(len(self.ha.media_calls),2)
    async def test_the_retry_waits(self):
        self.bell.retry=.4
        await self.connected();path=thumbnail('wait');self.ha.media[path]=[(404,b'',True),(200,GIF,True)]
        await self.ha.fire(nest(nest_id='wait',image=path))
        await self.until(lambda:len(self.ha.media_calls)==1);began=time.monotonic()
        await self.until(lambda:len(self.ha.media_calls)==2);self.assertGreaterEqual(time.monotonic()-began,.3)
        self.assertEqual(bell.RETRY_SECONDS,3.0)

# ---- the clip -----------------------------------------------------------------------------------
class ClipTests(Case):
    async def clip_of(self,body,length=True,status=200,path=None):
        """Fire one ring with this media; the frames that followed."""
        path=path or thumbnail('tok-%d'%len(self.ha.media));self.ha.media[path]=(status,body,length)
        await self.ha.fire(nest(nest_id=path,image=path))
        await self.until(lambda:self.frames and self.frames[-1]['event']['id']==self.bell.tablet_id(path))
        await self.until(lambda:not self.bell.fetches,why='the fetch');await asyncio.sleep(.05)
        return [e for e in self.events() if e['id']==self.bell.tablet_id(path)]
    async def test_at_most_two_mebibytes(self):
        await self.connected()
        most=b'GIF89a'+b'\0'*(bell.CLIP_MOST-6)
        self.assertEqual([e['clip'] for e in await self.clip_of(most)],[False,True])
        self.assertEqual([e['clip'] for e in await self.clip_of(most+b'\0')],[False])
        self.assertEqual([e['clip'] for e in await self.clip_of(most+b'\0',length=False)],[False])          # counted as it arrives too
    async def test_a_failed_or_wrong_clip_is_asked_for_twice_never_a_third_time_and_stays_false(self):
        await self.connected()
        for status,body in ((404,b''),(500,b'GIF89a'),(200,b'\x00\x00\x00\x18ftypmp42'),(200,b'\xff\xd8\xff\xe0JFIF'),(200,b'')):
            path=thumbnail('bad%d%d'%(status,len(body)))
            self.assertEqual([e['clip'] for e in await self.clip_of(body,status=status,path=path)],[False],(status,body))
            await self.ha.fire(nest(nest_id=path,image=path));await asyncio.sleep(.1)
            self.assertEqual(sum(p==path for p,_ in self.ha.media_calls),2)
            self.assertEqual(list(self.bell.clip_frames(self.bell.tablet_id(path))),[{'v':1,'type':'doorbell_clip','id':self.bell.tablet_id(path),'part':0,'parts':0,'data':''}])
    async def test_only_this_doorbells_thumbnail_path_is_ever_asked_for(self):
        await self.connected()
        for n,image in enumerate((thumbnail('t',OTHER),'/api/nest/event_media/%s/t'%DEVICE,'/api/nest/event_media/%s/../t/thumbnail'%DEVICE,'http://elsewhere/api/nest/event_media/%s/t/thumbnail'%DEVICE,
                      '/api/states/camera.front','/api/nest/event_media/%s/a b/thumbnail'%DEVICE,thumbnail('t')+'?x=1',None,1)):
            await self.ha.fire({**nest(nest_id='img%d'%n),'attachment':{'image':image}})
        await self.ha.fire({**nest(nest_id='video-only'),'attachment':{'video':'/api/nest/event_media/%s/t'%DEVICE}})
        await self.until(lambda:len(self.frames)==10);await asyncio.sleep(.2)
        self.assertEqual(self.ha.media_calls,[]);self.assertEqual({e['clip'] for e in self.events()},{False})
    async def test_the_parts(self):
        await self.connected();events=await self.clip_of(GIF);eid=events[0]['id']
        parts=list(self.bell.clip_frames(eid))
        self.assertEqual([(p['part'],p['parts']) for p in parts],[(0,3),(1,3),(2,3)])
        self.assertEqual([len(base64.b64decode(p['data'])) for p in parts],[49152,49152,len(GIF)-98304])
        self.assertEqual(b''.join(base64.b64decode(p['data']) for p in parts),GIF)
        self.assertEqual({tuple(sorted(p)) for p in parts},{('data','id','part','parts','type','v')});self.assertEqual({p['id'] for p in parts},{eid})
    async def test_every_part_of_the_largest_clip_fits_one_line_at_both_ends(self):
        await self.connected();most=b'GIF89a'+os.urandom(bell.CLIP_MOST-6)
        eid=(await self.clip_of(most))[0]['id']
        parts=list(self.bell.clip_frames(eid));self.assertEqual(len(parts),43)                      # the most a tablet takes
        for p in parts:
            line=json.dumps(p,separators=(',',':'),ensure_ascii=False).encode()+b'\n'
            # The gateway's bound for this one frame, and the line a doorbell tablet takes.
            self.assertLessEqual(len(line),server.DOORBELL_CLIP_LINE);self.assertLessEqual(len(line)-1,70000)
            self.assertLessEqual(len(base64.b64decode(p['data'])),48*1024)
        self.assertGreater(max(len(json.dumps(p,separators=(',',':')))+1 for p in parts),server.MAX_LINE)          # why the bound exists
        self.assertEqual(b''.join(base64.b64decode(p['data']) for p in parts),most)

class KeepTests(unittest.IsolatedAsyncioTestCase):
    """Eight events, fifteen minutes each, on a clock the test turns."""
    async def asyncSetUp(self):
        self.now=1000.0;self.bell=Doorbell(CONFIG,clock=lambda:self.now)
        self.frames=[]
        async def deliver(frame):self.frames.append(frame)
        self.bell.deliver=deliver
    async def asyncTearDown(self):self.bell.close()
    async def ring(self,nest_id,clip=GIF):
        with contextlib.redirect_stdout(io.StringIO()):await self.bell.take({'event_type':'nest_event','data':nest(nest_id=nest_id)})
        self.bell.events[nest_id]['clip']=clip
        return self.bell.tablet_id(nest_id)
    def parts(self,eid):return [(p['part'],p['parts'],p['data']=='') for p in self.bell.clip_frames(eid)]
    async def test_unknown_expired_and_evicted_ids(self):
        self.assertEqual(self.parts('never-told'),[(0,0,True)])
        first=await self.ring('first');self.assertEqual(self.parts(first),[(0,3,False),(1,3,False),(2,3,False)])
        self.now+=bell.KEEP_SECONDS-1;self.assertEqual(len(self.parts(first)),3)
        self.now+=2;self.assertEqual(self.parts(first),[(0,0,True)]);self.assertEqual(self.bell.events,{})
        ids=[await self.ring('r%d'%n) for n in range(bell.KEEP+1)]
        self.assertEqual(self.parts(ids[0]),[(0,0,True)]);self.assertEqual(len(self.parts(ids[1])),3)
    async def test_an_event_without_its_clip_yet(self):
        eid=await self.ring('pending',clip=None);self.assertEqual(self.parts(eid),[(0,0,True)])

# ---- over the real TLS transport ----------------------------------------------------------------
TABLET_LINE=70000                         # the longest line a tablet that advertises doorbell-v1 takes
async def tablet_read(reader):
    """One frame as a doorbell tablet reads it: a JSON object of v 1 on a line of at most TABLET_LINE."""
    line=await asyncio.wait_for(reader.readline(),5)
    if not line.endswith(b'\n') or len(line)-1>TABLET_LINE:raise ValueError('frame')
    frame=json.loads(line)
    assert isinstance(frame,dict) and frame.get('v')==1
    return frame
async def hang_up(writer):
    writer.close()
    try:await writer.wait_closed()
    except (ssl.SSLError,ConnectionError):pass

class LiveTests(unittest.IsolatedAsyncioTestCase):
    async def connection(self):
        context=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',self.port,ssl=context,server_hostname='localhost',limit=2*TABLET_LINE)
        await self.gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        self.assertEqual((await tablet_read(reader))['type'],'snapshot')
        return reader,writer
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.ha=FakeHomeAssistant();await self.ha.start()
        self.out=contextlib.redirect_stdout(io.StringIO());self.out.__enter__()
        self.bell=Doorbell(config(base_url=self.ha.base));self.bell.first,self.bell.longest=.02,.08;self.bell.retry=.05
        self.gateway.doorbell=self.bell;self.bell.changed=self.gateway.broadcast_doorbell;self.bell.deliver=self.gateway.broadcast_doorbell_event
        self.run_=asyncio.create_task(self.bell.run())
        for _ in range(500):
            if self.bell.available:break
            await asyncio.sleep(.01)
    async def asyncTearDown(self):
        self.run_.cancel();await asyncio.gather(self.run_,*list(self.bell.fetches),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.bell.close();await self.ha.stop();self.out.__exit__(None,None,None)
    async def capable(self,r,w,actions=DB):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
    async def until(self,r,kind):
        async def find():
            while True:
                frame=await tablet_read(r)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),5)
    async def closed(self,r):
        async def eof():
            while True:
                if not await r.readline():return
        await asyncio.wait_for(eof(),5)
    async def pong(self,r,w):
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual(await tablet_read(r),{'v':1,'type':'pong'})
    def ask(self,eid,**changes):return {'v':1,'type':'doorbell_clip_get','id':eid,**changes}
    async def test_the_doorbell_after_capabilities_then_a_ring_its_clip_and_the_parts(self):
        r,w=await self.connection();await self.capable(r,w)
        self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell','doorbell':{'id':'front_door','label':'Front door','available':True}})
        path=thumbnail('live');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='live-1',image=path))
        ring=await tablet_read(r);update=await tablet_read(r)
        self.assertEqual(ring['type'],'doorbell_event');self.assertEqual((ring['event']['kind'],ring['event']['clip']),('ring',False))
        self.assertEqual(update['event'],{**ring['event'],'clip':True})
        self.assertNotIn('live-1',json.dumps([ring,update]));self.assertNotIn(DEVICE,json.dumps([ring,update]))
        await self.gateway.write(w,self.ask(ring['event']['id']))
        parts=[await tablet_read(r) for _ in range(3)]
        self.assertEqual([(p['type'],p['id'],p['part'],p['parts']) for p in parts],[('doorbell_clip',ring['event']['id'],n,3) for n in range(3)])
        self.assertEqual(b''.join(base64.b64decode(p['data']) for p in parts),GIF)
        await self.pong(r,w)
        # Asked again once it has all been sent, it is sent again.
        await self.gateway.write(w,self.ask(ring['event']['id']));self.assertEqual([(await tablet_read(r))['part'] for _ in range(3)],[0,1,2])
        await self.gateway.write(w,self.ask('never-told'))
        self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_clip','id':'never-told','part':0,'parts':0,'data':''})
        await self.pong(r,w);await hang_up(w)
    async def test_availability_reaches_the_tablet_as_it_changes(self):
        r,w=await self.connection();await self.capable(r,w);self.assertIs((await self.until(r,'doorbell'))['doorbell']['available'],True)
        self.ha.live.close()
        self.assertIs((await self.until(r,'doorbell'))['doorbell']['available'],False)
        self.assertIs((await self.until(r,'doorbell'))['doorbell']['available'],True)
        await hang_up(w)
    async def test_a_ring_goes_only_to_sessions_connected_now(self):
        await self.ha.fire(nest(nest_id='before'));await asyncio.sleep(.2)
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'doorbell')
        await self.pong(r,w)                                                     # the earlier ring was not kept back for it
        await self.ha.fire(nest(nest_id='after'));self.assertEqual((await tablet_read(r))['event']['id'],self.bell.tablet_id('after'))
        await hang_up(w)
    async def test_a_tablet_that_did_not_negotiate_it_gets_nothing_and_may_not_ask(self):
        r,w=await self.connection();await self.capable(r,w,LS)
        await self.ha.fire(nest(nest_id='n'));await asyncio.sleep(.2);await self.pong(r,w)
        await self.gateway.write(w,self.ask(self.bell.tablet_id('n')));await self.closed(r);await hang_up(w)
    async def test_a_tablet_the_doorbell_does_not_allow_gets_nothing_and_may_not_ask(self):
        self.bell.devices=frozenset(['another-tablet'])
        r,w=await self.connection();await self.capable(r,w)
        await self.ha.fire(nest(nest_id='n'));await asyncio.sleep(.2);await self.pong(r,w)
        self.ha.live.close();await asyncio.sleep(.2);await self.pong(r,w)          # nor its availability
        await self.gateway.write(w,self.ask(self.bell.tablet_id('n')));await self.closed(r);await hang_up(w)
    async def test_a_gateway_without_the_option_refuses_the_contract_and_sends_nothing(self):
        self.gateway.doorbell=None
        r,w=await self.connection();await self.capable(r,w);await self.closed(r);await hang_up(w)
        self.assertNotIn('test-tablet',self.gateway.capabilities)
        r,w=await self.connection();await self.capable(r,w,LS);await self.pong(r,w)
        await self.gateway.write(w,self.ask('abc'));await self.closed(r);await hang_up(w)
    async def test_anything_else_ends_the_session(self):
        for bad in (self.ask('abc',extra=1),{'v':1,'type':'doorbell_clip_get'},self.ask(None),self.ask(1),self.ask(['abc']),self.ask(''),self.ask('a'*65),self.ask('a/b'),self.ask('a b'),
                    {'v':1,'type':'doorbell_ring','id':'abc'},{'v':1,'type':'doorbell_clip_get','id':'abc','part':0}):
            r,w=await self.connection();await self.capable(r,w);await self.until(r,'doorbell')
            await self.gateway.write(w,bad);await self.closed(r);await hang_up(w)
    async def test_a_second_request_for_a_clip_being_sent_ends_the_session(self):
        path=thumbnail('slow');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='slow',image=path))
        for _ in range(300):
            if self.bell.events.get('slow',{}).get('clip'):break
            await asyncio.sleep(.01)
        eid=self.bell.tablet_id('slow');original=self.gateway.write
        async def slowly(writer,obj,*most):
            if obj.get('type')=='doorbell_clip':await asyncio.sleep(.2)
            await original(writer,obj,*most)
        self.gateway.write=slowly
        # Two different ids are both answered, one after the other, in the order asked.
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'doorbell')
        await original(w,self.ask('unknown'));await original(w,self.ask(eid))
        got=[await tablet_read(r) for _ in range(4)]
        self.assertEqual([(g['id'],g['part'],g['parts']) for g in got],[('unknown',0,0),(eid,0,3),(eid,1,3),(eid,2,3)])
        # The same id again while it is still being sent: the session ends.
        await original(w,self.ask(eid));await asyncio.sleep(.05);await original(w,self.ask(eid))
        await self.closed(r);await hang_up(w)

class RealStartTests(unittest.IsolatedAsyncioTestCase):
    """server.py as its own process with --doorbell, against the fake Home Assistant on loopback."""
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.server.close();await self.server.wait_closed()
        self.ha=FakeHomeAssistant();await self.ha.start();self.process=None
    async def asyncTearDown(self):
        if self.process is not None and self.process.returncode is None:
            self.process.terminate()
            try:await asyncio.wait_for(self.process.wait(),5)
            except asyncio.TimeoutError:self.process.kill();await self.process.wait()
        await self.ha.stop();self.tmp.cleanup()
    async def test_the_kitchens_doorbell(self):
        files={'devices.json':{'test-tablet':self.token},'room.json':{'version':1,'title':'Kitchen','controls':[{'id':'status','type':'text','label':'Ready'}]},
               'doorbell.json':config(base_url=self.ha.base)}
        for name,content in files.items():
            path=self.root/name;path.write_text(json.dumps(content));path.chmod(0o600)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
        self.process=await asyncio.create_subprocess_exec(sys.executable,'-u','server.py','--credentials',str(self.root/'devices.json'),'--interface',str(self.root/'room.json'),
            '--cert',str(self.cert),'--key',str(self.key),'--bind','127.0.0.1','--port',str(port),'--doorbell',str(self.root/'doorbell.json'),
            cwd=HERE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        log=[]
        async def listening():
            while True:
                line=await self.process.stdout.readline()
                if not line:return False
                if b'gateway_listening' in line:return True
        self.assertTrue(await asyncio.wait_for(listening(),20))
        async def drain():
            while line:=await self.process.stdout.readline():log.append(line)
        drainer=asyncio.create_task(drain())
        await asyncio.wait_for(self.ha.subscribed.wait(),10)
        context=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',port,ssl=context,server_hostname='localhost',limit=65536*2)
        gateway=server.Gateway({'test-tablet':self.token},files['room.json'])            # only for its frame reader and writer
        await gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        self.assertEqual((await tablet_read(reader))['type'],'snapshot')
        await gateway.write(writer,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':DB})
        self.assertEqual(await tablet_read(reader),{'v':1,'type':'doorbell','doorbell':{'id':'front_door','label':'Front door','available':True}})
        path=thumbnail('real');self.ha.media[path]=(200,GIF,True)
        await self.ha.fire(nest(nest_id='real-1',image=path))
        ring=await tablet_read(reader);update=await tablet_read(reader)
        self.assertEqual(([ring['event']['kind'],ring['event']['clip']],update['event']['clip']),(['ring',False],True))
        await gateway.write(writer,{'v':1,'type':'doorbell_clip_get','id':ring['event']['id']})
        parts=[await tablet_read(reader) for _ in range(3)]
        self.assertEqual(b''.join(base64.b64decode(p['data']) for p in parts),GIF)
        self.assertEqual(self.ha.sessions[0],SUBSCRIPTIONS)
        await hang_up(writer);drainer.cancel()
        # Nothing private in what the gateway wrote: no token, Nest id, device id or path.
        text=b''.join(log).decode()
        for word in ('real-1',DEVICE,'/api/nest','"t"'):self.assertNotIn(word,text)
        self.assertIn('doorbell_trace',text)

if __name__=='__main__':unittest.main()
