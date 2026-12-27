import contextlib,io,json,tempfile,unittest,uuid
from lighting import Lighting
from light_trace import context,trace
class TraceTests(unittest.IsolatedAsyncioTestCase):
    async def test_worker_correlation_redaction_and_single_effect(self):
        with tempfile.TemporaryDirectory() as root:
            config=dict(base_url='https://example.test',token='private-token',bindings={'lamp_a':'light.private_entity'},labels={'lamp_a':'private label'},allowed_devices=['private-device'],allow_local_http=False)
            light=Lighting(config,root+'/ledger.db');calls=[]
            def request(path,payload=None,timeout=5):
                calls.append(path)
                if payload is not None:raise TimeoutError('private-token private backend response')
                return {'entity_id':'light.private_entity','state':'on'}
            light.adapter.request=request;event=str(uuid.uuid4());out=io.StringIO()
            try:
                with contextlib.redirect_stdout(out):
                    result=await light.execute('private-device',event,'lamp_a',True)
                    await light.execute('private-device',event,'lamp_a',True)
                    await light.states();await light.states()
                rows=[json.loads(l) for l in out.getvalue().splitlines()]
                self.assertEqual(result['execution'],'unknown');self.assertEqual(sum('/services/' in p for p in calls),1)
                self.assertEqual(sum(r['stage']=='state_changed' for r in rows),1)
                self.assertTrue(all(r['event_id']==event for r in rows if r['stage'] not in ('state_changed','ha_state_read')))
                self.assertTrue(all('event_id' not in r for r in rows if r['stage'] in ('state_changed','ha_state_read')))
                self.assertTrue(any(r['stage']=='backend_error' and r['error']=='timeout' for r in rows))
                self.assertTrue(any(r['stage']=='deduplicated' for r in rows))
                self.assertTrue(all('utc' in r and 'mono_ms' in r for r in rows))
                self.assertNotIn('private',out.getvalue());self.assertEqual(context.get(),{})
            finally:light.close()
    async def test_logging_failure_does_not_change_delivery(self):
        class Broken:
            def write(self,*args):raise OSError('closed')
            def flush(self):pass
        with contextlib.redirect_stdout(Broken()):trace('test')

    async def test_source_timestamps_and_state_read_are_filtered(self):
        from light_actions import HomeAssistantLights
        adapter=HomeAssistantLights('https://example.test','private-token',{'lamp_a':'light.private'})
        adapter.request=lambda *a,**k:{'entity_id':'light.private','state':'on','last_updated':'2026-12-06T17:00:00+00:00','last_changed':'private-token','attributes':{'secret':'private-value'}}
        out=io.StringIO()
        with contextlib.redirect_stdout(out):self.assertTrue(adapter.state('lamp_a'))
        record=json.loads(out.getvalue())
        self.assertEqual(record['stage'],'ha_state_read');self.assertEqual(record['source_updated'],'2026-12-06T17:00:00+00:00')
        self.assertNotIn('source_changed',record);self.assertNotIn('private',out.getvalue())
        self.assertEqual(record['read_id'],1);self.assertGreaterEqual(record['read_ms'],0)
