"""A third light in a room (a wall dimmer) beside the room's lamp group (--light-group-members).

The gateway may bind one to three lights. The lamp group (level, tone, scenes, room power) is
every light only while there are at most two; with three it is the lights that the option
names, and the third light keeps only its own on/off. Every test here is local: a fake Home
Assistant and the real TLS transport on loopback with a Python client. Nothing here says
anything about a real lamp or dimmer, and the Qt client is not run against three rows here: a
runtime that takes three is a separate change, and a probe built before it ends the session.
"""
import argparse,asyncio,contextlib,io,json,os,sys,tempfile,unittest,uuid
from pathlib import Path
import server,test_transport
from lighting import Lighting
from light_actions import HomeAssistantLights
from light_groups import LightGroups,group_lamps,parse_members
from test_light_groups import A,B,ROOM,CONFIG,FakeHome,ha,hang_up
from test_light_second_attempt import DeafHome
import test_room_options
from test_room_options import FAMILY,FAMILY_TEXT,start,R

W='light.test_wall'
THREE={**CONFIG,'bindings':{'lamp_a':A,'lamp_b':B,'wall':W},'labels':{'lamp_a':'A','lamp_b':'B','wall':'Wall'}}
LAMPS=('lamp_a','lamp_b')

class Home(FakeHome):
    """FakeHome with a dimmer beside the two lamps. ROOM is still only the two lamps. Every
    entity read is written down, so a test can tell that the dimmer was never looked at."""
    def __init__(self):
        super().__init__();self.lamps[W]=ha('on',brightness=64);self.reads=[]
    def request(self,path,payload=None,timeout=5):
        if payload is None:self.reads.append(path.rsplit('/',1)[1])
        return super().request(path,payload,timeout)
class DeafThree(DeafHome):
    def __init__(self,deaf=1):
        super().__init__(deaf);self.lamps[W]=ha('off');self.reads=[]
    def request(self,path,payload=None,timeout=5):
        if payload is None:self.reads.append(path.rsplit('/',1)[1])
        return super().request(path,payload,timeout)

def quiet(fn,*args):
    with contextlib.redirect_stdout(io.StringIO()):return fn(*args)

# ---- the adapter --------------------------------------------------------------------------------
class AdapterLimitTests(unittest.TestCase):
    def adapter(self,bindings):return HomeAssistantLights('http://127.0.0.1:1','t',bindings,True)
    def test_one_to_three_lights(self):
        for n in (1,2,3):
            bindings={'l%d'%i:'light.l%d'%i for i in range(n)}
            self.assertEqual(self.adapter(bindings).bindings,bindings)
        for n in (0,4,5):
            with self.assertRaisesRegex(ValueError,'one-room bindings'):self.adapter({'l%d'%i:'light.l%d'%i for i in range(n)})
    def test_every_other_binding_check_is_kept(self):
        for bad,why in (({'a':A,'b':B,'c':A},'duplicate light'),({'a':A,'b':B,'C':W},'light binding'),({'a':A,'b':B,'c':'switch.wall'},'light binding'),
                        ({'a':A,'b':B,'c':'light.Wall'},'light binding'),({'a':A,'b':B,'1c':W},'light binding')):
            with self.assertRaisesRegex(ValueError,why,msg=bad):self.adapter(bad)
        for bad in (None,[('a',A)],'a'):
            with self.assertRaisesRegex(ValueError,'one-room bindings'):self.adapter(bad)
    def test_the_lighting_configuration_takes_three_with_three_labels(self):
        with tempfile.TemporaryDirectory() as tmp:
            lighting=Lighting(THREE,Path(tmp)/'ledger.db');lighting.close()
            with self.assertRaisesRegex(ValueError,'light labels'):Lighting({**THREE,'labels':CONFIG['labels']},Path(tmp)/'other.db')
    def test_labels_count_utf16_units_as_the_tablet_does(self):
        first=next(iter(THREE['labels']))
        with tempfile.TemporaryDirectory() as tmp:
            Lighting({**THREE,'labels':{**THREE['labels'],first:'\U0001f4a1'*40}},Path(tmp)/'ledger.db').close()
            for bad in ('\U0001f4a1'*41,'x'*81,'','\ud800'):
                with self.assertRaises(ValueError,msg=len(bad)):Lighting({**THREE,'labels':{**THREE['labels'],first:bad}},Path(tmp)/'other.db')

