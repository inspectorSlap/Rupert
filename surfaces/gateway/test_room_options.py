"""A gateway's own scene set (--light-scenes) and its opt-in TV keys (--tv-extra-keys).

Both are for a second room served by its own gateway instance. Every test here is local: a
fake Home Assistant, a fake TV, and the real TLS transport on loopback. Nothing in this file
says anything about a real lamp or a real TV; the three opt-in remote codes are untried.
RUPERT_PROBE adds the Qt client.
"""
import argparse,asyncio,contextlib,http.server,io,json,os,socket,ssl,subprocess,sys,tempfile,threading,unittest,uuid
from pathlib import Path
import server,test_transport,tv as tv_module
from lighting import Lighting
from light_groups import LightGroups,SCENES,TONES,matches,parse_scenes,summarize,valid_request,valid_scenes
from tv import EXTRA_KEYS,KEYS,HomeAssistantTv,Tv,extra_keys,parse_extra_keys
from test_light_groups import A,B,ROOM,CONFIG,FakeHome,ha,hang_up
from test_light_second_attempt import DeafHome
from test_tv import FakeTv,Handler,config

FAMILY={'movie':25,'game_day':80,'bright':100,'all_off':0}
FAMILY_TEXT='movie=25,game_day=80,bright=100,all_off=0'
EXTRA=('rewind','fast_forward','play_pause')
# The fixed list as it was before there were opt-in keys, in its order.
APP_KEYS=('app_hulu','app_netflix','app_prime','app_hbo','app_disney','app_plex','app_youtube')
FIXED=['power_on','power_off','power_toggle','volume_up','volume_down','mute_on','mute_off','mute_toggle','up','down','left','right',
       'ok','back','home','play','pause','channel_up','channel_down','source']
L=['light-state-v1'];G=L+['light-group-v1'];R=G+['light-room-v1'];T=R+['tv-key-v1']
HERE=os.path.dirname(os.path.abspath(server.__file__))

def start(*options):
    """server.py with these options and placeholder files that do not exist."""
    return subprocess.run([sys.executable,'server.py','--credentials','c','--interface','i','--cert','c','--key','k',*options],cwd=HERE,capture_output=True,text=True)

