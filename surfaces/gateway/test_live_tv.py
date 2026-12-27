"""TV keys over the real TLS transport, with a fake TV behind the gateway. RUPERT_PROBE adds
the Qt client."""
import asyncio,ssl,threading,uuid,unittest
import test_transport
from test_tv import FakeTv,config
from tv import Tv
from server import poll_tv

LIGHTS=['light-state-v1'];BOTH=['light-state-v1','tv-key-v1']
# The Qt client asks for what is on the TV (tv-app-v1) whenever it asks for TV keys.
QT_TV=BOTH+['tv-app-v1']

async def hang_up(writer):
    """Close the test's side. The gateway may still be sending to it; that is not a failure."""
    writer.close()
    try:await writer.wait_closed()
    except (ssl.SSLError,ConnectionError):pass
class LiveTvTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.fake=FakeTv();self.tv=Tv(config(),self.fake,interval=.02,expiry=.5,confirm=(.05,.05,.05))
        self.gateway.tv=self.tv;self.tv.deliver=self.gateway.tv_result;self.tv.changed=self.gateway.broadcast_tv
        await self.tv.refresh()
        self.lane=asyncio.create_task(self.tv.run());self.poll=asyncio.create_task(poll_tv(self.gateway,.05))
    async def asyncTearDown(self):
        for task in (self.lane,self.poll):task.cancel()
        await asyncio.gather(self.lane,self.poll,*list(self.tv.followers),return_exceptions=True)
        if self.fake.gate:self.fake.gate.set()
        self.tv.close();await test_transport.TransportTests.asyncTearDown(self)
    async def capable(self,r,w,actions=BOTH):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        if 'tv-key-v1' in actions:
            frame=await self.gateway.read(r);self.assertEqual(frame['type'],'tv');return frame['tvs']
    def press(self,name,action=None,tv='test_tv'):return {'v':1,'type':'tv_key','action_id':action or str(uuid.uuid4()),'tv':tv,'key':name}
    async def closed(self,r):self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
    async def test_a_capable_tablet_is_told_the_tv_and_its_keys_and_nothing_private(self):
        r,w=await self.connection();rows=await self.capable(r,w)
        self.assertEqual(rows,[{'id':'test_tv','available':True,'power':True,'muted':None,
                                'keys':['power_on','power_off','volume_up','volume_down','mute_toggle','up','down','left','right','ok','back','home']}])
        await hang_up(w)
    async def test_a_key_is_sent_once_and_its_result_carries_its_own_id(self):
        r,w=await self.connection();await self.capable(r,w)
        first,second=self.press('up'),self.press('ok')
        await self.gateway.write(w,first);await self.gateway.write(w,second)
        results=[await self.gateway.read(r),await self.gateway.read(r)]
        self.assertEqual(results,[{'v':1,'type':'tv_result','action_id':first['action_id'],'outcome':'sent'},
                                  {'v':1,'type':'tv_result','action_id':second['action_id'],'outcome':'sent'}])
        self.assertEqual(self.fake.sent,['up','ok'])
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        await hang_up(w)
    async def test_power_reports_sent_then_the_new_state_then_confirmed(self):
        self.fake.state['power']=False;await self.tv.refresh()
        r,w=await self.connection();rows=await self.capable(r,w);self.assertIs(rows[0]['power'],False)
        press=self.press('power_on');await self.gateway.write(w,press)
        frames=[await self.gateway.read(r) for _ in range(3)]
        self.assertEqual(frames[0],{'v':1,'type':'tv_result','action_id':press['action_id'],'outcome':'sent'})
        self.assertEqual(sorted(f['type'] for f in frames[1:]),['tv','tv_result'])
        state=next(f for f in frames if f['type']=='tv');self.assertIs(state['tvs'][0]['power'],True)
        self.assertEqual(next(f for f in frames[1:] if f['type']=='tv_result')['outcome'],'confirmed')
        self.assertEqual(self.fake.sent,['power_on']);await hang_up(w)
    async def test_an_older_client_gets_no_tv_frame_and_cannot_send_a_key(self):
        r,w=await self.connection();await self.capable(r,w,LIGHTS)
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')   # no tv frame came first
        await self.gateway.write(w,self.press('up'));await self.closed(r)
        self.assertFalse(self.fake.sent);await hang_up(w)
    async def test_a_key_before_capabilities_is_refused(self):
        r,w=await self.connection();await self.gateway.write(w,self.press('up'));await self.closed(r)
        self.assertFalse(self.fake.sent);await hang_up(w)
    async def test_a_device_the_tv_config_does_not_allow_is_refused(self):
        self.tv.devices=frozenset(['another-tablet'])
        r,w=await self.connection();await self.capable(r,w,LIGHTS)
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':BOTH})
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')   # advertised, still no tv frame
        await self.gateway.write(w,self.press('up'));await self.closed(r)
        self.assertFalse(self.fake.sent);await hang_up(w)
    async def test_anything_the_tablet_could_not_have_been_offered_ends_the_session(self):
        bad=[self.press('KEY_UP'),self.press('play'),self.press('shell'),self.press(['up']),self.press('up',tv='other_tv'),self.press('up',action='not-a-uuid'),
             {**self.press('up'),'entity_id':'media_player.x'},{**self.press('up'),'command':'KEY_UP'},{k:v for k,v in self.press('up').items() if k!='tv'}]
        for message in bad:
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,message);await self.closed(r);await hang_up(w)
        self.assertFalse(self.fake.sent)
    async def test_a_reused_action_id_ends_the_session_and_sends_nothing_twice(self):
        r,w=await self.connection();await self.capable(r,w)
        press=self.press('volume_up');await self.gateway.write(w,press);self.assertEqual((await self.gateway.read(r))['outcome'],'sent')
        await self.gateway.write(w,press);await self.closed(r)
        self.assertEqual(self.fake.sent,['volume_up']);await hang_up(w)
    async def test_overflow_is_refused_at_once_with_its_id(self):
        self.fake.gate=threading.Event()
        r,w=await self.connection();await self.capable(r,w)
        presses=[self.press('down') for _ in range(6)]
        await self.gateway.write(w,presses[0]);await asyncio.sleep(.1)
        for p in presses[1:]:await self.gateway.write(w,p)
        # One in flight and four waiting; the sixth is refused at once, by its own id.
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'tv_result','action_id':presses[5]['action_id'],'outcome':'refused'})
        self.assertEqual(self.fake.sent,[])
        self.fake.gate.set();self.fake.gate=None
        rest=[await self.gateway.read(r) for _ in range(5)]                  # the five that were taken each get one result
        self.assertEqual(sorted(f['action_id'] for f in rest),sorted(p['action_id'] for p in presses[:5]))
        self.assertTrue(all(f['outcome'] in ('sent','expired') for f in rest))
        self.assertEqual(len(self.fake.sent),sum(f['outcome']=='sent' for f in rest));await hang_up(w)
    async def test_a_disconnect_drops_waiting_keys_and_a_new_session_gets_no_old_results(self):
        self.fake.gate=threading.Event()
        r,w=await self.connection();await self.capable(r,w)
        # Four keys are on their way, unanswered; two more wait behind them.
        for _ in range(4):await self.gateway.write(w,self.press('up'))
        await asyncio.sleep(.2)
        await self.gateway.write(w,self.press('down'));await self.gateway.write(w,self.press('ok'));await asyncio.sleep(.1)
        await hang_up(w);await asyncio.sleep(.1)
        r,w=await self.connection();await self.capable(r,w)
        self.fake.gate.set();self.fake.gate=None;await asyncio.sleep(.3)
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        self.assertEqual(self.fake.sent,['up']*4);await hang_up(w)
    async def test_state_changes_reach_the_tablet_without_any_key(self):
        r,w=await self.connection();await self.capable(r,w)
        self.fake.state={'available':True,'power':False,'muted':True}
        frame=await self.gateway.read(r);self.assertEqual((frame['tvs'][0]['power'],frame['tvs'][0]['muted']),(False,True))
        self.assertIn('mute_off',frame['tvs'][0]['keys'])
        self.fake.state=TimeoutError()
        frame=await self.gateway.read(r)
        self.assertEqual(frame['tvs'],[{'id':'test_tv','available':False,'power':None,'muted':None,'keys':[]}])
        self.assertFalse(self.fake.sent);await hang_up(w)
    async def test_qt_client_without_the_option_is_unchanged(self):
        events=await self.probe(1200,'send')
        self.assertEqual(self.gateway.capabilities['test-tablet']['actions'],LIGHTS)
        self.assertEqual(sum(e['event']=='gateway_ack' for e in events),1);self.assertFalse(self.fake.sent)
    async def test_qt_keys_end_to_end(self):
        self.fake.state['power']=False;await self.tv.refresh()        # before the client can connect
        events=await self.probe(2500,'tv:up,ok,power_on,shows')
        self.assertEqual(self.gateway.capabilities['test-tablet']['actions'],QT_TV)
        self.assertEqual([(e['key'],e['accepted']) for e in events if e.get('event')=='tv_press'],[('up',True),('ok',True),('power_on',True),('shows',False)])
        self.assertEqual(self.fake.sent,['up','ok','power_on'])
        self.assertEqual([(e['key'],e['outcome']) for e in events if e.get('event')=='tv_result'],
                         [('up','sent'),('ok','sent'),('power_on','sent'),('power_on','confirmed')])
        views=[e['row'] for e in events if e.get('event')=='tv_view' and 'row' in e]
        self.assertIs(views[0]['power'],False);self.assertIs(views[-1]['power'],True)
        self.assertEqual((views[-1]['lastKey'],views[-1]['lastOutcome']),('power_on','confirmed'))
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_unknown_result_is_shown_and_nothing_is_resent(self):
        self.fake.fail=TimeoutError()
        events=await self.probe(2000,'tv:up,down')
        self.assertEqual([(e['key'],e['outcome']) for e in events if e.get('event')=='tv_result'],[('up','unknown'),('down','expired')])
        self.assertEqual(self.fake.sent,['up'])
    async def test_qt_lost_session_marks_waiting_keys_unknown(self):
        self.fake.gate=threading.Event()
        run=asyncio.create_task(self.probe(3000,'tv:up'))
        await asyncio.sleep(1.2)
        for w in list(self.writers):w.close()
        self.fake.gate.set();self.fake.gate=None
        events=await run
        self.assertEqual([(e['key'],e['outcome']) for e in events if e.get('event')=='tv_result'],[('up','unknown')])
        self.assertEqual(self.fake.sent,['up'])                                  # sent once; not again after reconnecting
        self.assertGreaterEqual(sum(e['event']=='gateway_snapshot_applied' for e in events),2)

if __name__=='__main__':unittest.main()
