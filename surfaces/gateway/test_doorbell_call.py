"""The doorbell call (doorbell-call-v1) without a network beyond loopback and without aiortc: the
gateway's side against fake worker processes (a fake media source), the worker's side against a
fake Home Assistant and a fake peer connection, and server.py as its own process. Nothing here
says anything about a real doorbell, Google, Home Assistant or tablet."""
import asyncio,base64,contextlib,hashlib,io,json,os,re,signal,socket,ssl,struct,sys,tempfile,time,unittest,uuid
from pathlib import Path
import doorbell as bell
import doorbell_call as dc
import server,test_transport

HERE=Path(__file__).resolve().parent
LS=['light-state-v1'];DB=LS+['doorbell-v1'];CALL=DB+['doorbell-call-v1']
JPEG=b'\xff\xd8\xff\xe0'+bytes(range(200))+b'\xff\xd9'
PCM=bytes(3200)
def new():return str(uuid.uuid4())
def traces(text):
    """(stage, reason) of every call trace the gateway printed."""
    return [(r['stage'],r.get('reason')) for r in (json.loads(l) for l in text.splitlines() if l.startswith('{"event":"doorbell_call_trace"'))]
def quiet():return contextlib.redirect_stdout(io.StringIO())

# ---- the pure parts -----------------------------------------------------------------------------
def parse_feedback(b):
    """A transport-wide congestion control feedback, read back as the draft says."""
    assert b[0]>>6==2 and b[0]&31==15 and b[1]==205
    words=struct.unpack('>H',b[2:4])[0];assert (words+1)*4==len(b)
    end=len(b)-(b[-1] if b[0]&0x20 else 0)
    sender,media,base,count=struct.unpack('>IIHH',b[4:16]);rf=struct.unpack('>I',b[16:20])[0]
    pos=20;symbols=[]
    while len(symbols)<count:
        c=struct.unpack('>H',b[pos:pos+2])[0];pos+=2
        assert c>>14==3,'two-bit status vector chunks'
        symbols+=[(c>>(12-2*i))&3 for i in range(7)]
    t=(rf>>8)*64.0;out={}
    for i,s in enumerate(symbols[:count]):
        if s==1:t+=b[pos]/4;pos+=1;out[i]=t
        elif s==2:t+=struct.unpack('>h',b[pos:pos+2])[0]/4;pos+=2;out[i]=t
        else:assert s==0
    assert end-4<pos<=end,'padding is at most three bytes'
    return {'sender':sender,'media':media,'base':base,'count':count,'arrivals':out,'feedback':rf&255}

class PureTests(unittest.TestCase):
    def test_the_camera_is_optional_and_strict(self):
        config={'base_url':'x','camera':'camera.front_door'}
        self.assertEqual(dc.take_camera(config),'camera.front_door');self.assertNotIn('camera',config)
        self.assertIsNone(dc.take_camera({'base_url':'x'}))
        for bad in ('front_door','camera.','camera.Front','camera.a b',' camera.x','camera.x\n',None,5,['camera.x'],'event.front_door_chime','camera.'+'a'*129):
            with self.assertRaises(ValueError) as caught:dc.take_camera({'camera':bad})
            self.assertNotIn(str(bad),str(caught.exception).replace('camera.<entity>',''))
    def test_feedback_reads_back_as_the_draft_says(self):
        f=dc.Feedback()
        for seq,t in [(65530,1000),(65531,1001.25),(65533,1003.5),(0,1010),(2,1400),(1,990)]:f.note(seq,t)
        got=parse_feedback(f.packet(7,9))
        self.assertEqual((got['sender'],got['media'],got['base'],got['count'],got['feedback']),(7,9,65530,9,0))
        self.assertEqual(got['arrivals'],{0:1000.0,1:1001.25,3:1003.5,6:1010.0,7:990.0,8:1400.0})   # 2, 4, 5 not received
        self.assertIsNone(f.packet(7,9))                                    # nothing new
        f.note(65532,1500)                                                  # already reported missing: not again
        self.assertIsNone(f.packet(7,9))
        f.note(3,2000);got=parse_feedback(f.packet(7,9))
        self.assertEqual((got['base'],got['count'],got['arrivals'],got['feedback']),(3,1,{0:2000.0},1))
        for n in range(1,40):                                               # every length pads to 32 bits
            f=dc.Feedback()
            for k in range(n):f.note(k*2,100+k*3)
            got=parse_feedback(f.packet(1,2));self.assertEqual(len(got['arrivals']),n)
        with self.assertRaises(ValueError):dc.transport_feedback(1,2,0,3,{},0)
    def test_a_long_gap_reports_only_the_newest(self):
        f=dc.Feedback();f.note(0,1);f.packet(1,2);f.note(9000,5)
        got=parse_feedback(f.packet(1,2))
        self.assertEqual((got['base'],got['count']),(9000-3999,4000))
    def test_the_answers_video_and_its_ssrc(self):
        sdp='v=0\r\nm=audio 9 x 111\r\na=rtpmap:111 opus/48000/2\r\na=ssrc:5 cname:x\r\nm=video 9 x 99 100\r\na=rtpmap:99 H264/90000\r\na=rtpmap:100 rtx/90000\r\na=ssrc-group:FID 123 456\r\na=ssrc:456 cname:a\r\na=ssrc:123 cname:a\r\n'
        self.assertEqual(dc.video_of(sdp),('99:H264 100:rtx ssrc:2 fid:1',123))
        self.assertEqual(dc.video_of('m=video 9 x 99\r\na=ssrc:77 cname:a\r\n'),('ssrc:1 fid:0',77))
        self.assertEqual(dc.video_of('m=audio 9 x 1\r\na=ssrc:77 cname:a\r\n'),('ssrc:0 fid:0',None))
    def test_candidates_get_their_component(self):
        self.assertEqual(dc.mend('a=candidate:1 udp 2122 192.0.2.1 5000 typ host\r\na=candidate:2 1 udp 5 192.0.2.1 5001 typ host'),
                         'a=candidate:1 1 udp 2122 192.0.2.1 5000 typ host\r\na=candidate:2 1 udp 5 192.0.2.1 5001 typ host\r\n')
    def test_records(self):
        async def go():
            reader=asyncio.StreamReader();reader.feed_data(dc.record(dc.VIDEO,JPEG)+dc.record(dc.STATE,b'{}'));reader.feed_eof()
            self.assertEqual(await dc.read_record(reader),(dc.VIDEO,JPEG));self.assertEqual(await dc.read_record(reader),(dc.STATE,b'{}'))
            for bad in (b'X'+struct.pack('>I',1)+b'a',dc.VIDEO+struct.pack('>I',dc.RECORD_MOST+1)):
                r=asyncio.StreamReader();r.feed_data(bad);r.feed_eof()
                with self.assertRaises(ValueError):await dc.read_record(r)
        asyncio.run(go())