# ---- the scene set -----------------------------------------------------------------------------
class DefaultSceneTests(unittest.TestCase):
    """A gateway that was given no scene set has exactly the four it always had."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=FakeHome()
        self.lighting=Lighting(CONFIG,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def test_the_default_set_is_the_four_it_was(self):
        self.assertEqual(list(SCENES.items()),[('morning',30),('evening',70),('night',5),('all_off',0)])
        groups=LightGroups(self.lighting,'room')
        self.assertEqual(groups.scenes,SCENES);self.assertIsNot(groups.scenes,SCENES)
        self.assertEqual([s['id'] for s in groups.frame()['scenes']],['morning','evening','night','all_off'])
        self.assertEqual([s['id'] for s in summarize('room',{})['scenes']],['morning','evening','night','all_off'])
        for name in SCENES:self.assertTrue(valid_request('scene',name));self.assertTrue(groups.valid('scene',name))
        for name in FAMILY:
            if name not in SCENES:self.assertFalse(valid_request('scene',name));self.assertFalse(groups.valid('scene',name))
    def test_the_default_levels_are_what_is_sent(self):
        groups=LightGroups(self.lighting,'room',ROOM);groups.confirmation_seconds=.3
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
        for name,level in (('morning',30),('evening',70),('night',5)):
            self.home.calls.clear()
            self.assertEqual(groups.handle('test-tablet',str(uuid.uuid4()),'scene',name),{'execution':'state-confirmed'})
            self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':level})])
        self.home.calls.clear()
        self.assertEqual(groups.handle('test-tablet',str(uuid.uuid4()),'scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
    def test_another_gateways_set_does_not_reach_this_one(self):
        other=LightGroups(self.lighting,'other',ROOM,{'night':40,'dark':0})
        groups=LightGroups(self.lighting,'room',ROOM);groups.confirmation_seconds=.3
        self.assertEqual(other.scenes,{'night':40,'dark':0});self.assertEqual(groups.scenes,SCENES)
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128)
        groups.handle('test-tablet',str(uuid.uuid4()),'scene','night')
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':5})])
        self.assertEqual(SCENES,{'morning':30,'evening':70,'night':5,'all_off':0})

class SceneSetValueTests(unittest.TestCase):
    def test_the_option_is_names_and_levels_in_the_order_given(self):
        self.assertEqual(list(parse_scenes(FAMILY_TEXT).items()),list(FAMILY.items()))
        self.assertEqual(parse_scenes('a=0'),{'a':0});self.assertEqual(parse_scenes('a=100,b=1,c=99'),{'a':100,'b':1,'c':99})
        self.assertEqual(len(parse_scenes(','.join('s%d=%d'%(n,n) for n in range(8)))),8)
        self.assertEqual(parse_scenes('a'*24+'=5'),{'a'*24:5})        # the longest name a tablet takes
        self.assertEqual(parse_scenes('morning=30,evening=70,night=5,all_off=0'),SCENES)
    def test_anything_else_is_refused(self):
        bad=['','movie','movie=','=25','movie=25,',',movie=25','movie=25,,bright=100','Movie=25','movie=101','movie=-1','movie=025','movie=00',
             'movie=2.5','movie=25 ',' movie=25','movie= 25','movie=25, bright=100','movie=25,movie=30','movie=25,movie=25','movie=+5','movie=1e1',
             'movie=0x10','1movie=5','_movie=5','mo-vie=5','mo vie=5','movie=25;bright=100','movie=25\n','movie=25\nbright=100','movie==25',
             'movie=25=30','movie:25','a'*25+'=5',','.join('s%d=%d'%(n,n) for n in range(9)),'movie=twenty','movie=٢٥','all',None,25,['movie=25'],{'movie':25}]
        for text in bad:
            with self.assertRaises(ValueError,msg=repr(text)):parse_scenes(text)
    def test_a_set_handed_over_directly_is_checked_the_same_way(self):
        self.assertEqual(valid_scenes(FAMILY),FAMILY);self.assertIsNot(valid_scenes(FAMILY),FAMILY)
        for bad in ({},{'a':True},{'a':False},{'a':30.0},{'a':'30'},{'a':None},{'a':-1},{'a':101},{'A':1},{'a-b':1},{'':1},{1:1},{'a'*25:1},
                    {'s%d'%n:n for n in range(9)},[('a',1)],'a=1'):
            with self.assertRaises(ValueError,msg=repr(bad)):valid_scenes(bad)
            with self.assertRaises(ValueError,msg=repr(bad)):LightGroups(type('L',(),{'adapter':type('A',(),{'bindings':{}})(),'actions':None})(),'room',None,bad)
        with self.assertRaises(ValueError):valid_scenes(None)                              # to LightGroups, None is "no set of its own"

class OwnSceneTests(unittest.TestCase):
    """A gateway with its own set: those scenes and no others, each ONE request for the room."""
    entity=ROOM
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=FakeHome()
        self.lighting=Lighting(CONFIG,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'familyroom',self.entity,FAMILY);self.groups.confirmation_seconds=.3
        self.second=self.lighting.adapter.second;self.second.seconds=.3
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def ask(self,name,event=None,noted=False):
        event=event or str(uuid.uuid4())
        if noted:self.second.received(event)
        try:
            with contextlib.redirect_stdout(io.StringIO()):return self.groups.handle('test-tablet',event,'scene',name)
        finally:self.second.finished(event)
    def both_on(self):
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def active(self):return [s['id'] for s in self.groups.frame()['scenes'] if s['active']]
    def test_its_scenes_are_what_a_tablet_is_shown_in_its_order(self):
        frame=self.groups.frame()
        self.assertEqual([(s['id'],s['available'],s['active']) for s in frame['scenes']],[(name,True,False) for name in FAMILY])
        self.assertEqual(set(frame['scenes'][0]),{'id','available','active'})
        self.assertEqual(frame['groups'][0]['tones'],list(TONES))             # nothing else about the room row changes
        self.assertNotIn('25',json.dumps(frame['scenes']));self.assertNotIn('light.',json.dumps(frame))   # what a scene sets stays here
    def test_each_scene_is_one_request_to_the_room_at_its_level_and_no_tone(self):
        for name,level in (('movie',25),('game_day',80),('bright',100)):
            self.home.calls.clear()
            self.assertEqual(self.ask(name),{'execution':'state-confirmed'},name)
            self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':level})],name)
            self.assertEqual(self.active(),[name])
        self.assertEqual(self.home.lamps[A]['attributes']['color_temp_kelvin'],2700)          # the lamp's tone was left alone
        self.home.calls.clear()
        self.assertEqual(self.ask('all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})]);self.assertEqual(self.active(),['all_off'])
    def test_a_scene_outside_its_set_is_refused_and_nothing_is_sent(self):
        for name in ('morning','evening','night','party','MOVIE','movie ',25,None,['movie']):
            self.assertFalse(self.groups.valid('scene',name),name)
            with self.assertRaises(ValueError,msg=repr(name)):self.ask(name)
        self.assertEqual(self.home.calls,[])
        self.assertEqual(self.lighting.actions.db.execute('SELECT COUNT(*) FROM actions').fetchone()[0],0)      # and nothing was recorded
        self.assertTrue(self.groups.valid('scene','movie'));self.assertTrue(self.groups.valid('level',30));self.assertTrue(self.groups.valid('tone','warm'))
    def test_the_rules_for_a_scene(self):
        # A lamp off at the wall is skipped and the other takes the scene; never per lamp when the
        # room entity is missing.
        self.home.lamps[B]=ha('unavailable')
        self.assertEqual(self.ask('movie'),{'execution':'state-confirmed'});self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A])
        self.assertTrue(any(s['available'] for s in self.groups.frame()['scenes']))
        self.home.calls.clear()
        self.home.lamps[B]=ha('off');self.home.room='unavailable'
        self.assertEqual(self.ask('movie'),{'execution':'not-sent'});self.assertEqual(self.home.calls,[])
        # Off for a room in which one lamp is already off goes to the lamp that is lit.
        self.home.room='on'
        self.assertEqual(self.ask('all_off'),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('turn_off',{'entity_id':A})])
    def test_the_ledger_never_repeats_a_scene(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.ask('movie',event),{'execution':'state-confirmed'})
        self.assertEqual(self.ask('movie',event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),1)
        with self.assertRaises(ValueError):self.ask('bright',event)                      # same id, another scene
    def test_one_bounded_second_attempt_at_the_same_level_and_never_a_third(self):
        self.home=DeafHome(1);self.lighting.adapter.request=self.home.request;self.both_on()
        self.assertEqual(self.ask('movie',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':25})]*2)
        self.home=DeafHome(99);self.lighting.adapter.request=self.home.request;self.both_on()
        self.assertEqual(self.ask('bright',noted=True),{'execution':'unknown','attempts':2})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':100})]*2)
        # Switched off, or not noted on arrival: sent exactly once.
        self.home=DeafHome(99);self.lighting.adapter.request=self.home.request;self.both_on()
        self.assertEqual(self.ask('game_day'),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_a_name_from_the_default_set_means_this_gateways_level(self):
        groups=LightGroups(self.lighting,'room',ROOM,{'night':40,'dark':0});groups.confirmation_seconds=.3
        self.assertEqual(groups.handle('test-tablet',str(uuid.uuid4()),'scene','night'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':40})])
        self.assertEqual([s['id'] for s in groups.frame()['scenes'] if s['active']],['night'])
        lamp={'available':True,'on':True,'level':40,'kelvin':None,'rgb':None}
        self.assertTrue(matches(lamp,'scene','night',{'night':40}));self.assertFalse(matches(lamp,'scene','night'))

class OwnSceneLampByLampTests(unittest.TestCase):
    """Without a room entity a scene is one request per lamp, as it was, at this gateway's level."""
    def test_each_lamp_gets_its_one_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=FakeHome();lighting=Lighting(CONFIG,Path(tmp)/'ledger.db');lighting.adapter.request=home.request
            try:
                groups=LightGroups(lighting,'familyroom',None,FAMILY);groups.confirmation_seconds=.3
                self.assertEqual(groups.handle('test-tablet',str(uuid.uuid4()),'scene','movie'),{'execution':'state-confirmed'})
                self.assertEqual(home.calls,[('turn_on',{'entity_id':A,'brightness_pct':25}),('turn_on',{'entity_id':B,'brightness_pct':25})])
            finally:lighting.close()

