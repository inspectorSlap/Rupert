"""Apps on the TV (tv-app-v1): the TV's own local API, which app is in front, recents and pins,
and the session contract. A fake TV and a fake local API; no network beyond 127.0.0.1."""
import asyncio,contextlib,http.server,io,json,os,tempfile,threading,unittest,uuid
import server,test_transport,tv as tv_module
from tv import APPS,LocalTv,Tv,valid_recents
from test_tv import FakeTv,config
from test_light_groups import hang_up

BASE=['power_on','power_off','volume_up','volume_down','mute_toggle','up','down','left','right','ok','back','home']
APP_KEYS=['app_netflix','app_youtube']

class LocalApi(http.server.BaseHTTPRequestHandler):
    """The TV's per-app status (GET) and launch (POST), as a real TV answered them."""
    def log_message(self,*args):pass
    def reply(self,code,raw):
        self.send_response(code);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        self.server.calls.append(('GET',self.path))
        app=self.path.rsplit('/',1)[-1]
        if app not in self.server.installed:return self.reply(404,b'{"code":404,"message":"Not found error.","status":404}')
        self.reply(200,json.dumps({'id':app,'name':'x','running':app in self.server.running,'version':'1','visible':app==self.server.visible}).encode())
    def do_POST(self):
        self.server.calls.append(('POST',self.path,self.rfile.read(int(self.headers.get('Content-Length') or 0))))
        app=self.path.rsplit('/',1)[-1]
        if self.server.accept:self.server.visible=app;self.server.running.add(app)
        self.reply(200,b'true' if self.server.accept else b'false')

def local_api(test):
    api=http.server.HTTPServer(('127.0.0.1',0),LocalApi)
    api.calls=[];api.installed={i for _,i in APPS.values()};api.running=set();api.visible=None;api.accept=True
    threading.Thread(target=api.serve_forever,daemon=True).start()
    test.addCleanup(api.server_close);test.addCleanup(api.shutdown)
    return api

class LocalTvTests(unittest.TestCase):
    def test_status_and_launch_are_one_request_each_to_the_app_path(self):
        api=local_api(self);local=LocalTv('127.0.0.1',api.server_port)
        netflix=APPS['app_netflix'][1]
        self.assertEqual(local.status(netflix),(False,False))
        local.launch(netflix)
        self.assertEqual(api.calls[-1],('POST','/api/v2/applications/'+netflix,b''))
        self.assertEqual(local.status(netflix),(True,True))
        api.installed.discard(netflix);self.assertIsNone(local.status(netflix))     # not installed: 404
        api.accept=False
        with self.assertRaises(ValueError):local.launch(APPS['app_youtube'][1])      # the TV did not take it
    def test_the_address_is_a_plain_ipv4_address(self):
        for bad in ('tv.local','10.0.0','10.0.0.256','http://10.0.0.1','10.0.0.1:8001','',None,7):
            with self.assertRaises(ValueError,msg=repr(bad)):LocalTv(bad)
        with self.assertRaises(ValueError):LocalTv('10.0.0.1',0)
    def test_the_real_adapter_opens_apps_locally_and_reads_the_front(self):
        api=local_api(self);local=LocalTv('127.0.0.1',api.server_port)
        adapter=tv_module.HomeAssistantTv('http://127.0.0.1:9','t','media_player.a','remote.a',True,tuple(APP_KEYS),local)
        self.assertIsNone(adapter.front())
        adapter.send('app_youtube')                                                 # no Home Assistant request at all
        self.assertEqual([c[0] for c in api.calls][-1],'POST')
        self.assertEqual(adapter.front(),'app_youtube')
        api.visible='3201601007625'                                                  # Hulu in front: not an opted-in app
        self.assertIsNone(adapter.front())