# ---- a fake media source: the worker as the gateway sees it ------------------------------------
FAKE=r'''
import json,os,signal,struct,sys,time
scenario,notes=sys.argv[1],sys.argv[2]
settings=json.loads(sys.stdin.buffer.readline())
open(notes,'w').write(json.dumps({'settings':settings,'argv':sys.argv[1:],'env':sorted(os.environ)}))
out=sys.stdout.buffer
def emit(kind,payload):out.write(kind+struct.pack('>I',len(payload))+payload);out.flush()
def say(**s):emit(b'S',json.dumps(s).encode())
JPEG=b'\xff\xd8\xff\xe0'+bytes(range(200))+b'\xff\xd9'
if scenario=='stubborn':signal.signal(signal.SIGTERM,signal.SIG_IGN)
if scenario=='crash':sys.exit(3)
if scenario=='refused':say(state='failed',reason='refused');sys.exit(0)
if scenario=='odd':say(state='failed',reason='because');sys.exit(0)
if scenario=='silent':time.sleep(60)
if scenario=='retry':say(state='retry',reason='timeout')
emit(b'A',bytes(3200))                       # before live: never sent on
emit(b'M',json.dumps({'decoded':0,'cpu_s':0.1}).encode())
say(state='live',attempt=1)
if scenario=='stall':emit(b'V',JPEG);time.sleep(60)
if scenario=='bad':emit(b'Q',b'x');time.sleep(60)
if scenario=='big':emit(b'V',b'\xff\xd8'+bytes(47*1024))
if scenario=='notjpeg':emit(b'V',b'GIF89a')
if scenario=='end':emit(b'V',JPEG);say(state='ended',reason='stream');sys.exit(0)
while True:
    emit(b'V',JPEG);emit(b'A',bytes(3200));time.sleep(.05)
'''

class StubDoorbell:
    """What the gateway uses of doorbell.Doorbell, so these tests do not depend on its file."""
    def __init__(self,devices):self.devices=frozenset(devices);self.changed=self.deliver=None;self.available=True
    def row(self):return {'id':'front_door','label':'Front door','available':self.available}
    def clip_frames(self,cid):yield {'v':1,'type':'doorbell_clip','id':cid,'part':0,'parts':0,'data':''}

async def tablet_read(reader,timeout=5):
    line=await asyncio.wait_for(reader.readline(),timeout)
    if not line.endswith(b'\n') or len(line)>65536:raise ValueError('frame')
    return json.loads(line)