class LiveOwnSceneTests(unittest.IsolatedAsyncioTestCase):
    """Over the real TLS transport: a tablet is shown this gateway's scenes and may ask only for those."""
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.home=FakeHome();self.lighting=Lighting(CONFIG,self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'room',ROOM,FAMILY);self.groups.confirmation_seconds=.3
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
    async def capable(self,r,w,actions=R):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting')
        frame=await self.gateway.read(r);self.assertEqual(frame['type'],'light_groups');return frame
    def ask(self,name):return {'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'room','kind':'scene','value':name}
    async def test_a_tablet_is_shown_this_gateways_scenes(self):
        r,w=await self.connection();frame=await self.capable(r,w)
        self.assertEqual([(s['id'],s['available'],s['active']) for s in frame['scenes']],[(name,True,False) for name in FAMILY])
        self.assertEqual(set(frame),{'v','type','groups','scenes'});await hang_up(w)
    async def test_a_scene_is_received_then_one_room_request_then_confirmed_then_shown(self):
        r,w=await self.connection();await self.capable(r,w)
        request=self.ask('movie');await self.gateway.write(w,request)
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'ack','event_id':request['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed'})
        frame=await self.gateway.read(r);self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['movie'])
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':25})]);await hang_up(w)
    async def test_a_scene_outside_the_set_ends_the_session_and_sends_nothing(self):
        for name in ('night','morning','evening','party',25):
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,self.ask(name))
            self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
        self.assertEqual(self.home.calls,[])
    async def test_qt_client_is_shown_and_can_ask_for_one_of_them(self):
        events=await self.probe(2000,'room:scene=movie')
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':25})])
        views=[e for e in events if e.get('event')=='room_view']
        self.assertEqual([s['id'] for s in views[0]['scenes']],list(FAMILY))
        scenes={s['id']:s for s in views[-1]['scenes']}
        self.assertEqual((scenes['movie']['active'],scenes['movie']['outcome']),(True,'confirmed'));self.assertFalse(scenes['bright']['active'])
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_client_cannot_ask_for_a_scene_this_gateway_does_not_have(self):
        events=await self.probe(1500,'room:scene=night')
        self.assertEqual(self.home.calls,[]);self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))