class RecentsFileTests(unittest.TestCase):
    def test_only_a_well_formed_file_is_taken(self):
        ok={'version':1,'recent':[{'app':'app_netflix','at':'2026-12-09T16:20:00Z'}],'pins':[{'label':'House of the Lantern','app':'app_youtube'}]}
        self.assertEqual(valid_recents(ok,APP_KEYS),ok)
        longest={**ok,'pins':[{'label':'\U0001f4fa'*20,'app':'app_netflix'}]}      # 40 UTF-16 units, as the tablet counts
        self.assertEqual(valid_recents(longest,APP_KEYS),longest)
        bad=[{**ok,'version':2},{**ok,'extra':1},{**ok,'recent':[{'app':'app_hulu','at':'2026-12-09T16:20:00Z'}]},
             {**ok,'recent':[{'app':'app_netflix','at':'yesterday'}]},{**ok,'recent':[{'app':'app_netflix','at':'٢٠٢٦-12-09T16:20:00Z'}]},{**ok,'recent':ok['recent']*2},
             {**ok,'pins':[{'label':'','app':'app_netflix'}]},{**ok,'pins':[{'label':'x'*41,'app':'app_netflix'}]},
             {**ok,'pins':[{'label':'\U0001f4fa'*21,'app':'app_netflix'}]},{**ok,'pins':[{'label':'\ud800','app':'app_netflix'}]},
             {**ok,'pins':[{'label':'a\nb','app':'app_netflix'}]},{**ok,'pins':[{'label':'x','app':'app_netflix','extra':1}]},
             {**ok,'recent':[{'app':'app_netflix','at':'2026-12-09T16:20:00Z'}]*9},None,[]]
        for b in bad:
            with self.assertRaises(ValueError,msg=repr(b)[:80]):valid_recents(b,APP_KEYS)

class AppsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.dir=tempfile.TemporaryDirectory();self.path=os.path.join(self.dir.name,'tv-recents.json')
        self.fake=FakeTv();self.frames=[];self.results=[]
        self.make()
    def make(self):
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,interval=.02,expiry=.5,confirm=(.02,.02,.02,.02),extra=tuple(APP_KEYS),recents=self.path)
        async def changed():self.frames.append(self.tv.apps_frame())
        async def deliver(device,writer,action,outcome):self.results.append((action,outcome))
        self.tv.apps_changed=changed;self.tv.deliver=deliver
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.tv.followers),return_exceptions=True);self.tv.close();self.dir.cleanup()
    async def quiet(self,coro):
        with contextlib.redirect_stdout(io.StringIO()):return await coro
    async def test_the_front_app_becomes_the_newest_recent_and_is_kept(self):
        await self.quiet(self.tv.refresh())
        self.fake.shown='app_netflix';self.assertTrue(await self.quiet(self.tv.refresh_apps()))
        self.fake.shown='app_youtube';self.assertTrue(await self.quiet(self.tv.refresh_apps()))
        self.fake.shown='app_netflix';self.assertTrue(await self.quiet(self.tv.refresh_apps()))
        self.assertFalse(await self.quiet(self.tv.refresh_apps()))                 # unchanged: nothing to tell
        frame=self.tv.apps_frame()
        self.assertEqual((frame['type'],frame['tv'],frame['front']),('tv_apps','test_tv','app_netflix'))
        self.assertEqual([r['app'] for r in frame['recent']],['app_netflix','app_youtube'])
        self.assertRegex(frame['recent'][0]['at'],r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(os.stat(self.path).st_mode&0o777,0o600)
        self.tv.close();self.make()                                                 # a restarted gateway keeps them
        self.assertEqual([r['app'] for r in self.tv.apps_frame()['recent']],['app_netflix','app_youtube'])
        self.assertIsNone(self.tv.apps_frame()['front'])
    async def test_without_follow_front_the_tv_is_never_asked_what_is_in_front(self):
        # Polling for it crashed the TVs' apps. Apps still open; nothing is read.
        self.tv.close()
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,interval=.02,expiry=.5,confirm=(.02,.02,.02,.02),extra=tuple(APP_KEYS),recents=self.path,follow_front=False)
        await self.quiet(self.tv.refresh());self.fake.shown='app_netflix'
        self.assertFalse(await self.quiet(self.tv.refresh_apps()));self.assertEqual(self.fake.fronts,0)
        self.assertIsNone(self.tv.apps_frame()['front'])
        self.assertIn('app_netflix',self.tv.app_keys)
    async def test_without_follow_front_the_app_it_opened_is_on_until_the_tv_is_off(self):
        self.tv.close()
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,interval=.02,expiry=.5,confirm=(.02,.02,.02,.02),extra=tuple(APP_KEYS),recents=self.path,follow_front=False)
        async def changed():self.frames.append(self.tv.apps_frame())
        async def deliver(device,writer,action,outcome):self.results.append((action,outcome))
        self.tv.apps_changed=changed;self.tv.deliver=deliver
        await self.quiet(self.tv.refresh())
        item=tv_module.Item('d',None,'a1','app_netflix',0)
        await self.quiet(self.tv.fly(item,0))
        self.assertEqual(self.tv.front,'app_netflix'); self.assertEqual(self.frames[-1]['front'],'app_netflix')
        self.assertEqual(self.frames[-1]['recent'][0]['app'],'app_netflix')
        self.assertEqual(self.fake.fronts,0)                                         # never asked the TV
        self.assertFalse(await self.quiet(self.tv.refresh_apps()))                   # still on: no change
        self.fake.state['power']=False;await self.quiet(self.tv.refresh())
        self.assertTrue(await self.quiet(self.tv.refresh_apps())); self.assertIsNone(self.tv.front)
        self.assertEqual(self.fake.fronts,0)
    async def test_nothing_is_read_or_recorded_while_the_tv_is_off_or_unknown(self):
        self.fake.state['power']=False;await self.quiet(self.tv.refresh());self.fake.shown='app_netflix'
        self.assertFalse(await self.quiet(self.tv.refresh_apps()));self.assertEqual(self.fake.fronts,0)
        self.fake.state={'available':False,'power':None,'muted':None};await self.quiet(self.tv.refresh())
        self.assertFalse(await self.quiet(self.tv.refresh_apps()));self.assertEqual(self.fake.fronts,0)
        self.assertEqual(self.tv.apps_frame()['recent'],[])
    async def test_a_failed_read_changes_nothing(self):
        await self.quiet(self.tv.refresh());self.fake.shown='app_netflix';await self.quiet(self.tv.refresh_apps())
        at=self.tv.apps_frame()['recent'][0]['at']
        self.fake.shown=TimeoutError()
        self.assertFalse(await self.quiet(self.tv.refresh_apps()))
        self.assertEqual(self.tv.front,'app_netflix')
        self.fake.shown='app_netflix';self.assertFalse(await self.quiet(self.tv.refresh_apps()))   # not re-dated
        self.assertEqual(self.tv.apps_frame()['recent'],[{'app':'app_netflix','at':at}])
        self.fake.state['power']=False;await self.quiet(self.tv.refresh())
        self.assertTrue(await self.quiet(self.tv.refresh_apps()));self.assertIsNone(self.tv.front)   # off: nothing in front
    async def test_removing_a_recent_and_hand_written_pins(self):
        with open(self.path,'w') as f:json.dump({'version':1,'recent':[{'app':'app_youtube','at':'2026-12-09T16:00:00Z'}],'pins':[{'label':'Comet','app':'app_netflix'}]},f)
        self.tv.close();self.make()
        self.assertEqual(self.tv.apps_frame()['pins'],[{'label':'Comet','app':'app_netflix'}])
        self.assertFalse(await self.quiet(asyncio.to_thread(self.tv.remove_recent,'app_netflix')))   # pinned, not recent
        self.assertTrue(self.tv.remove_recent('app_youtube'))
        self.assertEqual(self.tv.apps_frame()['recent'],[])
        with open(self.path) as f:self.assertEqual(json.load(f)['pins'],[{'label':'Comet','app':'app_netflix'}])
    async def test_a_bad_recents_file_stops_the_gateway_at_start(self):
        with open(self.path,'w') as f:f.write('{"version":1,"recent":"x","pins":[]}')
        self.tv.close()
        with self.assertRaises(ValueError):self.make()
        with self.assertRaises(ValueError):Tv(config(keys=BASE),FakeTv(),recents=self.path).close()   # no app key
        self.make=lambda:None
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,extra=tuple(APP_KEYS))
    async def test_after_an_app_key_the_front_is_looked_at_again_and_the_key_not_resent(self):
        await self.quiet(self.tv.refresh())
        lane=asyncio.create_task(self.tv.run());await asyncio.sleep(0)
        try:
            self.assertTrue(self.tv.submit('test-tablet',object(),'a0','app_youtube'))
            self.fake.shown='app_youtube'
            for _ in range(200):
                if self.frames:break
                await self.quiet(asyncio.sleep(.01))
            self.assertEqual(self.frames[-1]['front'],'app_youtube')
            await asyncio.sleep(.15)
            self.assertEqual(self.fake.sent,['app_youtube']);self.assertEqual(self.results,[('a0','sent')])
        finally:
            lane.cancel();await asyncio.gather(lane,return_exceptions=True)