class GatewayTests(unittest.IsolatedAsyncioTestCase):
    """The gateway over real TLS, its calls run by the fake media source."""
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.other=__import__('secrets').token_urlsafe(32)
        self.gateway.devices['other-tablet']=self.other;self.gateway.states['other-tablet']=self.gateway.states['test-tablet'];self.gateway.events['other-tablet']={}
        self.fake=self.root/'fake.py';self.fake.write_text(FAKE);self.notes=self.root/'notes.json'
        self.bell=StubDoorbell(['test-tablet','other-tablet'])
        self.calls=dc.DoorbellCalls('http://127.0.0.1:1','secret-token','camera.front_door',['test-tablet','other-tablet'])
        self.calls.stop_wait=.5
        self.gateway.doorbell=self.bell;self.gateway.calls=self.calls
        self.calls.door_event('a-ring')            # a ring just now: calls may start
        self.scenario('live')
        self.out=quiet();self.log=self.out.__enter__()
    def scenario(self,name):self.calls.command=[sys.executable,str(self.fake),name,str(self.notes)]
    async def asyncTearDown(self):
        await self.calls.close()
        for _ in range(100):
            if not self.calls.workers:break
            await asyncio.sleep(.05)
        await test_transport.TransportTests.asyncTearDown(self);self.out.__exit__(None,None,None)
    async def session(self,actions=CALL,device='test-tablet',token=None):
        context=ssl.create_default_context(cafile=str(self.ca))
        r,w=await asyncio.open_connection('127.0.0.1',self.port,ssl=context,server_hostname='localhost',limit=2*65536)
        await self.gateway.write(w,{'v':1,'type':'hello','device_id':device,'token':token or (self.token if device=='test-tablet' else self.other)})
        self.assertEqual((await tablet_read(r))['type'],'snapshot')
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        return r,w
    async def ready(self,r):
        self.assertEqual((await tablet_read(r))['type'],'doorbell')
        return await tablet_read(r)
    async def until(self,r,kind,state=None,timeout=5):
        async def find():
            while True:
                f=await tablet_read(r,timeout)
                if f['type']==kind and (state is None or f.get('state')==state):return f
        return await asyncio.wait_for(find(),timeout)
    async def closed(self,r):
        async def eof():
            while await r.readline():pass
        await asyncio.wait_for(eof(),5)
    async def pong(self,r,w):
        await self.gateway.write(w,{'v':1,'type':'ping'})
        while (f:=await tablet_read(r))!={'v':1,'type':'pong'}:self.assertNotIn(f['type'],('doorbell_call',),f)
    async def hang_up(self,w):
        w.close()
        try:await w.wait_closed()
        except (ssl.SSLError,ConnectionError):pass
    async def gone(self):
        for _ in range(200):
            if self.calls.current is None and not self.calls.workers:return
            await asyncio.sleep(.02)
        self.fail('the call did not end')
    def start(self,call):return {'v':1,'type':'doorbell_call_start','call':call}
    def end(self,call):return {'v':1,'type':'doorbell_call_end','call':call}

    async def test_answer_listen_watch_and_hang_up(self):
        r,w=await self.session()
        self.assertEqual(await self.ready(r),{'v':1,'type':'doorbell_call_ready','answerable':True})
        call=new();await self.gateway.write(w,self.start(call))
        self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_call','call':call,'state':'connecting','reason':''})
        self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_call','call':call,'state':'live','reason':''})
        video=await self.until(r,'doorbell_call_video');audio=await self.until(r,'doorbell_call_audio')
        self.assertEqual(set(video),{'v','type','call','seq','jpeg'});self.assertEqual(base64.b64decode(video['jpeg']),JPEG);self.assertEqual(video['call'],call)
        self.assertEqual(set(audio),{'v','type','call','seq','pcm'});self.assertEqual(base64.b64decode(audio['pcm']),PCM)
        self.assertEqual(audio['seq'],1)                                    # the sound before live was not sent on
        await self.gateway.write(w,self.end(new()))                         # not this call: nothing changes
        await self.until(r,'doorbell_call_video')
        await self.gateway.write(w,self.end(call))
        self.assertEqual((await self.until(r,'doorbell_call'))['state'],'ended')
        await self.gone()
        # The worker had the settings on stdin, never in its arguments or environment.
        notes=json.loads(self.notes.read_text())
        self.assertEqual(notes['settings']['token'],'secret-token');self.assertEqual(notes['settings']['camera'],'camera.front_door')
        self.assertNotIn('secret-token',json.dumps(notes['argv']+notes['env']))
        self.assertEqual((notes['settings']['fps'],notes['settings']['width']),(8,400))
        await self.pong(r,w)                                                # nothing more for that call
        log=self.log.getvalue()
        self.assertIn(('call_ended','hangup'),traces(log));self.assertIn(('call_metrics',None),traces(log))
        for word in ('secret-token','camera.front_door','127.0.0.1'):self.assertNotIn(word,log)
        await self.hang_up(w)
    async def test_one_call_at_a_time_across_the_gateway(self):
        r,w=await self.session();await self.ready(r)
        r2,w2=await self.session(device='other-tablet');await self.ready(r2)
        first=new();await self.gateway.write(w,self.start(first));await self.until(r,'doorbell_call','live')
        second=new();await self.gateway.write(w2,self.start(second))
        self.assertEqual(await self.until(r2,'doorbell_call'),{'v':1,'type':'doorbell_call','call':second,'state':'failed','reason':'busy'})
        again=new();await self.gateway.write(w,self.start(again))          # its own second call: busy too
        self.assertEqual((await self.until(r,'doorbell_call','failed'))['call'],again)
        await self.gateway.write(w2,self.end(first))                        # another tablet cannot end it
        await asyncio.sleep(.2);self.assertIsNotNone(self.calls.current)
        await self.gateway.write(w,self.end(first));await self.until(r,'doorbell_call','ended');await self.gone()
        third=new();await self.gateway.write(w2,self.start(third))
        await self.until(r2,'doorbell_call','live')
        await self.hang_up(w2);await self.gone()                            # a session that ends takes its call
        await self.hang_up(w)
    async def test_a_session_that_ends_takes_its_call_and_nothing_more_is_sent(self):
        r,w=await self.session();await self.ready(r)
        await self.gateway.write(w,self.start(new()));await self.until(r,'doorbell_call','live')
        await self.hang_up(w);await self.gone()
        self.assertIn(('call_ended','session'),traces(self.log.getvalue()))
    async def test_failures_the_worker_reports(self):
        for scenario,reason in (('refused','refused'),('crash','error'),('odd','error')):
            self.scenario(scenario)
            r,w=await self.session();await self.ready(r)
            call=new();await self.gateway.write(w,self.start(call))
            self.assertEqual((await tablet_read(r))['state'],'connecting')
            self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_call','call':call,'state':'failed','reason':reason},scenario)
            await self.gone();await self.hang_up(w)
    async def test_a_second_attempt_is_only_noted(self):
        self.scenario('retry')
        r,w=await self.session();await self.ready(r)
        await self.gateway.write(w,self.start(new()));await self.until(r,'doorbell_call','live')
        self.assertIn(('call_retry','timeout'),traces(self.log.getvalue()))
        await self.hang_up(w);await self.gone()
    async def test_time_limits(self):
        for scenario,limit,state,reason in (('silent','setup','failed','timeout'),('live','limit','ended','limit'),('stall','stall','ended','stream'),('end',None,'ended','stream'),('bad',None,'ended','stream')):
            self.scenario(scenario);self.calls.setup,self.calls.limit,self.calls.stall=60,300,10
            if limit:setattr(self.calls,limit,.6)
            r,w=await self.session();await self.ready(r)
            call=new();began=time.monotonic();await self.gateway.write(w,self.start(call))
            got=await self.until(r,'doorbell_call',state,timeout=8)
            self.assertEqual((got['call'],got['reason']),(call,reason),scenario)
            if limit:self.assertLess(time.monotonic()-began,4,scenario)
            await self.gone();await self.hang_up(w)
    async def test_a_worker_that_will_not_stop_is_killed(self):
        self.scenario('stubborn')
        r,w=await self.session();await self.ready(r)
        call=new();await self.gateway.write(w,self.start(call));await self.until(r,'doorbell_call','live')
        began=time.monotonic();await self.gateway.write(w,self.end(call))
        await self.until(r,'doorbell_call','ended');self.assertGreaterEqual(time.monotonic()-began,.4)
        await self.gone();await self.hang_up(w)
    async def test_pictures_that_are_not_jpeg_or_too_large_are_not_sent(self):
        for scenario in ('big','notjpeg'):
            self.scenario(scenario)
            r,w=await self.session();await self.ready(r)
            await self.gateway.write(w,self.start(new()));await self.until(r,'doorbell_call','live')
            video=await self.until(r,'doorbell_call_video')
            self.assertEqual((video['seq'],base64.b64decode(video['jpeg'])),(1,JPEG),scenario)
            await self.hang_up(w);await self.gone()
    async def test_a_slow_tablet_loses_pictures_not_time(self):
        r,w=await self.session();await self.ready(r)
        await self.gateway.write(w,self.start(new()));await self.until(r,'doorbell_call','live')
        call=self.calls.current
        class Full:                                    # the session already holds plenty unsent
            def get_write_buffer_size(self):return dc.VIDEO_BACKLOG+1
        real=call.writer.transport
        call.writer=type('W',(),{'transport':Full(),'is_closing':lambda self:False,'write':lambda self,line:None})()
        skipped=call.skipped
        await asyncio.sleep(.4);self.assertGreater(call.skipped,skipped)
        await self.hang_up(w);call.stop('session');await self.gone()
    async def test_without_a_camera_it_says_so(self):
        self.calls.camera=None
        r,w=await self.session()
        self.assertEqual(await self.ready(r),{'v':1,'type':'doorbell_call_ready','answerable':False})
        call=new();await self.gateway.write(w,self.start(call))
        self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_call','call':call,'state':'failed','reason':'unavailable'})
        self.assertFalse(self.notes.exists())                              # no worker was started
        await self.hang_up(w)
    async def test_only_within_the_window_after_a_ring_or_a_person(self):
        # A tablet credential alone never opens the door. Refused (`refused`) without a
        # ring or a person at the door told to the tablets within the window; no worker starts.
        async def refused():
            r,w=await self.session();await self.ready(r)
            call=new();await self.gateway.write(w,self.start(call))
            self.assertEqual(await tablet_read(r),{'v':1,'type':'doorbell_call','call':call,'state':'failed','reason':'refused'})
            await self.pong(r,w);await self.hang_up(w)
            self.assertFalse(self.notes.exists())
        self.calls.door_at=None;await refused()                                      # never a ring
        self.calls.door_at=time.monotonic()-self.calls.window-1;await refused()       # the window has passed
        self.calls.door_event('a-ring');self.assertLess(self.calls.door_at,time.monotonic()-self.calls.window)   # the same event told again (its clip): no new window
        await refused()
        # A person seen at the door, as the gateway tells the tablets, opens it; a doorbell frame of another kind does not.
        await self.gateway.broadcast_doorbell_event({'v':1,'type':'doorbell_event','event':{'id':'other','kind':'other','at':'2026-12-10T10:00:00Z','clip':False}})
        await refused()
        await self.gateway.broadcast_doorbell_event({'v':1,'type':'doorbell_event','event':{'id':'someone','kind':'person','at':'2026-12-10T10:00:00Z','clip':False}})
        self.assertTrue(self.calls.door_open())
        self.calls.window=0;self.assertFalse(self.calls.door_open())                 # 0: never
    def test_the_window_option(self):
        self.assertEqual(dc.DoorbellCalls('http://h',  't',None,['a']).window,180)
        for bad in (-1,3601,True,1.5,'60',None):
            with self.assertRaises(ValueError,msg=repr(bad)):dc.call_window(bad)
        for good in (0,1,180,3600):self.assertEqual(dc.call_window(good),good)
        import subprocess
        def run(*options):return subprocess.run([sys.executable,'server.py','--credentials','c','--interface','i','--cert','c','--key','k',*options],cwd=HERE,capture_output=True,text=True,timeout=20)
        self.assertIn('--doorbell-call-window',run('--help').stdout)
        done=run('--doorbell-call-window','60');self.assertNotEqual(done.returncode,0);self.assertIn('--doorbell-call-window needs --doorbell',done.stderr)
        done=run('--doorbell-call-window','4000','--doorbell','d.json');self.assertNotEqual(done.returncode,0);self.assertIn('0 to 3600 seconds',done.stderr)
    async def test_negotiation(self):
        self.assertTrue(server.valid_actions(CALL));self.assertTrue(server.valid_actions(LS+['room-lights-v1','doorbell-v1','doorbell-call-v1']))
        for bad in (LS+['doorbell-call-v1'],LS+['doorbell-call-v1','doorbell-v1'],['doorbell-call-v1'],CALL+['doorbell-call-v1'],LS+['room-lights-v1','doorbell-call-v1']):self.assertFalse(server.valid_actions(bad),bad)
        self.assertEqual((server.pv.CONSTANTS['capability_optional_order'][-12:-3],server.pv.CONSTANTS['capability_last']),(['doorbell-v1','tv-text-v1','tv-titles-v1','comms-v1','home-data-v1','groceries-v1','groceries-shops-v1','groceries-cart-v1','house-v1'],'doorbell-call-v1'))
        # Without it: no ready frame, and a start ends the session.
        r,w=await self.session(DB);self.assertEqual((await tablet_read(r))['type'],'doorbell');await self.pong(r,w)
        await self.gateway.write(w,self.start(new()));await self.closed(r);await self.hang_up(w)
        # A tablet the doorbell does not allow: nothing, and a start ends the session.
        self.bell.devices=frozenset(['other-tablet'])
        r,w=await self.session();await self.pong(r,w)
        await self.gateway.write(w,self.start(new()));await self.closed(r);await self.hang_up(w)
        self.bell.devices=frozenset(['test-tablet','other-tablet'])
        # A gateway without the doorbell refuses the contract, as it refuses the doorbell.
        self.gateway.doorbell=None;self.gateway.calls=None
        r,w=await self.session();await self.closed(r);await self.hang_up(w)
        self.assertFalse(self.notes.exists())
    async def test_anything_else_ends_the_session(self):
        for bad in ({'v':1,'type':'doorbell_call_start'},{**self.start(new()),'extra':1},self.start('abc'),self.start(new().upper()),self.start(None),
                    self.end(5),{'v':1,'type':'doorbell_call_talk','call':new()},{'v':1,'type':'doorbell_call_start','call':new(),'audio':True}):
            r,w=await self.session();await self.ready(r)
            await self.gateway.write(w,bad);await self.closed(r);await self.hang_up(w)
        self.assertFalse(self.notes.exists())
    def test_calls_need_the_doorbell(self):
        with self.assertRaises(ValueError):server.Gateway({'test-tablet':self.token},{'version':1,'title':'x','controls':[{'id':'a','type':'text','label':'a'}]},calls=self.calls)