# ---- the opt-in TV keys ----------------------------------------------------------------------
class DefaultKeyTests(unittest.TestCase):
    """A gateway that did not opt in: the list, what is offered and every refusal are as they were."""
    def test_the_fixed_list_is_the_twenty_it_was(self):
        self.assertEqual(list(KEYS),FIXED);self.assertFalse(set(EXTRA_KEYS)&set(KEYS))
    def test_an_opt_in_key_cannot_be_configured(self):
        for name in EXTRA:
            with self.assertRaises(ValueError,msg=name):Tv(config(keys=['up',name]),FakeTv()).close()
            with self.assertRaises(ValueError,msg=name):Tv(config(keys=[name]),FakeTv()).close()
    def test_it_is_not_offered_not_queued_and_not_sent(self):
        fake=FakeTv();tv=Tv(config(),fake);self.addCleanup(tv.close);tv.state=dict(fake.state)
        self.assertEqual(tv.keys,CONFIG_KEYS);self.assertFalse(set(EXTRA)&set(tv.row()['keys']))
        with contextlib.redirect_stdout(io.StringIO()):
            for name in EXTRA:self.assertFalse(tv.submit('test-tablet',None,str(uuid.uuid4()),name),name)
        self.assertEqual(len(tv.queue),0);self.assertEqual(fake.sent,[])
    def test_the_real_adapter_has_no_request_for_one(self):
        ha_server=http.server.HTTPServer(('127.0.0.1',0),Handler);ha_server.calls=[];ha_server.post_code=200;ha_server.state=(200,{})
        threading.Thread(target=ha_server.serve_forever,daemon=True).start()
        self.addCleanup(ha_server.server_close);self.addCleanup(ha_server.shutdown)
        adapter=HomeAssistantTv('http://127.0.0.1:%d'%ha_server.server_port,'secret','media_player.test','remote.test',True)
        self.assertEqual(list(adapter.keys),FIXED)
        for name in EXTRA:
            with self.assertRaises(KeyError,msg=name):adapter.send(name)
        self.assertEqual(ha_server.calls,[])
CONFIG_KEYS=list(config()['tv']['keys'])

class OptInKeyTests(unittest.TestCase):
    def test_the_three_keys_are_one_remote_code_each(self):
        # UNTRIED on any TV. This pins what the table says, not what a TV does with it.
        self.assertEqual({k:EXTRA_KEYS[k] for k in EXTRA},{'rewind':('remote','send_command',{'command':['KEY_REWIND']}),
                                     'fast_forward':('remote','send_command',{'command':['KEY_FF']}),
                                     'play_pause':('remote','send_command',{'command':['KEY_PLAY_BACK']})})
        self.assertEqual(set(EXTRA_KEYS),set(EXTRA)|set(APP_KEYS))
        for name in EXTRA_KEYS:self.assertRegex(name,'^[a-z][a-z0-9_]{0,23}$')          # a name a tablet takes
        for name in EXTRA:
            for group in (tv_module.EXPECT,tv_module.ONLY_WHEN_OFF,tv_module.ONLY_WHEN_ON,tv_module.SLOW,tv_module.TOGGLES,tv_module.NEEDS_MUTE_STATE):self.assertNotIn(name,group)
    def test_each_app_key_opens_one_app_by_its_tizen_id(self):
        self.assertEqual(APP_KEYS,('app_hulu','app_netflix','app_prime','app_hbo','app_disney','app_plex','app_youtube'))
        ids=set()
        for key in APP_KEYS:
            domain,service,data=EXTRA_KEYS[key]
            self.assertEqual((domain,service,list(data)),('local','launch',['app']))
            self.assertRegex(data['app'],'^[0-9]{9,16}$');self.assertEqual(data['app'],tv_module.APPS[key][1]);ids.add(data['app'])
            self.assertIn(key,tv_module.ONLY_WHEN_ON)
            for group in (tv_module.EXPECT,tv_module.ONLY_WHEN_OFF,tv_module.SLOW,tv_module.TOGGLES,tv_module.NEEDS_MUTE_STATE):self.assertNotIn(key,group)
        self.assertEqual(len(ids),len(APP_KEYS))                                     # one app each
        self.assertEqual(parse_extra_keys(','.join(EXTRA+APP_KEYS)),EXTRA+APP_KEYS)
        for bad in ('app_max','app_','netflix','app_netflix,app_netflix','APP_NETFLIX'):
            with self.assertRaises(ValueError,msg=bad):parse_extra_keys(bad)
    def test_an_app_key_needs_the_tv_local_address(self):
        with self.assertRaises(ValueError):Tv(config(keys=CONFIG_KEYS+['app_netflix']),extra=('app_netflix',)).close()
        with self.assertRaises(ValueError):HomeAssistantTv('http://127.0.0.1:8123','t','media_player.a','remote.a',True,('app_netflix',))
        for bad in ({'host':'tv.local'},{'host':'300.1.1.1'},{'host':'10.0.0.5','port':1},{},'10.0.0.5',None):
            with self.assertRaises(ValueError,msg=repr(bad)):Tv(config(keys=CONFIG_KEYS+['app_netflix'],local_api=bad),extra=('app_netflix',)).close()
        Tv(config(keys=CONFIG_KEYS+['app_netflix'],local_api={'host':'10.0.0.5'}),extra=('app_netflix',)).close()
    def test_opted_in_and_listed_it_is_offered(self):
        fake=FakeTv();tv=Tv(config(keys=CONFIG_KEYS+list(EXTRA)),fake,extra=EXTRA);self.addCleanup(tv.close)
        self.assertEqual(tv.row()['keys'],[])                                         # nothing while the TV is not reported
        tv.state=dict(fake.state)
        self.assertEqual(tv.row()['keys'],[k for k in CONFIG_KEYS if k not in ('mute_on','mute_off')]+list(EXTRA))
    def test_the_option_and_the_configuration_must_agree(self):
        with self.assertRaises(ValueError):Tv(config(),FakeTv(),extra=EXTRA).close()                                     # opted in, not listed
        with self.assertRaises(ValueError):Tv(config(keys=['up','rewind']),FakeTv(),extra=('rewind','play_pause')).close()
        with self.assertRaises(ValueError):Tv(config(keys=['up','rewind','fast_forward']),FakeTv(),extra=('rewind',)).close()   # listed, not opted in
        Tv(config(keys=['up','rewind']),FakeTv(),extra=('rewind',)).close()
    def test_the_real_adapter_sends_exactly_its_one_request_for_each(self):
        ha_server=http.server.HTTPServer(('127.0.0.1',0),Handler);ha_server.calls=[];ha_server.post_code=200;ha_server.state=(200,{})
        threading.Thread(target=ha_server.serve_forever,daemon=True).start()
        self.addCleanup(ha_server.server_close);self.addCleanup(ha_server.shutdown)
        adapter=HomeAssistantTv('http://127.0.0.1:%d'%ha_server.server_port,'secret','media_player.test','remote.test',True,EXTRA)
        self.assertEqual(list(adapter.keys),FIXED+list(EXTRA))
        for name,code in (('rewind','KEY_REWIND'),('fast_forward','KEY_FF'),('play_pause','KEY_PLAY_BACK')):
            ha_server.calls.clear();adapter.send(name)
            self.assertEqual(ha_server.calls,[('POST','/api/services/remote/send_command',{'entity_id':'remote.test','command':[code]},'Bearer secret')],name)
        only=HomeAssistantTv('http://127.0.0.1:%d'%ha_server.server_port,'secret','media_player.test','remote.test',True,('rewind',))
        ha_server.calls.clear()
        with self.assertRaises(KeyError):only.send('play_pause')
        self.assertEqual(ha_server.calls,[])

