import json,tempfile,unittest,uuid,threading,time
from unittest.mock import Mock,patch
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from light_actions import LightActions,HomeAssistantLights
class Fake:
    bindings={'lamp_a':'light.test_a','lamp_b':'light.test_b'}
    def __init__(self):self.calls=[];self.fail=False
    def execute(self,control,value):
        self.calls.append((control,value))
        if self.fail:raise TimeoutError('private backend detail')
        return {'execution':'state-confirmed','observed':value}
class ActionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'actions.db';self.backend=Fake();self.actions=LightActions(self.path,self.backend,['test-device']);self.event=str(uuid.uuid4())
    def tearDown(self):self.actions.close();self.tmp.cleanup()
    def call(self,**changes):
        args=dict(device='test-device',event=self.event,control='lamp_a',value=True);args.update(changes);return self.actions.handle(**args)
    def test_confirm_and_duplicate(self):
        self.assertEqual(self.call()['execution'],'state-confirmed');self.call();self.assertEqual(len(self.backend.calls),1)
    def test_restart_deduplication(self):
        self.call();self.actions.close();self.actions=LightActions(self.path,self.backend,['test-device']);self.call();self.assertEqual(len(self.backend.calls),1)
    def test_conflicting_reuse(self):
        self.call()
        with self.assertRaises(ValueError):self.call(value=False)
        self.assertEqual(len(self.backend.calls),1)
    def test_timeout_is_unknown_and_never_replayed(self):
        self.backend.fail=True;self.assertEqual(self.call()['execution'],'unknown');self.backend.fail=False;self.call();self.assertEqual(len(self.backend.calls),1)
    def test_crash_intent_never_replayed(self):
        self.actions.db.execute('INSERT INTO actions VALUES(?,?,?,NULL)',('test-device',self.event,json.dumps(['lamp_a','light.test_a',True],separators=(',',':'))));self.actions.db.commit()
        self.assertEqual(self.call()['execution'],'unknown');self.assertFalse(self.backend.calls)
    def test_bounds_and_allowlist(self):
        for args in ({'device':'other'},{'control':'other'},{'value':1},{'event':'bad'}):
            with self.assertRaises(ValueError):self.call(**args)
        self.assertFalse(self.backend.calls)
    def test_adapter_url_and_entity_limits(self):
        for url in ['http://example.test','https://user:pass@example.test','https://example.test/path']:
            with self.assertRaises(ValueError):HomeAssistantLights(url,'test',Fake.bindings)
        with self.assertRaises(ValueError):HomeAssistantLights('https://example.test','test',{'lamp':'switch.no'})
    def test_delayed_state_confirmation_posts_only_once(self):
        a=HomeAssistantLights('https://example.test','test',Fake.bindings)
        a.request=Mock(return_value=[]);a.state=Mock(side_effect=[False,False,True])
        with patch('light_actions.time.sleep'):
            self.assertEqual(a.execute('lamp_a',True),{'execution':'state-confirmed','observed':True})
        self.assertEqual(a.request.call_count,1);self.assertEqual(a.state.call_count,3)
    def test_unconfirmed_state_stays_unknown_without_resending(self):
        a=HomeAssistantLights('https://example.test','test',Fake.bindings);a.confirmation_seconds=.02
        a.request=Mock(return_value=[]);a.state=Mock(return_value=False)
        start=time.monotonic();self.assertEqual(a.execute('lamp_a',True),{'execution':'unknown','observed':False})
        self.assertLess(time.monotonic()-start,.5);self.assertEqual(a.request.call_count,1)
    def test_real_http_service_and_observed_state(self):
        class Handler(BaseHTTPRequestHandler):
            on=False;calls=0
            def log_message(self,*args):pass
            def do_POST(self):
                assert self.headers['Authorization']=='Bearer test-token'
                d=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                assert d=={'entity_id':'light.test_a'}
                assert self.path=='/api/services/light/turn_on'
                Handler.calls+=1;Handler.on=True;self.send_response(200);self.end_headers();self.wfile.write(b'[]')
            def do_GET(self):
                assert self.path=='/api/states/light.test_a'
                self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'entity_id':'light.test_a','state':'on' if Handler.on else 'off'}).encode())
        server=ThreadingHTTPServer(('127.0.0.1',0),Handler);thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            adapter=HomeAssistantLights('http://127.0.0.1:'+str(server.server_port),'test-token',Fake.bindings,allow_local_http=True)
            self.assertEqual(adapter.execute('lamp_a',True),{'execution':'state-confirmed','observed':True});self.assertEqual(Handler.calls,1)
        finally:server.shutdown();server.server_close();thread.join()
if __name__=='__main__':unittest.main()