# ---- the worker's side: a fake Home Assistant and a fake peer connection -----------------------
def ws_frame(opcode,payload):
    n=len(payload)
    return bytes([0x80|opcode])+(bytes([n]) if n<126 else bytes([126])+n.to_bytes(2,'big') if n<65536 else bytes([127])+n.to_bytes(8,'big'))+payload

class FakeCameraHA:
    """/api/websocket: auth, then camera/webrtc/offer answered as `mode` says, one mode a connection."""
    def __init__(self,modes):self.modes=list(modes);self.offers=[];self.closed=0;self.token='secret-token'
    async def start(self):
        self.server=await asyncio.start_server(self.handle,'127.0.0.1',0);self.port=self.server.sockets[0].getsockname()[1]
    async def stop(self):self.server.close();await self.server.wait_closed()
    async def receive(self,reader):
        b0,b1=await reader.readexactly(2);n=b1&0x7f
        if n==126:n=int.from_bytes(await reader.readexactly(2),'big')
        elif n==127:n=int.from_bytes(await reader.readexactly(8),'big')
        mask=await reader.readexactly(4)
        return b0&0x0f,bell.masked(await reader.readexactly(n),mask)
    async def send(self,w,obj):w.write(ws_frame(1,json.dumps(obj).encode()));await w.drain()
    async def handle(self,reader,writer):
        mode=self.modes.pop(0) if len(self.modes)>1 else self.modes[0]
        try:
            head=(await reader.readuntil(b'\r\n\r\n')).decode('latin-1').split('\r\n')
            headers={k.strip().lower():v.strip() for k,_,v in (l.partition(':') for l in head[1:] if l)}
            accept=base64.b64encode(hashlib.sha1(headers['sec-websocket-key'].encode()+bell.GUID).digest())
            writer.write(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+b'\r\n\r\n')
            await self.send(writer,{'type':'auth_required'})
            _,raw=await self.receive(reader)
            if json.loads(raw)!={'type':'auth','access_token':self.token} or mode=='badauth':
                await self.send(writer,{'type':'auth_invalid'});return
            await self.send(writer,{'type':'auth_ok'})
            _,raw=await self.receive(reader);offer=json.loads(raw);self.offers.append(offer)
            if mode=='refuse':
                await self.send(writer,{'id':offer['id'],'type':'result','success':False,'error':{'code':'home_assistant_error','message':'Offer audio must be recvonly'}});return await self.drain(reader)
            await self.send(writer,{'id':offer['id'],'type':'result','success':True,'result':None})
            await self.send(writer,{'id':offer['id'],'type':'event','event':{'type':'session','session_id':'s'}})
            if mode=='silent':return await self.drain(reader)
            if mode=='errorevent':
                await self.send(writer,{'id':offer['id'],'type':'event','event':{'type':'error','code':'webrtc_offer_failed','message':'no'}});return await self.drain(reader)
            await self.send(writer,{'id':offer['id'],'type':'event','event':{'type':'answer','answer':'v=0\r\nm=audio 9 x 111\r\nm=video 9 x 99\r\na=rtpmap:99 H264/90000\r\na=ssrc:42 cname:x\r\n'}})
            await self.send(writer,{'id':offer['id'],'type':'event','event':{'type':'candidate','candidate':{'candidate':'candidate:1 udp 2122 192.0.2.1 5000 typ host','sdpMid':'0','sdpMLineIndex':0}}})
            if mode=='drop':
                await asyncio.sleep(.5)
                await self.send(writer,{'id':offer['id'],'type':'event','event':{'type':'error','code':'x','message':'stream ended'}})
            await self.drain(reader)
        except (asyncio.IncompleteReadError,ConnectionError):pass
        finally:self.closed+=1;writer.close()
    async def drain(self,reader):
        while True:
            opcode,_=await self.receive(reader)
            if opcode==8:return