class AppLaneTests(unittest.IsolatedAsyncioTestCase):
    """An app key opens its app only on a TV that reports on just before sending."""
    async def asyncSetUp(self):
        self.fake=FakeTv();self.results=[];self.rows=[]
        self.tv=Tv(config(keys=CONFIG_KEYS+['app_netflix','app_plex']),self.fake,interval=.05,expiry=.4,confirm=(.02,.02,.02),extra=('app_netflix','app_plex'))
        async def deliver(device,writer,action,outcome):self.results.append((action,outcome))
        async def changed():self.rows.append(self.tv.row())
        self.tv.deliver=deliver;self.tv.changed=changed
        await self.tv.refresh()
        self.lane=asyncio.create_task(self.tv.run());await asyncio.sleep(0)
    async def asyncTearDown(self):
        self.lane.cancel();await asyncio.gather(self.lane,*list(self.tv.followers),*list(self.tv.flights),return_exceptions=True);self.tv.close()
    def press(self,action,key):return self.tv.submit('test-tablet',object(),action,key)
    async def settle(self,count,timeout=3):
        for _ in range(int(timeout/.01)):
            if len(self.results)>=count:return
            await asyncio.sleep(.01)
        self.fail('only %r'%self.results)
    async def test_offered_like_any_opted_in_key(self):
        self.assertIn('app_netflix',self.tv.row()['keys']);self.assertIn('app_plex',self.tv.row()['keys'])
        self.assertFalse(self.press('a0','app_youtube'))                        # not opted in: refused
        self.assertEqual(self.fake.sent,[])
    async def test_sent_once_to_a_tv_that_is_on(self):
        self.assertTrue(self.press('a0','app_netflix'));await self.settle(1);await asyncio.sleep(.1)
        self.assertEqual(self.results,[('a0','sent')]);self.assertEqual(self.fake.sent,['app_netflix'])
    async def test_a_tv_that_is_off_or_unknown_is_not_sent_an_app(self):
        self.fake.state['power']=False;await self.tv.refresh()
        self.press('a0','app_netflix');await self.settle(1)
        self.fake.state['power']=None;await self.tv.refresh()
        self.press('a1','app_netflix');await self.settle(2)
        self.assertEqual(self.results,[('a0','unavailable'),('a1','unavailable')]);self.assertEqual(self.fake.sent,[])
    async def test_a_tv_that_went_off_since_the_last_poll_is_looked_at_again(self):
        self.fake.state['power']=False                                          # off now; the last poll said on
        self.press('a0','app_netflix');await self.settle(1)
        self.assertEqual(self.results,[('a0','unavailable')]);self.assertEqual(self.fake.sent,[])
        self.assertEqual(self.rows[-1]['power'],False)                         # and the tablet is shown it
    async def test_an_app_key_goes_alone_and_is_not_repeated(self):
        self.fake.delay=.1
        self.press('a0','up');self.press('a1','app_netflix');self.press('a2','down')
        await self.settle(3);await asyncio.sleep(.2)
        self.assertEqual(self.fake.sent,['up','app_netflix','down'])
        self.assertEqual(sorted(o for _,o in self.results),['sent','sent','sent'])