# ---- the option ---------------------------------------------------------------------------------
class MemberValueTests(unittest.TestCase):
    def test_the_option_is_control_ids_in_the_order_given(self):
        self.assertEqual(parse_members('lamp_a,lamp_b'),LAMPS);self.assertEqual(parse_members('lamp_b,lamp_a'),('lamp_b','lamp_a'))
        self.assertEqual(parse_members('familyroom_left'),('familyroom_left',));self.assertEqual(parse_members('a-b,c'),('a-b','c'))
        self.assertEqual(parse_members('a'*32),('a'*32,))
    def test_anything_else_is_refused(self):
        bad=['','lamp_a,','lamp_a,,lamp_b',',lamp_a','lamp_a,lamp_a','Lamp_a','lamp_a, lamp_b',' lamp_a','lamp_a ','lamp_a;lamp_b','lamp_a\n','lamp_a\nlamp_b',
             '1lamp','_lamp','-lamp','light.test_a','lamp.a','a'*33,'lamp_a,lamp_b,lamp_a',None,7,['lamp_a'],('lamp_a',)]
        for text in bad:
            with self.assertRaises(ValueError,msg=repr(text)):parse_members(text)
    def test_the_group_against_the_configuration(self):
        two=CONFIG['bindings'];three=THREE['bindings']
        self.assertEqual(group_lamps(two),two);self.assertIsNot(group_lamps(two),two)        # absent: every light, as before
        self.assertEqual(group_lamps(two,LAMPS),two);self.assertEqual(group_lamps(two,('lamp_b',)),{'lamp_b':B})
        self.assertEqual(group_lamps(three,LAMPS),two);self.assertEqual(list(group_lamps(three,('lamp_b','lamp_a'))),['lamp_a','lamp_b'])   # the configuration's order
        self.assertEqual(group_lamps(three,('lamp_a','lamp_b','wall')),three)               # named, all three is allowed
        with self.assertRaisesRegex(ValueError,'three lights needs --light-group-members'):group_lamps(three)
        for members in ((),[],('lamp_a','lamp_a'),('lamp_a','lamp_c'),('wall','other'),('lamp_a',None),'lamp_a,lamp_b','lamp_a',{'lamp_a':1},(['lamp_a'],)):
            with self.assertRaises(ValueError,msg=repr(members)):group_lamps(three,members)
        with self.assertRaises(ValueError):group_lamps(None,LAMPS)

