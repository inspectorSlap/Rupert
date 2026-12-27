import json, tempfile, unittest
from pathlib import Path
from rupertlife import RupertLife, render
NOW='2026-12-05T12:00:00+00:00'
FEED={'insights':[{'title':'Fixture status','message':'Fixture content only'}],'lastTickAt':NOW,'lastInsightAt':NOW}
NOTES={'items':[{'content':'Fixture notification','channel':'push','deliveredAt':NOW}]}
class AdapterTests(unittest.TestCase):
    def test_bounded_read_only_render(self):
        feed={**FEED,'insights':[{'title':'T'*500,'message':'😀'*5000}]*5}
        ui=render(feed,{'items':NOTES['items']*50},NOW,fixture=True)
        self.assertLessEqual(len(ui['controls']),24)
        self.assertTrue(all(c['type']=='text' and len(c['label'])<=160 for c in ui['controls']))
        self.assertTrue(all(len(c['label'].encode('utf-16-le'))<=320 for c in ui['controls']))
        self.assertIn('FIXTURE',ui['controls'][0]['label'])
        self.assertEqual(len({c['id'] for c in ui['controls']}),len(ui['controls']))
    def test_unknown_time_and_stale(self):
        ui=render({'insights':[],'lastTickAt':None,'lastInsightAt':None},{'items':[]},NOW,stale=True)
        self.assertIn('STALE',ui['controls'][0]['label'])
        self.assertIn('unavailable',ui['controls'][2]['label'])
    def test_invalid_shape(self):
        with self.assertRaises(ValueError): render({'insights':'bad'},NOTES,NOW)
        with self.assertRaises(ValueError): render(FEED,{'items':[{'content':None}]},NOW)
    def test_allowlist_and_stale_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'config.json'
            path.write_text(json.dumps({'base_url':'https://us-central1-example-life.cloudfunctions.net','token':'x'*32}));path.chmod(0o600)
            adapter=RupertLife(path)
            with self.assertRaises(ValueError): adapter.get('bridgeChat')
            adapter.get=lambda name: FEED if name=='getBrainInsights' else NOTES
            ui,ok=adapter.refresh();self.assertTrue(ok)
            def failed(name): raise OSError('simulated offline')
            adapter.get=failed
            ui,ok=adapter.refresh();self.assertFalse(ok);self.assertIn('STALE',ui['controls'][0]['label'])
            path.write_text(json.dumps({'base_url':'http://evil.example','token':'x'*32}))
            with self.assertRaises(ValueError): RupertLife(path)
if __name__=='__main__': unittest.main()