class LiveKeyTests(unittest.IsolatedAsyncioTestCase):
    """Over the real TLS transport, with a fake TV behind the gateway."""
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    extra=EXTRA
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        keys=CONFIG_KEYS+list(self.extra)
        self.fake=FakeTv();self.tv=Tv(config(keys=keys),self.fake,interval=.02,expiry=.5,confirm=(.05,.05,.05),extra=self.extra)
        self.gateway.tv=self.tv;self.tv.deliver=self.gateway.tv_result;self.tv.changed=self.gateway.broadcast_tv
        with contextlib.redirect_stdout(io.StringIO()):await self.tv.refresh()
        self.lane=asyncio.create_task(self.tv.run());self.poll=asyncio.create_task(server.poll_tv(self.gateway,.05))
    async def asyncTearDown(self):
        for task in (self.lane,self.poll):task.cancel()
        await asyncio.gather(self.lane,self.poll,*list(self.tv.followers),return_exceptions=True)
        self.tv.close();await test_transport.TransportTests.asyncTearDown(self)
    async def capable(self,r,w):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':['light-state-v1','tv-key-v1']})
        frame=await self.gateway.read(r);self.assertEqual(frame['type'],'tv');return frame['tvs']
    def press(self,name):return {'v':1,'type':'tv_key','action_id':str(uuid.uuid4()),'tv':'test_tv','key':name}
    async def test_the_keys_are_listed_and_each_is_sent_once(self):
        r,w=await self.connection();rows=await self.capable(r,w)
        self.assertEqual(rows[0]['keys'][-3:],list(EXTRA));self.assertEqual(set(rows[0]),{'id','available','power','muted','keys'})
        for name in EXTRA:
            press=self.press(name);await self.gateway.write(w,press)
            self.assertEqual(await self.gateway.read(r),{'v':1,'type':'tv_result','action_id':press['action_id'],'outcome':'sent'})
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')      # nothing followed
        self.assertEqual(self.fake.sent,list(EXTRA));await hang_up(w)
    async def test_a_raw_code_is_still_not_a_key(self):
        for name in ('KEY_REWIND','KEY_FF','stop','record'):
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,self.press(name));self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
        self.assertEqual(self.fake.sent,[])
    async def test_qt_client_is_offered_them_and_presses_each_once(self):
        events=await self.probe(2500,'tv:rewind,play_pause,fast_forward,stop')
        self.assertEqual([(e['key'],e['accepted']) for e in events if e.get('event')=='tv_press'],
                         [('rewind',True),('play_pause',True),('fast_forward',True),('stop',False)])
        self.assertEqual(self.fake.sent,['rewind','play_pause','fast_forward'])
        self.assertEqual([(e['key'],e['outcome']) for e in events if e.get('event')=='tv_result'],[('rewind','sent'),('play_pause','sent'),('fast_forward','sent')])
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))

class LiveDefaultKeyTests(LiveKeyTests):
    """The same gateway without the option: an opt-in key is not listed, and asking ends the session."""
    extra=()
    async def test_the_keys_are_listed_and_each_is_sent_once(self):
        r,w=await self.connection();rows=await self.capable(r,w)
        self.assertEqual(rows[0]['keys'],[k for k in CONFIG_KEYS if k not in ('mute_on','mute_off')]);await hang_up(w)
        for name in EXTRA:
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,self.press(name));self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
        self.assertEqual(self.fake.sent,[])
    async def test_qt_client_is_offered_them_and_presses_each_once(self):
        events=await self.probe(2000,'tv:rewind,up')
        self.assertEqual([(e['key'],e['accepted']) for e in events if e.get('event')=='tv_press'],[('rewind',False),('up',True)])
        self.assertEqual(self.fake.sent,['up'])