class ActionTests(unittest.TestCase):
    def test_tv_app_v1_comes_last_and_only_with_tv_keys(self):
        self.assertTrue(server.valid_actions(['light-state-v1','tv-key-v1','tv-app-v1']))
        self.assertTrue(server.valid_actions(['light-state-v1','light-group-v1','light-room-v1','tv-key-v1','tv-app-v1']))
        self.assertFalse(server.valid_actions(['light-state-v1','tv-app-v1']))
        self.assertFalse(server.valid_actions(['light-state-v1','tv-app-v1','tv-key-v1']))

class LiveAppTests(unittest.IsolatedAsyncioTestCase):
    """Over the real TLS transport, with a fake TV behind the gateway."""
    connection=test_transport.TransportTests.connection
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.fake=FakeTv();self.fake.shown='app_netflix'
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,interval=.02,expiry=.5,confirm=(.05,.05,.05),extra=tuple(APP_KEYS))
        self.gateway.tv=self.tv;self.tv.deliver=self.gateway.tv_result;self.tv.changed=self.gateway.broadcast_tv;self.tv.apps_changed=self.gateway.broadcast_tv_apps
        with contextlib.redirect_stdout(io.StringIO()):await self.tv.refresh();await self.tv.refresh_apps()
        self.lane=asyncio.create_task(self.tv.run())
    async def asyncTearDown(self):
        self.lane.cancel();await asyncio.gather(self.lane,*list(self.tv.followers),return_exceptions=True)
        self.tv.close();await test_transport.TransportTests.asyncTearDown(self)
    async def capable(self,r,w,actions):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        return await self.gateway.read(r)
    async def test_a_tablet_that_asks_gets_the_apps_frame_after_the_tv_row(self):
        r,w=await self.connection()
        self.assertEqual((await self.capable(r,w,['light-state-v1','tv-key-v1','tv-app-v1']))['type'],'tv')
        frame=await self.gateway.read(r)
        self.assertEqual(frame,{'v':1,'type':'tv_apps','tv':'test_tv','front':'app_netflix','recent':frame['recent'],'pins':[]})
        self.assertEqual([x['app'] for x in frame['recent']],['app_netflix'])
        await self.gateway.write(w,{'v':1,'type':'tv_recent_remove','tv':'test_tv','app':'app_netflix'})
        self.assertEqual((await self.gateway.read(r))['recent'],[])
        await self.gateway.write(w,{'v':1,'type':'tv_recent_remove','tv':'test_tv','app':'app_youtube'})     # not there: nothing
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        await hang_up(w)
    async def test_a_tablet_that_does_not_ask_never_gets_it_and_cannot_remove(self):
        r,w=await self.connection()
        self.assertEqual((await self.capable(r,w,['light-state-v1','tv-key-v1']))['type'],'tv')
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        await self.gateway.write(w,{'v':1,'type':'tv_recent_remove','tv':'test_tv','app':'app_netflix'})
        self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
    async def test_anything_else_in_a_removal_ends_the_session(self):
        for bad in ({'tv':'other','app':'app_netflix'},{'tv':'test_tv','app':'app_hulu'},{'tv':'test_tv','app':'netflix'},
                    {'tv':'test_tv','app':'app_netflix','action_id':str(uuid.uuid4())}):
            r,w=await self.connection();await self.capable(r,w,['light-state-v1','tv-key-v1','tv-app-v1']);await self.gateway.read(r)
            await self.gateway.write(w,{'v':1,'type':'tv_recent_remove',**bad})
            self.assertEqual(await asyncio.wait_for(r.read(),2),b'',bad);await hang_up(w)

if __name__=='__main__':unittest.main()
