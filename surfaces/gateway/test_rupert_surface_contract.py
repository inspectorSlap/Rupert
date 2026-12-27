import json,tempfile,unittest
from pathlib import Path
from rupertlife import RupertLife,rupert_surface_v1
NOW='2026-12-05T12:00:00Z'
PAYLOAD={'version':1,'generatedAt':NOW,'lastBrainTickAt':NOW,'feed':[{'id':'feed1','title':'Fixture','body':'Body','createdAt':NOW}],'notifications':[{'id':'note1','channel':'push','body':'Fixture note','deliveredAt':NOW}]}
class RupertSurfaceContractTests(unittest.TestCase):
    def test_versioned_domain_data_projects_without_layout_coupling(self):
        feed,notes=rupert_surface_v1({**PAYLOAD,'future_additive_field':'ignored'})
        self.assertEqual(feed['insights'][0],{'title':'Fixture','message':'Body'})
        self.assertEqual(notes['items'][0]['content'],'Fixture note')
    def test_wrong_version_and_unbounded_payload_fail_closed(self):
        for version in (2,True,'1',None):
            with self.assertRaises(ValueError):rupert_surface_v1({**PAYLOAD,'version':version})
        with self.assertRaises(ValueError):rupert_surface_v1({**PAYLOAD,'feed':PAYLOAD['feed']*6})
        item={**PAYLOAD['feed'][0],'body':'x'*1025}
        with self.assertRaises(ValueError):rupert_surface_v1({**PAYLOAD,'feed':[item]})
    def test_scoped_mode_calls_only_versioned_endpoint_and_persists(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'adapter.json';cache=Path(tmp)/'cache'/'display.json'
            path.write_text(json.dumps({'base_url':'https://us-central1-example-life.cloudfunctions.net','token':'x'*43,'contract':'rupert-surface-v1'}));path.chmod(0o600)
            adapter=RupertLife(path,cache);calls=[]
            with self.assertRaises(ValueError):adapter.get('getBrainInsights')
            def get(endpoint):calls.append(endpoint);return PAYLOAD
            adapter.get=get;ui,ok=adapter.refresh();self.assertTrue(ok)
            self.assertEqual(calls,['getRupertSurfaceStatusV1'])
            self.assertEqual(RupertLife(path,cache).cached_interface()['controls'][1:],ui['controls'][1:])
if __name__=='__main__':unittest.main()