# ---- the start options -----------------------------------------------------------------------
class StartOptionTests(unittest.TestCase):
    def options(self,**given):return argparse.Namespace(**{'light_group':None,'light_scenes':None,'tv_config':None,'tv_extra_keys':None,**given})
    def test_absent_they_change_nothing(self):
        self.assertEqual(server.start_options(self.options()),(None,()))
        self.assertEqual(server.start_options(self.options(light_group='bedroom',tv_config='/x')),(None,()))
        self.assertEqual(server.start_options(argparse.Namespace()),(None,()))             # a caller from before they existed
    def test_given_they_are_read_strictly(self):
        scenes,extra=server.start_options(self.options(light_group='familyroom',light_scenes=FAMILY_TEXT,tv_config='/x',tv_extra_keys='rewind,fast_forward,play_pause'))
        self.assertEqual((list(scenes.items()),extra),(list(FAMILY.items()),EXTRA))
        for bad in (dict(light_scenes=FAMILY_TEXT),dict(light_scenes=FAMILY_TEXT,light_group=''),dict(light_group='r',light_scenes=''),
                    dict(light_group='r',light_scenes='movie=101'),dict(light_group='r',light_scenes='movie=25,movie=30'),dict(light_group='r',light_scenes='movie'),
                    dict(tv_extra_keys='rewind'),dict(tv_config='/x',tv_extra_keys=''),dict(tv_config='/x',tv_extra_keys='stop'),
                    dict(tv_config='/x',tv_extra_keys='rewind,rewind'),dict(tv_config='/x',tv_extra_keys='up')):
            with self.assertRaises(ValueError,msg=repr(bad)):server.start_options(self.options(**bad))
    def test_a_bad_value_stops_the_gateway_before_it_reads_or_creates_anything(self):
        with tempfile.TemporaryDirectory() as tmp:
            ledger=Path(tmp)/'ledger.db'
            args=argparse.Namespace(interface=str(Path(tmp)/'absent.json'),credentials=str(Path(tmp)/'absent'),cert='c',key='k',rupertlife_config=None,rupertlife_cache=None,
                                    home_assistant_config=str(Path(tmp)/'absent'),light_ledger=str(ledger),light_group='familyroom',light_group_entity=None,
                                    light_scenes='movie=250',tv_config=None,tv_extra_keys=None,light_min_interval=0.0,light_second_attempt='on',bind='127.0.0.1',bind_interface=None,port=0)
            with self.assertRaisesRegex(ValueError,'^--light-scenes: '):asyncio.run(server.run(args))        # not a missing-file error
            args.light_scenes=None;args.tv_config=str(Path(tmp)/'absent');args.tv_extra_keys='stop'
            with self.assertRaisesRegex(ValueError,'^--tv-extra-keys: '):asyncio.run(server.run(args))
            self.assertEqual(os.listdir(tmp),[])
    def test_the_command_line_knows_both_and_refuses_a_bad_value_with_one_line(self):
        text=subprocess.run([sys.executable,'server.py','--help'],cwd=HERE,capture_output=True,text=True,check=True).stdout
        self.assertIn('--light-scenes',text);self.assertIn('--tv-extra-keys',text)
        # refresh_gateway.sh looks for each option the gateway runs with, spelled like this.
        source=Path(HERE,'server.py').read_text()
        self.assertIn("'--light-scenes'",source);self.assertIn("'--tv-extra-keys'",source)
        for options,word in ((('--light-group','r','--light-scenes','movie=25,movie=30'),'--light-scenes: a scene is named twice'),
                             (('--light-group','r','--light-scenes','movie=101'),'--light-scenes: '),
                             (('--light-group','r','--light-scenes','Movie=25'),'--light-scenes: '),
                             (('--light-group','r','--light-scenes',''),'--light-scenes: '),
                             (('--light-scenes',FAMILY_TEXT),'--light-scenes needs --light-group'),
                             (('--tv-config','t','--tv-extra-keys','stop'),'--tv-extra-keys: not one of rewind, fast_forward, play_pause'),
                             (('--tv-config','t','--tv-extra-keys','rewind,rewind'),'--tv-extra-keys: a key is named twice'),
                             (('--tv-extra-keys','rewind'),'--tv-extra-keys needs --tv-config')):
            bad=start(*options)
            self.assertEqual(bad.returncode,2,options);self.assertIn(word,bad.stderr,options)
            self.assertNotIn('Traceback',bad.stderr,options);self.assertEqual(bad.stdout,'',options)
        # Good values get past the check: what stops this start is the placeholder file.
        good=start('--light-group','r','--light-scenes',FAMILY_TEXT,'--tv-config','t','--tv-extra-keys','rewind')
        self.assertNotEqual(good.returncode,0);self.assertIn('FileNotFoundError',good.stderr);self.assertNotIn('--light-scenes:',good.stderr)

class FakeHomeAssistant(http.server.BaseHTTPRequestHandler):
    """Home Assistant's REST API for two lamps, the light that is both, and one TV."""
    def log_message(self,*args):pass
    def reply(self,code,body):
        raw=json.dumps(body).encode();self.send_response(code);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        entity=self.path.rsplit('/',1)[1];home=self.server.home
        if self.headers.get('Authorization')!='Bearer t' or not self.path.startswith('/api/states/'):return self.reply(401,{})
        if entity=='media_player.test':return self.reply(200,{'entity_id':entity,'state':'on','attributes':{}})
        try:self.reply(200,home.request('/api/states/'+entity))
        except Exception:self.reply(404,{})
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.posts.append((self.path,body))
        if self.path.startswith('/api/services/light/'):self.server.home.request(self.path,body)
        self.reply(200,[])