class FakeTrack:
    def __init__(self,kind,items,gap):self.kind,self.items,self.gap=kind,list(items),gap
    async def recv(self):
        await asyncio.sleep(self.gap)
        if not self.items:await asyncio.sleep(3600)
        return self.items.pop(0)

class FakePeer:
    """The parts of aiortc's RTCPeerConnection the worker uses. `media` says what arrives."""
    made=[]
    def __init__(self):
        self.handlers={};self.transceivers=[];self.channels=[];self.remote=None;self.candidates=[];self.closed=False;self.connectionState='new'
        FakePeer.made.append(self)
    def addTransceiver(self,kind,direction):self.transceivers.append((kind,direction))
    def createDataChannel(self,label):self.channels.append(label)
    def on(self,name):
        def register(fn):self.handlers[name]=fn;return fn
        return register
    def getTransceivers(self):return []
    async def createOffer(self):return type('D',(),{'sdp':'v=0\r\nm=audio\r\nm=video\r\n','type':'offer'})()
    async def setLocalDescription(self,d):self.localDescription=d
    async def setRemoteDescription(self,d):
        self.remote=d
        self.connectionState='connected';self.handlers['connectionstatechange']()
        media=FakePeer.media
        if media=='sound':self.handlers['track'](FakeTrack('audio',[dc.Media(dc.AUDIO,bytes(1920))]*200,.02))
        elif media=='both':
            self.handlers['track'](FakeTrack('audio',[dc.Media(dc.AUDIO,bytes(1920))]*200,.02))
            self.handlers['track'](FakeTrack('video',[dc.Media(dc.VIDEO,JPEG)]*200,.05))
    async def addIceCandidate(self,c):self.candidates.append(c)
    async def close(self):self.closed=True