class StartMemberTests(unittest.TestCase):
    def options(self,**given):return argparse.Namespace(**{'light_group':None,'light_group_members':None,**given})
    def test_absent_it_changes_nothing(self):
        self.assertIsNone(server.start_members(self.options()));self.assertIsNone(server.start_members(self.options(light_group='bedroom')))
        self.assertIsNone(server.start_members(argparse.Namespace()))                       # a caller from before it existed
        self.assertEqual(server.start_options(argparse.Namespace()),(None,()))
    def test_given_it_is_read_strictly(self):
        self.assertEqual(server.start_members(self.options(light_group='familyroom',light_group_members='lamp_a,lamp_b')),LAMPS)
        for bad in (dict(light_group_members='lamp_a'),dict(light_group='',light_group_members='lamp_a'),dict(light_group='r',light_group_members=''),
                    dict(light_group='r',light_group_members='lamp_a,lamp_a'),dict(light_group='r',light_group_members='lamp_a, lamp_b'),dict(light_group='r',light_group_members='Lamp')):
            with self.assertRaises(ValueError,msg=repr(bad)):server.start_members(self.options(**bad))
    def args(self,tmp,config,**given):
        path=Path(tmp)/'lights.json';path.write_text(json.dumps(config));path.chmod(0o600)
        return argparse.Namespace(**{'interface':str(Path(__file__).with_name('examples')/'rupertlife-startup.json'),'credentials':str(Path(tmp)/'absent'),'cert':'c','key':'k',
            'rupertlife_config':None,'rupertlife_cache':None,'home_assistant_config':str(path),'light_ledger':str(Path(tmp)/'ledger.db'),'light_group':'familyroom',
            'light_group_entity':ROOM,'light_group_members':None,'light_scenes':None,'tv_config':None,'tv_extra_keys':None,'light_min_interval':0.0,
            'light_second_attempt':'on','bind':'127.0.0.1','bind_interface':None,'port':0,**given})
    def test_three_lights_without_the_group_named_stop_before_the_ledger_is_opened(self):
        for members,why in ((None,'three lights needs --light-group-members'),('lamp_a,lamp_c','not a light of the lighting configuration'),('lamp_a,lamp_x','not a light')):
            with tempfile.TemporaryDirectory() as tmp:
                with self.assertRaisesRegex(ValueError,'^--light-group-members: .*'+why):asyncio.run(server.run(self.args(tmp,THREE,light_group_members=members)))
                self.assertEqual(sorted(os.listdir(tmp)),['lights.json'])                    # no ledger
    def test_a_good_group_gets_past_the_check(self):
        # What stops these starts is the absent credential file, after the lighting adapter was built.
        for config,members in ((THREE,'lamp_a,lamp_b'),(CONFIG,None),(CONFIG,'lamp_a,lamp_b'),(THREE,None)):
            with tempfile.TemporaryDirectory() as tmp:
                args=self.args(tmp,config,light_group_members=members)
                if config is THREE and members is None:args.light_group=None;args.light_group_entity=None     # three lights, no group: nothing to name
                with self.assertRaises(FileNotFoundError):asyncio.run(server.run(args))
                self.assertIn('ledger.db',os.listdir(tmp))
    def test_the_command_line_knows_it_and_refuses_a_bad_value_with_one_line(self):
        here=os.path.dirname(os.path.abspath(server.__file__))
        import subprocess
        self.assertIn('--light-group-members',subprocess.run([sys.executable,'server.py','--help'],cwd=here,capture_output=True,text=True,check=True).stdout)
        self.assertIn("'--light-group-members'",Path(here,'server.py').read_text())        # as refresh_gateway.sh and the room installer look for it
        for options,word in ((('--light-group','r','--light-group-members','lamp_a,lamp_a'),'--light-group-members: a light is named twice'),
                             (('--light-group','r','--light-group-members','lamp_a,'),'--light-group-members: '),
                             (('--light-group','r','--light-group-members',''),'--light-group-members: '),
                             (('--light-group-members','lamp_a'),'--light-group-members needs --light-group')):
            bad=start(*options)
            self.assertEqual(bad.returncode,2,options);self.assertIn(word,bad.stderr,options);self.assertNotIn('Traceback',bad.stderr,options)
        good=start('--light-group','r','--light-group-members','lamp_a,lamp_b')
        self.assertNotEqual(good.returncode,0);self.assertIn('FileNotFoundError',good.stderr);self.assertNotIn('--light-group-members:',good.stderr)

# ---- the lamp group with a third light ----------------------------------------------------------
class DefaultGroupTests(unittest.TestCase):
    """Two lights and no option: the group is both, exactly as before, ledger key included."""
    def test_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=FakeHome();lighting=Lighting(CONFIG,Path(tmp)/'ledger.db');lighting.adapter.request=home.request
            try:
                plain=LightGroups(lighting,'room',ROOM);named=LightGroups(lighting,'room',ROOM,None,LAMPS)
                self.assertEqual(plain.lamps,CONFIG['bindings']);self.assertEqual(named.lamps,plain.lamps)
                self.assertEqual(plain.frame(),named.frame())
                event=str(uuid.uuid4());plain.confirmation_seconds=.3
                self.assertEqual(plain.handle('test-tablet',event,'level',40),{'execution':'state-confirmed'})
                stored=lighting.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(event,)).fetchone()[0]
                self.assertEqual(stored,json.dumps(['group','room','level',40,sorted([A,B])],separators=(',',':')))
                self.assertEqual(named.handle('test-tablet',event,'level',40),{'execution':'state-confirmed'})          # the same key: deduplicated
                self.assertEqual(home.calls,[('turn_on',{'entity_id':A,'brightness_pct':40})])
            finally:lighting.close()

