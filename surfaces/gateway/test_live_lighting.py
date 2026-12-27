import asyncio,json,uuid,unittest
import test_transport
from light_actions import LightActions
class FakeAdapter:
    bindings={'lamp_a':'light.test_a','lamp_b':'light.test_b'}
    def __init__(self):self.calls=[];self.values={'lamp_a':False,'lamp_b':False};self.fail=False
    def execute(self,control,value):
        self.calls.append((control,value))
        if self.fail:raise TimeoutError()
        self.values[control]=value
        return {'execution':'state-confirmed','observed':value}
class FakeLighting:
    def __init__(self,path):self.adapter=FakeAdapter();self.actions=LightActions(path,self.adapter,['test-tablet'])
    async def execute(self,*args):await asyncio.sleep(.1);return self.actions.handle(*args)
class LiveLightTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self);self.lighting=FakeLighting(self.root/'lights.db');self.gateway.lighting=self.lighting
        self.gateway.light_states=[{'id':c,'label':c,'available':True,'on':False} for c in self.lighting.adapter.bindings]
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True);self.lighting.actions.close();await test_transport.TransportTests.asyncTearDown(self)
    async def capable(self,r,w):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':['light-state-v1']})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting')
    async def test_light_result_and_no_duplicate_effect(self):
        r,w=await self.connection();await self.capable(r,w)
        e={'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'lamp_a','value':True}
        for _ in range(2):
            await self.gateway.write(w,e);self.assertEqual((await self.gateway.read(r))['execution'],'pending')
            await self.gateway.write(w,{'v':1,'type':'ping'})
            self.assertEqual((await self.gateway.read(r))['type'],'pong')
            result=await self.gateway.read(r);self.assertEqual(result['execution'],'state-confirmed');self.assertTrue(result['observed'])
        self.assertEqual(len(self.lighting.adapter.calls),1);w.close();await w.wait_closed()
    async def test_old_client_cannot_actuate(self):
        r,w=await self.connection();await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'lamp_a','value':True})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'');self.assertFalse(self.lighting.adapter.calls);w.close();await w.wait_closed()
    async def test_unknown_does_not_claim_success(self):
        self.lighting.adapter.fail=True;r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'lamp_b','value':False})
        await self.gateway.read(r);self.assertEqual((await self.gateway.read(r))['execution'],'unknown');w.close();await w.wait_closed()
    async def test_qt_light_execution(self):
        events=await self.probe(1800,'light')
        self.assertEqual(sum(e.get('event')=='light_action_result' and e.get('execution')=='state-confirmed' for e in events),1)
        self.assertEqual(len(self.lighting.adapter.calls),1)
        pending=[e for e in events if e.get('event')=='light_view' and e.get('pending')]
        self.assertTrue(pending);self.assertTrue(all(e['on'] and not e['enabled'] for e in pending))
        self.assertEqual({e['outcome'] for e in pending},{'sending','received'})
        final=[e for e in events if e.get('event')=='light_view' and e.get('status')=='Home Assistant reports light on']
        self.assertTrue(final);self.assertTrue(all(e['on'] and not e['pending'] and e['outcome']=='confirmed' for e in final))

    async def test_qt_pending_survives_old_state_updates(self):
        from server import poll_lights
        async def states():
            return [{'id':c,'label':c,'available':True,'on':v} for c,v in self.lighting.adapter.values.items()]
        original=self.lighting.execute
        async def delayed(*args):
            await asyncio.sleep(.6)
            return await original(*args)
        self.lighting.states=states;self.lighting.execute=delayed
        task=asyncio.create_task(poll_lights(self.gateway,.05))
        try:
            events=await self.probe(1800,'light')
            pending=[e for e in events if e.get('event')=='light_view' and e.get('pending')]
            self.assertTrue(pending);self.assertTrue(all(e['on'] for e in pending))
            self.assertTrue(any(e.get('stage')=='tablet_state_received' and e.get('observed') is False for e in events))
            self.assertTrue(any(e.get('stage')=='tablet_view' and e.get('pending') and e.get('displayed_on') for e in events))
            self.assertEqual(sum(e.get('event')=='light_action_result' and e.get('execution')=='state-confirmed' for e in events),1)
            self.assertEqual(len(self.lighting.adapter.calls),1)
        finally:
            task.cancel();await asyncio.gather(task,return_exceptions=True)

    async def test_qt_unknown_returns_to_reported_state(self):
        self.lighting.adapter.fail=True
        events=await self.probe(1800,'light')
        pending=[e for e in events if e.get('event')=='light_view' and e.get('pending')]
        self.assertTrue(pending);self.assertTrue(all(e['on'] for e in pending))
        final=[e for e in events if e.get('event')=='light_view' and 'Light result unknown' in e.get('status','')]
        self.assertTrue(final);self.assertTrue(all(not e['on'] and not e['pending'] and e['outcome']=='unknown' for e in final))
        self.assertEqual(len(self.lighting.adapter.calls),1)

    async def test_light_unavailable_state_is_not_off(self):
        self.gateway.light_states=[{'id':'lamp_a','label':'Test light','available':False,'on':None}]
        events=await self.probe(1300,'light')
        self.assertFalse(any(e.get('event')=='light_action_result' for e in events));self.assertFalse(self.lighting.adapter.calls)
    async def test_qt_rejects_false_confirmation(self):
        async def wrong(*args):return {'execution':'state-confirmed','observed':False}
        self.lighting.execute=wrong
        events=await self.probe(1500,'light')
        self.assertFalse(any(e.get('event')=='light_action_result' for e in events))
        self.assertTrue(any(e.get('event')=='retry_scheduled' for e in events))

    async def test_external_state_and_unavailability_stream_without_actions(self):
        from server import poll_lights
        states=[{'id':'lamp_a','label':'Test','available':True,'on':False}]
        async def read():return [dict(r) for r in states]
        self.lighting.states=read
        r,w=await self.connection();await self.capable(r,w)
        task=asyncio.create_task(poll_lights(self.gateway,.01))
        try:
            first=await self.gateway.read(r);self.assertFalse(first['lights'][0]['on'])
            states[0]['on']=True
            for _ in range(5):
                result=await self.gateway.read(r)
                if result['lights'][0]['on'] is True:break
            self.assertTrue(result['lights'][0]['on'])
            states[0].update(available=False,on=None)
            for _ in range(5):
                result=await self.gateway.read(r)
                if result['lights'][0]['on'] is None:break
            self.assertFalse(result['lights'][0]['available']);self.assertIsNone(result['lights'][0]['on'])
            self.assertFalse(self.lighting.adapter.calls)
        finally:
            task.cancel();await asyncio.gather(task,return_exceptions=True);w.close();await w.wait_closed()