class Description:
    def __init__(self,sdp,type):self.sdp,self.type=sdp,type
def parse_candidate(text):return type('C',(),{'text':text,'sdpMid':None,'sdpMLineIndex':None})()

class Sink:
    def __init__(self):self.data=bytearray()
    def write(self,b):self.data+=b
    def flush(self):pass
    def records(self):
        out=[];pos=0
        while pos<len(self.data):
            kind=bytes(self.data[pos:pos+1]);n=struct.unpack('>I',self.data[pos+1:pos+5])[0];out.append((kind,bytes(self.data[pos+5:pos+5+n])));pos+=5+n
        return out
    def states(self):return [json.loads(p) for k,p in self.records() if k==dc.STATE]

class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def run_worker(self,modes,media='both',stop_after=None,**settings):
        ha=FakeCameraHA(modes);await ha.start()
        FakePeer.made=[];FakePeer.media=media
        sink=Sink()
        s={'base_url':'http://127.0.0.1:%d'%ha.port,'token':'secret-token','camera':'camera.front_door','fps':8,'width':400,'quantizer':8,'jpeg_most':dc.JPEG_MOST,
           'limit_s':5,'stall_s':1,'setup_s':20,'answer_s':1,'picture_s':1,**settings}
        worker=dc.Worker(s,sink);worker.patch=lambda:None
        worker.rtc=lambda:(FakePeer,Description,parse_candidate)
        task=asyncio.create_task(worker.run())
        try:
            if stop_after is None:await asyncio.wait_for(task,20)
            else:
                await asyncio.sleep(stop_after);task.cancel();await asyncio.gather(task,return_exceptions=True)
        finally:await ha.stop()
        return ha,sink,worker
    async def test_a_call_that_goes_live_then_google_ends_it(self):
        ha,sink,worker=await self.run_worker(['drop'],stall_s=5)
        self.assertEqual(sink.states(),[{'state':'live','attempt':1},{'state':'ended','reason':'stream'}])
        kinds=[k for k,_ in sink.records()]
        self.assertIn(dc.VIDEO,kinds);self.assertIn(dc.AUDIO,kinds);self.assertIn(dc.METRICS,kinds)
        self.assertTrue(all(len(p)==dc.AUDIO_CHUNK for k,p in sink.records() if k==dc.AUDIO))    # 100 ms chunks
        offer=ha.offers[0]
        self.assertEqual((offer['type'],offer['entity_id'],offer['id']),('camera/webrtc/offer','camera.front_door',1))
        peer=FakePeer.made[0]
        self.assertEqual(peer.transceivers,[('audio','recvonly'),('video','recvonly')]);self.assertEqual(peer.channels,['dataSendChannel'])
        self.assertIn('a=ssrc:42',peer.remote.sdp);self.assertEqual(worker.c.video_ssrc,42)
        self.assertEqual([c.text for c in peer.candidates],['1 1 udp 2122 192.0.2.1 5000 typ host'])   # the component added
        self.assertTrue(peer.closed);self.assertEqual(ha.closed,1)
        metrics=[json.loads(p) for k,p in sink.records() if k==dc.METRICS][-1]
        self.assertNotIn('secret-token',json.dumps(metrics));self.assertNotIn('camera.front_door',json.dumps(metrics))
    async def test_sound_alone_is_live(self):
        ha,sink,worker=await self.run_worker(['ok'],media='sound',stop_after=1.5)
        self.assertEqual(sink.states()[0],{'state':'live','attempt':1})
        self.assertNotIn(dc.VIDEO,[k for k,_ in sink.records()])
    async def test_refused_twice_is_failed_refused(self):
        ha,sink,_=await self.run_worker(['refuse'])
        self.assertEqual(sink.states(),[{'state':'retry','reason':'refused'},{'state':'failed','reason':'refused'}])
        self.assertEqual(len(ha.offers),2);self.assertTrue(all(p.closed for p in FakePeer.made))
    async def test_a_refused_token_is_refused(self):
        ha,sink,_=await self.run_worker(['badauth'])
        self.assertEqual(sink.states()[-1],{'state':'failed','reason':'refused'})
    async def test_the_second_attempt_can_succeed(self):
        ha,sink,_=await self.run_worker(['errorevent','ok'],stop_after=3)
        self.assertEqual(sink.states()[:2],[{'state':'retry','reason':'refused'},{'state':'live','attempt':2}])
    async def test_no_answer_and_no_media_time_out(self):
        ha,sink,_=await self.run_worker(['silent'])
        self.assertEqual(sink.states(),[{'state':'retry','reason':'timeout'},{'state':'failed','reason':'timeout'}])
        ha,sink,_=await self.run_worker(['ok'],media='none')
        self.assertEqual(sink.states(),[{'state':'retry','reason':'timeout'},{'state':'failed','reason':'timeout'}])
    async def test_no_second_attempt_without_time_for_it(self):
        ha,sink,_=await self.run_worker(['silent'],setup_s=1.5)
        self.assertEqual(sink.states(),[{'state':'failed','reason':'timeout'}])
    async def test_nothing_from_the_door_ends_it(self):
        # A stream that stops: one chunk of sound, then nothing.
        ha=FakeCameraHA(['ok']);await ha.start()
        FakePeer.made=[];FakePeer.media='once'
        original=FakePeer.setRemoteDescription
        async def once(peer,d):
            peer.remote=d;peer.connectionState='connected';peer.handlers['connectionstatechange']()
            peer.handlers['track'](FakeTrack('audio',[dc.Media(dc.AUDIO,bytes(3200))],.02))
        FakePeer.setRemoteDescription=once
        try:
            sink=Sink();worker=dc.Worker({'base_url':'http://127.0.0.1:%d'%ha.port,'token':'secret-token','camera':'camera.front_door','fps':8,'width':400,'quantizer':8,
                'jpeg_most':dc.JPEG_MOST,'limit_s':5,'stall_s':.5,'setup_s':20,'answer_s':1,'picture_s':1},sink)
            worker.patch=lambda:None;worker.rtc=lambda:(FakePeer,Description,parse_candidate)
            await asyncio.wait_for(worker.run(),10)
        finally:FakePeer.setRemoteDescription=original;await ha.stop()
        self.assertEqual(sink.states(),[{'state':'live','attempt':1},{'state':'ended','reason':'stream'}])
    async def test_a_cancelled_worker_closes_everything(self):
        ha,sink,_=await self.run_worker(['ok'],stop_after=1)
        self.assertTrue(FakePeer.made[0].closed);self.assertEqual(ha.closed,1)