class ThreeLightGroupTests(unittest.TestCase):
    entity=ROOM
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=Home()
        self.lighting=Lighting(THREE,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'familyroom',self.entity,FAMILY,LAMPS);self.groups.confirmation_seconds=.3
        self.second=self.lighting.adapter.second;self.second.seconds=.3
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def use(self,home):self.home=home;self.lighting.adapter.request=home.request
    def ask(self,kind,value,event=None,noted=False):
        event=event or str(uuid.uuid4())
        if noted:self.second.received(event)
        try:return quiet(self.groups.handle,'test-tablet',event,kind,value)
        finally:self.second.finished(event)
    def switch(self,value,event=None,noted=False):
        event=event or str(uuid.uuid4())
        if noted:self.second.received(event)
        try:return quiet(self.lighting.actions.handle,'test-tablet',event,'wall',value)
        finally:self.second.finished(event)
    def both_on(self):
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def untouched(self):
        self.assertNotIn(W,self.home.reads);self.assertFalse(any(p['entity_id']==W for _,p in self.home.calls))
    def test_three_lights_need_the_group_named(self):
        with self.assertRaisesRegex(ValueError,'needs --light-group-members'):LightGroups(self.lighting,'familyroom',ROOM)
        with self.assertRaisesRegex(ValueError,'needs --light-group-members'):LightGroups(self.lighting,'familyroom')
        for bad in (('lamp_a','lamp_x'),('lamp_a','lamp_a'),()):
            with self.assertRaises(ValueError,msg=bad):LightGroups(self.lighting,'familyroom',ROOM,None,bad)
        with self.assertRaisesRegex(ValueError,'room entity'):LightGroups(self.lighting,'familyroom',W,None,LAMPS)   # no bound light is ever the room
    def test_the_room_row_is_the_two_lamps_and_never_reads_the_dimmer(self):
        self.home.lamps[W]=ha('unavailable');frame=self.groups.frame()
        self.assertTrue(frame['groups'][0]['available']);self.assertTrue(all(s['available'] for s in frame['scenes']))
        self.home.lamps[A]=ha('on',brightness=64);self.home.lamps[B]=ha('on',brightness=64);self.home.lamps[W]=ha('off')
        frame=self.groups.frame();self.assertEqual((frame['groups'][0]['level'],frame['groups'][0]['all_on']),(25,True))
        self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['movie'])     # the dimmer being off makes no scene inactive
        self.untouched()
    def test_scene_level_tone_and_power_are_one_room_request_and_never_the_dimmer(self):
        self.both_on()
        for kind,value,call in (('scene','movie',('turn_on',{'entity_id':ROOM,'brightness_pct':25})),('level',60,('turn_on',{'entity_id':ROOM,'brightness_pct':60})),
                                ('tone','warm',('turn_on',{'entity_id':ROOM,'color_temp_kelvin':2700})),('power',False,('turn_off',{'entity_id':ROOM})),
                                ('power',True,('turn_on',{'entity_id':ROOM})),('scene','all_off',('turn_off',{'entity_id':ROOM}))):
            self.home.calls.clear()
            self.assertEqual(self.ask(kind,value),{'execution':'state-confirmed'},(kind,value))
            self.assertEqual(self.home.calls,[call],(kind,value))
        self.assertEqual(self.home.lamps[W],ha('on',brightness=64))
        self.untouched()
    def test_level_and_tone_with_one_lamp_lit_go_to_it_and_not_to_the_lit_dimmer(self):
        self.home.lamps[B]=ha('off')
        self.assertEqual(self.ask('level',40),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':40})]);self.untouched()
    def test_a_lit_dimmer_does_not_count_as_a_lit_lamp(self):
        for entity in (A,B):self.home.lamps[entity]=ha('off')
        self.assertEqual(self.ask('level',40),{'execution':'not-sent'});self.assertEqual(self.ask('tone','red'),{'execution':'not-sent'})
        self.assertEqual(self.home.calls,[]);self.untouched()
    def test_the_dimmer_unavailable_does_not_stop_a_scene(self):
        self.home.lamps[W]=ha('unavailable');self.both_on()
        self.assertEqual(self.ask('scene','bright'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':100})])
    def test_the_second_attempt_is_for_the_lamps_only(self):
        self.use(DeafThree(1));self.both_on()
        self.assertEqual(self.ask('scene','movie',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':25})]*2);self.untouched()
        self.use(DeafThree(99));self.both_on()
        self.assertEqual(self.ask('level',30,noted=True),{'execution':'unknown','attempts':2})
        self.assertEqual(len(self.home.calls),2);self.untouched()
    def test_the_ledger_key_is_the_lamps(self):
        self.both_on();event=str(uuid.uuid4())
        self.assertEqual(self.ask('scene','movie',event),{'execution':'state-confirmed'})
        stored=self.lighting.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(event,)).fetchone()[0]
        self.assertEqual(stored,json.dumps(['group','familyroom','scene','movie',sorted([A,B])],separators=(',',':')));self.assertNotIn(W,stored)
        sent=len(self.home.calls)
        self.assertEqual(self.ask('scene','movie',event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),sent)
        with self.assertRaisesRegex(ValueError,'conflicting event reuse'):self.switch(True,event)          # the same id for the dimmer's switch
        self.assertEqual(len(self.home.calls),sent)
    def test_the_dimmers_own_on_and_off(self):
        self.assertEqual(self.switch(False),{'execution':'state-confirmed','observed':False})
        self.assertEqual(self.switch(True),{'execution':'state-confirmed','observed':True})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':W}),('turn_on',{'entity_id':W})])
        self.assertEqual((self.home.lamps[A]['state'],self.home.lamps[B]['state']),('on','off'))                  # the lamps as they were
        states={row['id']:row for row in self.lighting.read_states()}
        self.assertEqual(list(states),['lamp_a','lamp_b','wall']);self.assertEqual((states['wall']['label'],states['wall']['on']),('Wall',True))
    def test_the_dimmers_one_second_attempt(self):
        self.lighting.adapter.confirmation_seconds=.3
        self.use(DeafThree(1))
        self.assertEqual(self.switch(True,noted=True),{'execution':'state-confirmed','observed':True,'attempts':2})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':W})]*2)
        self.use(DeafThree(99))
        self.assertEqual(self.switch(True,noted=True),{'execution':'unknown','observed':False,'attempts':2})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':W})]*2)
        self.use(DeafThree(99))
        self.assertEqual(self.switch(True),{'execution':'unknown','observed':False});self.assertEqual(len(self.home.calls),1)   # not noted: once

class ThreeLightsLampByLampTests(ThreeLightGroupTests):
    """No room entity: each LAMP gets its own request; the dimmer still none."""
    entity=None
    def test_scene_level_tone_and_power_are_one_room_request_and_never_the_dimmer(self):
        self.both_on()
        for kind,value in (('scene','movie'),('level',60),('tone','warm'),('scene','all_off')):
            self.home.calls.clear()
            self.assertEqual(self.ask(kind,value),{'execution':'state-confirmed'},(kind,value))
            self.assertEqual([p['entity_id'] for _,p in self.home.calls],[A,B],(kind,value))
        self.assertFalse(self.groups.valid('power',True))
        self.untouched()
    def test_the_room_row_is_the_two_lamps_and_never_reads_the_dimmer(self):
        self.home.lamps[W]=ha('unavailable')
        self.assertTrue(self.groups.frame()['groups'][0]['available']);self.untouched()
    def test_the_dimmer_unavailable_does_not_stop_a_scene(self):
        self.home.lamps[W]=ha('unavailable');self.both_on()
        self.assertEqual(self.ask('scene','bright'),{'execution':'state-confirmed'})
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[A,B])
    def test_the_second_attempt_is_for_the_lamps_only(self):
        self.use(DeafThree(1));self.both_on()
        self.assertEqual(self.ask('scene','movie',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[A,B,A]);self.untouched()      # B obeyed the first

# ---- over the real TLS transport ----------------------------------------------------------------
class LiveThreeLightTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.home=Home();self.lighting=Lighting(THREE,self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'familyroom',ROOM,FAMILY,LAMPS);self.groups.confirmation_seconds=.3
        self.lighting.adapter.confirmation_seconds=.3
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
    async def capable(self,r,w):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':R})
        lights=await self.gateway.read(r);self.assertEqual(lights['type'],'lighting')
        groups=await self.gateway.read(r);self.assertEqual(groups['type'],'light_groups');return lights,groups
    async def until(self,r,kind):
        async def find():
            while True:
                frame=await self.gateway.read(r)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),5)
    async def test_three_cells_one_group_and_each_does_only_its_own(self):
        r,w=await self.connection();lights,groups=await self.capable(r,w)
        self.assertEqual([(row['id'],row['label'],row['on']) for row in lights['lights']],[('lamp_a','A',True),('lamp_b','B',False),('wall','Wall',True)])
        self.assertEqual([g['id'] for g in groups['groups']],['familyroom']);self.assertNotIn('light.',json.dumps(groups))
        self.home.calls.clear()
        scene={'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'familyroom','kind':'scene','value':'all_off'}
        await self.gateway.write(w,scene)
        self.assertEqual((await self.until(r,'light_set_result'))['execution'],'state-confirmed')
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':A})])             # the one lit lamp; the lit dimmer left alone
        self.assertEqual(self.home.lamps[W]['state'],'on')
        while self.gateway.light_tasks:await asyncio.sleep(.01)     # the reread after the result has ended, so the lamps are as asked
        self.home.calls.clear()
        switch={'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'wall','value':False}
        await self.gateway.write(w,switch)
        result=await self.until(r,'action_result')
        self.assertEqual({k:result[k] for k in ('event_id','execution','observed')},{'event_id':switch['event_id'],'execution':'state-confirmed','observed':False})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':W})]);await hang_up(w)
    async def test_the_dimmer_is_busy_while_a_group_command_is_outstanding(self):
        r,w=await self.connection();await self.capable(r,w)
        self.home.ignore=True;self.groups.confirmation_seconds=1.5
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128)
        scene={'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'familyroom','kind':'scene','value':'movie'}
        await self.gateway.write(w,scene);self.assertEqual((await self.gateway.read(r))['outcome'],'received')
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'wall','value':False})
        await asyncio.wait_for(r.read(),5)                                             # one request at a time: the session ends
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertFalse(any(p['entity_id']==W for _,p in self.home.calls));await hang_up(w)
        # And the other way round: a dimmer switch outstanding, then a scene.
        self.home.ignore=True;self.lighting.adapter.confirmation_seconds=1.5;self.home.calls.clear()
        r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'wall','value':False})
        self.assertEqual((await self.gateway.read(r))['outcome'],'received')
        await self.gateway.write(w,scene|{'event_id':str(uuid.uuid4())})
        await asyncio.wait_for(r.read(),5)
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[W]);await hang_up(w)

