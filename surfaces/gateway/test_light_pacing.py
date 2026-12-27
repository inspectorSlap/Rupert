"""Optional pacing between lamp requests, over the real TLS transport with a fake backend.

The backend here can model the hypothesis behind the pacing option: a lamp command that
reaches the home sooner than some interval after the previous one is accepted and then
ignored. That is a model for testing the gateway's behaviour. It is not a measurement of the
real lamps."""
import asyncio,json,ssl,time,uuid,unittest
import test_transport
from light_actions import LightActions

async def hang_up(writer):
    writer.close()
    try:await writer.wait_closed()
    except (ssl.SSLError,ConnectionError):pass

class Backend:
    """Records when each service request arrives. With `needs`, a request arriving sooner
    than that after the previous one is ignored, as the real lamps sometimes did. `late`
    holds seconds the worker loses before it sends, one entry per command."""
    bindings={'left':'light.test_l','right':'light.test_r'}
    def __init__(self):self.calls=[];self.values={'left':False,'right':False};self.needs=0.0;self.late=[]
    def request(self,path,payload=None,timeout=5):
        now=time.monotonic();previous=self.calls[-1][0] if self.calls else None
        self.calls.append((now,payload['control'],payload['value']))
        return previous is None or now-previous>=self.needs
    def execute(self,control,value):
        if self.late:time.sleep(self.late.pop(0))
        if not self.request('/api/services/light/turn_'+('on' if value else 'off'),{'control':control,'value':value}):
            return {'execution':'unknown','observed':self.values[control]}
        self.values[control]=value
        return {'execution':'state-confirmed','observed':value}
class FakeLighting:
    def __init__(self,path):self.adapter=Backend();self.actions=LightActions(path,self.adapter,['test-tablet'])
    async def execute(self,*args):return self.actions.handle(*args)

class PacingTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.lighting=FakeLighting(self.root/'lights.db');self.gateway.lighting=self.lighting;self.backend=self.lighting.adapter
        self.gateway.light_states=[{'id':c,'label':c,'available':True,'on':False} for c in self.backend.bindings]
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True);self.lighting.actions.close()
        await test_transport.TransportTests.asyncTearDown(self)
    async def session(self):
        r,w=await self.connection()
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':['light-state-v1']})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting');return r,w
    async def tap(self,r,w,control,value):
        """One tap as the tablet makes it: returns (seconds to the receipt, seconds to the result, result)."""
        event=str(uuid.uuid4());start=time.monotonic()
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':event,'control':control,'value':value})
        ack=await self.gateway.read(r);receipt=time.monotonic()-start
        self.assertEqual((ack['type'],ack['event_id'],ack['execution']),('ack',event,'pending'))
        result=await self.gateway.read(r);self.assertEqual((result['type'],result['event_id']),('action_result',event))
        return receipt,time.monotonic()-start,result['execution']
    def gaps(self):return [round(b[0]-a[0],3) for a,b in zip(self.backend.calls,self.backend.calls[1:])]
    def test_the_longest_interval_still_ends_inside_the_tablets_wait(self):
        import server,light_groups,math
        self.assertEqual(server.light_pace(0),0);self.assertEqual(server.light_pace(3.5),3.5);self.assertEqual(server.light_pace(5),5)
        for bad in (-1,5.01,10,math.nan,math.inf,'3',None,True):
            with self.assertRaises(ValueError,msg=repr(bad)):server.light_pace(bad)
        # held once, then one more interval between the two lamps, then the wait for both
        # to report: under the 30 s after which runtime/transport.cpp calls a result unknown
        self.assertLess(server.LIGHT_PACE_MAX*2+light_groups.CONFIRMATION_SECONDS,30)
    async def test_off_by_default_nothing_is_held(self):
        self.assertEqual(self.gateway.light_pace,0)
        r,w=await self.session()
        for control,value in (('left',True),('right',True),('left',False)):
            receipt,total,execution=await self.tap(r,w,control,value)
            self.assertLess(total,.3);self.assertEqual(execution,'state-confirmed')
        self.assertTrue(all(g<.3 for g in self.gaps()),self.gaps());await hang_up(w)
    async def test_requests_reach_the_home_no_closer_than_the_interval(self):
        self.gateway.pace_lights(.4)
        r,w=await self.session()
        first=await self.tap(r,w,'left',True)
        self.assertLess(first[1],.39)                                  # the first is never held
        second=await self.tap(r,w,'right',True)
        self.assertLess(second[0],second[1]/2)                         # the receipt comes at once, long before the result: the tablet shows it pending
        third=await self.tap(r,w,'left',False)
        self.assertTrue(all(g>=.4 for g in self.gaps()),self.gaps())      # exactly: measured where the request leaves
        self.assertEqual([c[1:] for c in self.backend.calls],[('left',True),('right',True),('left',False)])   # each once, in order
        self.assertEqual({first[2],second[2],third[2]},{'state-confirmed'})
        await asyncio.sleep(.45)
        late=await self.tap(r,w,'right',False);self.assertLess(late[1],.39)  # after the interval, no hold
        await hang_up(w)
    async def test_the_interval_is_measured_from_when_the_request_really_left(self):
        # Seen under load: the worker started late, so a request handed over on time reached
        # the home late and the next one arrived closer to it than the interval.
        self.gateway.pace_lights(.4);self.backend.late=[.15]
        r,w=await self.session()
        await self.tap(r,w,'left',True);await self.tap(r,w,'right',True)
        self.assertGreaterEqual(self.gaps()[0],.4,self.gaps());await hang_up(w)
    async def test_the_hold_is_bounded_by_the_interval(self):
        self.gateway.pace_lights(.3)
        r,w=await self.session()
        await self.tap(r,w,'left',True)
        for control,value in (('right',True),('left',False),('right',False)):
            receipt,total,execution=await self.tap(r,w,control,value)
            self.assertLess(total,.3+.5)                                # never more than one interval, plus the request
        await hang_up(w)
    async def test_a_request_held_for_a_tablet_that_left_is_never_sent(self):
        self.gateway.pace_lights(.5)
        r,w=await self.session()
        await self.tap(r,w,'left',True)
        event=str(uuid.uuid4())
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':event,'control':'right','value':True})
        self.assertEqual((await self.gateway.read(r))['execution'],'pending')
        await hang_up(w);await asyncio.sleep(.8)
        self.assertEqual(len(self.backend.calls),1)                    # nothing was done for nobody
        self.assertIsNone(self.lighting.actions.db.execute('SELECT 1 FROM actions WHERE event=?',(event,)).fetchone())
        r,w=await self.session()                                       # and a new session gets no old result
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        self.assertEqual(len(self.backend.calls),1);await hang_up(w)
    async def test_still_one_request_at_a_time_while_one_is_held(self):
        self.gateway.pace_lights(.5)
        r,w=await self.session()
        await self.tap(r,w,'left',True)
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'right','value':True})
        await self.gateway.read(r)
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'left','value':False})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'')         # a second request during the hold ends the session
        await asyncio.sleep(.7);self.assertEqual(len(self.backend.calls),1);await hang_up(w)
    async def recorded(self,pace):
        """The sequence from the 2026-12-07 record, at one tenth of its timing: L on, R on
        2.35 s later, L off 2.66 s after that. The model ignores anything inside one second,
        so a slow machine cannot make the unpaced run pass by accident."""
        self.backend.needs=1.0
        if pace:self.gateway.pace_lights(pace)
        r,w=await self.session();start=time.monotonic();outcomes=[]
        for at,control,value in ((0,'left',True),(.235,'right',True),(.501,'left',False)):
            await asyncio.sleep(max(0,start+at-time.monotonic()))
            outcomes.append((await self.tap(r,w,control,value))[2])
        await hang_up(w);return outcomes
    async def test_recorded_sequence_without_pacing_loses_a_command_in_the_model(self):
        outcomes=await self.recorded(0)
        self.assertIn('unknown',outcomes);self.assertEqual(len(self.backend.calls),3)     # sent once each, never retried
    async def test_recorded_sequence_with_pacing_confirms_every_command_in_the_model(self):
        outcomes=await self.recorded(1.05)
        self.assertEqual(outcomes,['state-confirmed']*3);self.assertEqual(len(self.backend.calls),3)
        self.assertEqual(self.backend.values,{'left':False,'right':True})
    async def test_qt_held_request_is_shown_pending_then_confirmed(self):
        self.gateway.pace_lights(.6);self.gateway.light_sent=asyncio.get_running_loop().time()+.6    # as if a request had just gone out
        events=await self.probe(2500,'light')
        views=[e for e in events if e.get('event')=='light_view']
        pending=[e for e in views if e['pending']];self.assertTrue(pending)
        self.assertTrue(all(e['on'] and not e['enabled'] and e['outcome'] in ('sending','received') for e in pending))
        self.assertEqual((views[-1]['pending'],views[-1]['outcome'],views[-1]['on']),(False,'confirmed',True))
        self.assertEqual(len(self.backend.calls),1)
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))

if __name__=='__main__':unittest.main()