class RealStartTests(unittest.IsolatedAsyncioTestCase):
    """server.py as its own process with --doorbell and a camera: the call contract negotiated and
    a call asked for. The worker is the real one; without aiortc (as here) it fails at once."""
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.server.close();await self.server.wait_closed();self.process=None
        import test_doorbell
        self.ha=test_doorbell.FakeHomeAssistant();await self.ha.start();self.doorbell_config=test_doorbell.config
    async def asyncTearDown(self):
        if self.process is not None and self.process.returncode is None:
            self.process.terminate()
            try:await asyncio.wait_for(self.process.wait(),5)
            except asyncio.TimeoutError:self.process.kill();await self.process.wait()
        await self.ha.stop();self.tmp.cleanup()
    async def start(self,doorbell):
        files={'devices.json':{'test-tablet':self.token},'room.json':{'version':1,'title':'Kitchen','controls':[{'id':'status','type':'text','label':'Ready'}]},'doorbell.json':doorbell}
        for name,content in files.items():
            path=self.root/name;path.write_text(json.dumps(content));path.chmod(0o600)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0));self.port=probe.getsockname()[1]
        self.process=await asyncio.create_subprocess_exec(sys.executable,'-u','server.py','--credentials',str(self.root/'devices.json'),'--interface',str(self.root/'room.json'),
            '--cert',str(self.cert),'--key',str(self.key),'--bind','127.0.0.1','--port',str(self.port),'--doorbell',str(self.root/'doorbell.json'),
            cwd=HERE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
    async def test_the_kitchens_call(self):
        await self.start({**self.doorbell_config(base_url=self.ha.base),'camera':'camera.front_door'})
        async def listening():
            while line:=await self.process.stdout.readline():
                if b'gateway_listening' in line:return True
            return False
        self.assertTrue(await asyncio.wait_for(listening(),20))
        log=[]
        async def drain():
            while line:=await self.process.stdout.readline():log.append(line)
        drainer=asyncio.create_task(drain())
        context=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',self.port,ssl=context,server_hostname='localhost',limit=2*65536)
        gateway=server.Gateway({'test-tablet':self.token},{'version':1,'title':'x','controls':[{'id':'a','type':'text','label':'a'}]})
        await gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        self.assertEqual((await tablet_read(reader))['type'],'snapshot')
        await gateway.write(writer,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':CALL})
        self.assertEqual((await tablet_read(reader))['type'],'doorbell')
        self.assertEqual(await tablet_read(reader),{'v':1,'type':'doorbell_call_ready','answerable':True})
        async def state():
            while (f:=await tablet_read(reader,30))['type']!='doorbell_call':pass
            return f
        # No ring yet: refused at once, and no worker is started.
        early=new();await gateway.write(writer,{'v':1,'type':'doorbell_call_start','call':early})
        self.assertEqual(await state(),{'v':1,'type':'doorbell_call','call':early,'state':'failed','reason':'refused'})
        import test_doorbell
        for _ in range(200):
            if self.ha.live is not None:break
            await asyncio.sleep(.05)
        await self.ha.fire(test_doorbell.nest(nest_id='real-ring'))
        while (await tablet_read(reader,10))['type']!='doorbell_event':pass
        call=new();await gateway.write(writer,{'v':1,'type':'doorbell_call_start','call':call})
        self.assertEqual((await state())['state'],'connecting')
        final=await state()
        try:import aiortc  # noqa: F401
        except ImportError:self.assertEqual(final,{'v':1,'type':'doorbell_call','call':call,'state':'failed','reason':'error'})
        else:self.assertIn(final['state'],('failed',))       # no Home Assistant camera answers here
        writer.close();drainer.cancel()
        text=b''.join(log).decode()
        for word in ('camera.front_door','"t"'):self.assertNotIn(word,text)
    async def test_a_malformed_camera_stops_the_gateway(self):
        await self.start({**self.doorbell_config(base_url=self.ha.base),'camera':'front door'})
        out,err=await asyncio.wait_for(self.process.communicate(),20)
        self.assertNotEqual(self.process.returncode,0);self.assertIn(b'camera is camera.<entity>',err);self.assertNotIn(b'front door',err)

if __name__=='__main__':unittest.main()