class RealStartThreeLightTests(test_room_options.RealStartTests):
    """server.py as its own process with three lights, against a fake Home Assistant."""
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.home.lamps[W]=ha('on',brightness=64)
        self.files['lights.json']['bindings']['familyroom_wall']=W;self.files['lights.json']['labels']['familyroom_wall']='Wall'
    async def test_a_second_rooms_gateway_serves_its_scenes_and_its_keys(self):
        await self.launch('--light-group-members','familyroom_left,familyroom_right','--light-scenes',FAMILY_TEXT,'--tv-extra-keys','rewind,fast_forward,play_pause')
        self.assertTrue(await self.listening())
        gateway,reader,writer,seen=await self.session()
        self.assertEqual([row['id'] for row in seen['lighting']['lights']],['familyroom_left','familyroom_right','familyroom_wall'])
        self.assertEqual([s['id'] for s in seen['light_groups']['scenes']],list(FAMILY))
        self.ha.posts.clear()
        event=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'light_set','event_id':event,'group':'familyroom','kind':'scene','value':'movie'})
        self.assertEqual((await self.until(gateway,reader,'light_set_result'))['execution'],'state-confirmed')
        self.assertEqual(self.ha.posts,[('/api/services/light/turn_on',{'entity_id':ROOM,'brightness_pct':25})])
        await asyncio.sleep(1)                       # the gateway rereads the room before it takes the next lamp command
        self.ha.posts.clear()
        event=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'interaction','event_id':event,'control':'familyroom_wall','value':False})
        result=await self.until(gateway,reader,'action_result')
        self.assertEqual((result['event_id'],result['execution'],result['observed']),(event,'state-confirmed',False))
        self.assertEqual(self.ha.posts,[('/api/services/light/turn_off',{'entity_id':W})]);await hang_up(writer)
    async def test_without_the_options_it_is_the_gateway_it_was(self):
        # Three lights and a lamp group, the group not named: it does not start, and sends nothing.
        await self.launch()
        _,err=await asyncio.wait_for(self.process.communicate(),20)
        self.assertNotEqual(self.process.returncode,0);self.assertIn(b'--light-group-members: a configuration with three lights',err)
        self.assertEqual(self.ha.posts,[]);self.assertFalse((self.root/'light-actions.sqlite3').exists())
    @unittest.skip('about TV keys, run in test_room_options')
    async def test_a_configuration_that_lists_an_opt_in_key_does_not_start_without_the_option(self):pass
    @unittest.skip('about TV keys, run in test_room_options')
    async def test_an_opt_in_key_the_configuration_does_not_list_does_not_start(self):pass
    async def test_a_named_lamp_that_is_not_bound_does_not_start(self):
        await self.launch('--light-group-members','familyroom_left,familyroom_other','--tv-extra-keys','rewind,fast_forward,play_pause')
        _,err=await asyncio.wait_for(self.process.communicate(),20)
        self.assertNotEqual(self.process.returncode,0);self.assertIn(b'not a light of the lighting configuration',err);self.assertEqual(self.ha.posts,[])

if __name__=='__main__':unittest.main()