class RealStartTests(unittest.IsolatedAsyncioTestCase):
    """server.py as its own process, started the way a second room's service starts it, against
    a fake Home Assistant on loopback: the options reach the scene set and the key list."""
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)           # a test CA, a server leaf and a token
        self.server.close();await self.server.wait_closed()            # this class runs the real server.py instead
        self.home=FakeHome()
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
        self.ha=http.server.ThreadingHTTPServer(('127.0.0.1',0),FakeHomeAssistant);self.ha.home=self.home;self.ha.posts=[]
        threading.Thread(target=self.ha.serve_forever,daemon=True).start()
        base='http://127.0.0.1:%d'%self.ha.server_port
        self.files={'devices.json':{'test-tablet':self.token},
                    'room.json':{'version':1,'title':'Second room','controls':[{'id':'status','type':'text','label':'Ready'}]},
                    'lights.json':{'base_url':base,'token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
                                   'bindings':{'familyroom_left':A,'familyroom_right':B},'labels':{'familyroom_left':'Left','familyroom_right':'Right'}},
                    'tv.json':{'base_url':base,'token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
                               'tv':{'id':'familyroom_tv','media_player':'media_player.test','remote':'remote.test','keys':['volume_up','volume_down','rewind','fast_forward','play_pause']}}}
        self.process=None
    async def asyncTearDown(self):
        if self.process is not None and self.process.returncode is None:
            self.process.terminate()
            try:await asyncio.wait_for(self.process.wait(),5)
            except asyncio.TimeoutError:self.process.kill();await self.process.wait()
        self.ha.shutdown();self.ha.server_close();self.tmp.cleanup()
    def write_files(self):
        for name,content in self.files.items():
            path=self.root/name;path.write_text(json.dumps(content));path.chmod(0o600)
    async def launch(self,*options):
        self.write_files()
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0));self.port=probe.getsockname()[1]
        self.process=await asyncio.create_subprocess_exec(sys.executable,'-u','server.py','--credentials',str(self.root/'devices.json'),'--interface',str(self.root/'room.json'),
            '--cert',str(self.cert),'--key',str(self.key),'--bind','127.0.0.1','--port',str(self.port),'--home-assistant-config',str(self.root/'lights.json'),
            '--light-ledger',str(self.root/'light-actions.sqlite3'),'--tv-config',str(self.root/'tv.json'),'--light-group','familyroom','--light-group-entity',ROOM,*options,
            cwd=HERE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
    async def listening(self):
        async def wait():
            while True:
                line=await self.process.stdout.readline()
                if not line:return False
                if b'gateway_listening' in line:return True
        return await asyncio.wait_for(wait(),20)
    async def session(self):
        """Connect as the tablet and read until the room, its scenes and the TV's keys are all in."""
        context=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',self.port,ssl=context,server_hostname='localhost')
        gateway=server.Gateway({'test-tablet':self.token},self.files['room.json'])            # only for its frame reader and writer
        await gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        await gateway.write(writer,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':T})
        seen={}
        async def collect():
            while not ('light_groups' in seen and seen['light_groups']['scenes'][0]['available'] and 'tv' in seen and seen['tv']['tvs'][0]['keys']):
                frame=await gateway.read(reader);seen[frame['type']]=frame
        await asyncio.wait_for(collect(),15)
        return gateway,reader,writer,seen
    async def until(self,gateway,reader,kind):
        async def find():
            while True:
                frame=await gateway.read(reader)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),15)
    async def test_a_second_rooms_gateway_serves_its_scenes_and_its_keys(self):
        await self.launch('--light-scenes',FAMILY_TEXT,'--tv-extra-keys','rewind,fast_forward,play_pause')
        self.assertTrue(await self.listening())
        gateway,reader,writer,seen=await self.session()
        self.assertEqual([s['id'] for s in seen['light_groups']['scenes']],list(FAMILY))
        self.assertEqual(seen['light_groups']['groups'][0]['id'],'familyroom')
        self.assertEqual([row['id'] for row in seen['lighting']['lights']],['familyroom_left','familyroom_right'])
        self.assertEqual(seen['tv']['tvs'][0]['id'],'familyroom_tv')
        self.assertEqual(seen['tv']['tvs'][0]['keys'],['volume_up','volume_down','rewind','fast_forward','play_pause'])
        self.ha.posts.clear()
        event=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'light_set','event_id':event,'group':'familyroom','kind':'scene','value':'movie'})
        result=await self.until(gateway,reader,'light_set_result')
        self.assertEqual((result['event_id'],result['execution']),(event,'state-confirmed'))
        self.assertEqual(self.ha.posts,[('/api/services/light/turn_on',{'entity_id':ROOM,'brightness_pct':25})])       # ONE request, to the room
        self.ha.posts.clear()
        action=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'tv_key','action_id':action,'tv':'familyroom_tv','key':'play_pause'})
        result=await self.until(gateway,reader,'tv_result')
        self.assertEqual((result['action_id'],result['outcome']),(action,'sent'))
        await asyncio.sleep(.3)
        self.assertEqual(self.ha.posts,[('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_PLAY_BACK']})])   # once
        await hang_up(writer)
    async def test_without_the_options_it_is_the_gateway_it_was(self):
        self.files['tv.json']['tv']['keys']=['volume_up','volume_down']
        await self.launch();self.assertTrue(await self.listening())
        gateway,reader,writer,seen=await self.session()
        self.assertEqual([s['id'] for s in seen['light_groups']['scenes']],['morning','evening','night','all_off'])
        self.assertEqual(seen['tv']['tvs'][0]['keys'],['volume_up','volume_down'])
        self.ha.posts.clear()
        await gateway.write(writer,{'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'familyroom','kind':'scene','value':'movie'})
        self.assertEqual(await asyncio.wait_for(reader.read(),5),b'')                # not a scene here: the session ends
        self.assertEqual(self.ha.posts,[]);await hang_up(writer)
    async def test_a_configuration_that_lists_an_opt_in_key_does_not_start_without_the_option(self):
        await self.launch()                                                         # tv.json lists the three; the option is absent
        _,err=await asyncio.wait_for(self.process.communicate(),20)
        self.assertNotEqual(self.process.returncode,0);self.assertIn(b'TV keys',err);self.assertEqual(self.ha.posts,[])
    async def test_an_opt_in_key_the_configuration_does_not_list_does_not_start(self):
        self.files['tv.json']['tv']['keys']=['volume_up','rewind']
        await self.launch('--tv-extra-keys','rewind,play_pause')
        _,err=await asyncio.wait_for(self.process.communicate(),20)
        self.assertNotEqual(self.process.returncode,0);self.assertIn(b'TV extra keys',err);self.assertEqual(self.ha.posts,[])

if __name__=='__main__':unittest.main()
