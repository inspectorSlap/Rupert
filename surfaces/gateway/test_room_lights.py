"""Room lights (--room-lights, protocol/room-lights-v1.md): the file, the private bindings, the
frame, every request and what it sends, then the gateway over the real TLS transport and as its
own process.

Every test here is local: a fake Home Assistant on loopback or in process. Nothing here says
anything about a real light, dimmer, fixture, mode script or tablet; the levels are the kitchen
example's placeholders. The Qt probe does not advertise room-lights-v1, so no test here uses it.
"""
import argparse,asyncio,contextlib,copy,http.server,io,json,os,socket,ssl,subprocess,sys,tempfile,threading,time,unittest,uuid
from pathlib import Path
import server,test_transport
from light_actions import HomeAssistantLights
from light_groups import TONES
from room_lights import RoomLights,bind_room_lights,load_room_lights,parse_room_lights,reports
from test_light_groups import hang_up
from test_room_options import HERE,start

K,I,D,L,F='light.test_kitchen','light.test_counter','light.test_table','light.test_corner_lamp','light.test_hall'
SEL,SCR='input_select.test_kitchen_mode','script.test_kitchen_set_mode'
IDS=['kitchen','counter','table','corner_lamp','hall']
ENTITY=dict(zip(IDS,(K,I,D,L,F)))
CONFIG={'base_url':'http://127.0.0.1:1','token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
        'bindings':dict(ENTITY),'labels':{i:i.upper() for i in IDS},'modes':{'kitchen':{'select':SEL,'script':SCR}}}
EXAMPLE=Path(HERE)/'examples'/'kitchen-room-lights.json'
LS=['light-state-v1'];RL=LS+['room-lights-v1']
def example():return json.loads(EXAMPLE.read_text())
def kitchen():return parse_room_lights(example())
def ha(state='on',**attributes):return {'state':state,'attributes':attributes}
def lit(level,**attributes):return ha('on',brightness=round(level*255/100),**attributes)
def quiet(fn,*args):
    with contextlib.redirect_stdout(io.StringIO()):return fn(*args)

class Kitchen:
    """Stands in for Home Assistant's REST API for the kitchen: five lights, the ceiling's mode
    select and its mode script. A service request takes effect at once unless its entity is deaf
    or failing. Records every service request, when it began and when it was answered, and
    whether one ever began while another was still unanswered."""
    def __init__(self):
        self.lights={K:lit(50),I:ha('off'),D:ha('off'),L:lit(40,color_mode='color_temp',color_temp_kelvin=4000),F:ha('off')}
        self.mode='bright';self.select='ok'     # 'ok', 'unavailable' or an exception
        self.calls=[];self.spans=[];self.busy=False;self.overlap=False
        self.deaf=set();self.fail=set();self.slow={};self.offon=0
    def request(self,path,payload=None,timeout=5):
        if payload is None:
            entity=path.rsplit('/',1)[1]
            if entity==SEL:
                if isinstance(self.select,Exception):raise self.select
                return {'entity_id':SEL,'state':self.mode if self.select=='ok' else self.select,'attributes':{'options':['bright','evening']}}
            light=self.lights[entity]
            if isinstance(light,Exception):raise light
            return {'entity_id':entity,**copy.deepcopy(light)}
        if self.busy:self.overlap=True
        self.busy=True;began=time.monotonic()
        try:
            service=path.removeprefix('/api/services/');self.calls.append((service,payload))
            key=payload.get('entity_id',service)
            if key in self.slow:time.sleep(self.slow[key])
            if key in self.fail:raise TimeoutError()
            if key not in self.deaf:self.apply(service,payload)
            return []
        finally:
            self.busy=False;self.spans.append((began,time.monotonic()))
    def flip(self):self.mode='evening' if self.mode=='bright' else 'bright'
    def apply(self,service,payload):
        if service=='input_select/select_option':self.mode=payload['option'];return
        if service.startswith('script/'):
            # On at the level in the mode asked for: turning it on flips the mode (the automation),
            # and one off-on more puts it right when the tracked mode is then wrong.
            if self.lights[K]['state']!='on':self.flip()
            if self.mode!=payload['mode']:self.offon+=1;self.flip()
            self.lights[K]=lit(payload['level']);return
        entity=payload['entity_id'];light=self.lights[entity]
        if service=='light/turn_off':self.lights[entity]=ha('off');return
        if entity==K and light['state']!='on':self.flip()           # every off-to-on of the fixture flips it
        attributes=dict(light['attributes']) if light['state']=='on' else {'brightness':255}
        if 'brightness_pct' in payload:attributes['brightness']=round(payload['brightness_pct']*255/100)
        if 'color_temp_kelvin' in payload:attributes.update(color_mode='color_temp',color_temp_kelvin=payload['color_temp_kelvin']);attributes.pop('rgb_color',None)
        if 'rgb_color' in payload:attributes.update(color_mode='rgb',rgb_color=payload['rgb_color']);attributes.pop('color_temp_kelvin',None)
        self.lights[entity]=ha('on',**attributes)

# ---- the file -----------------------------------------------------------------------------------
class FileTests(unittest.TestCase):
    def test_the_kitchen_example(self):
        room=load_room_lights(str(EXAMPLE))
        self.assertEqual([(l['id'],l['label'],l['area'],l['modes'],l['tones']) for l in room['lights']],
                         [('kitchen','Kitchen','Kitchen',('bright','evening'),False),('counter','Counter','Kitchen',(),False),('table','Table','Eating',(),False),
                          ('corner_lamp','Corner lamp','Sitting',(),True),('hall','Hall','Hall',(),False)])
        table={s['id']:[(w['level'],w['mode'] or w['tone']) for w in s['lights'].values()] for s in room['scenes']}
        self.assertEqual(list(table),['morning','cooking','dinner','evening','full_on'])
        self.assertEqual(table,{'morning':[(15,'evening'),(10,None),(0,None),(10,'warm'),(0,None)],
                                'cooking':[(100,'bright'),(80,None),(30,None),(40,None),(30,None)],
                                'dinner':[(30,'bright'),(50,None),(70,None),(40,'warm'),(20,None)],
                                'evening':[(20,'evening'),(30,None),(30,None),(50,'warm'),(10,None)],
                                'full_on':[(100,'bright'),(100,None),(100,None),(100,'warm'),(100,None)]})
        for scene in room['scenes']:self.assertEqual(list(scene['lights']),IDS)          # in light order
        self.assertEqual([s['label'] for s in room['scenes']],['Morning','Cooking','Dinner','Evening','Full on'])
        self.assertNotIn('light.',EXAMPLE.read_text())                                  # not secret: no entity
    def test_the_bounds_the_tablet_takes(self):
        def lights(n):return [{'id':'l%d'%k,'label':'L','area':'A'} for k in range(n)]
        def scene(ids,sid='s'):return {'id':sid,'label':'S','lights':{i:{'level':0} for i in ids}}
        ids=['l%d'%k for k in range(8)]
        # The example kitchen has nine lights in four areas; twelve is the most, and one more is refused for that alone.
        for n in (9,12):
            all_of=['l%d'%k for k in range(n)]
            self.assertEqual(len(parse_room_lights({'version':1,'lights':[dict(l,area='Area %d'%(k%4)) for k,l in enumerate(lights(n))],'scenes':[scene(all_of)]})['lights']),n)
        with self.assertRaises(ValueError):parse_room_lights({'version':1,'lights':lights(13),'scenes':[scene(['l%d'%k for k in range(13)])]})
        self.assertEqual(len(parse_room_lights({'version':1,'lights':lights(8),'scenes':[scene(ids,'s%d'%k) for k in range(8)]})['scenes']),8)
        for good in ({'id':'a'*24,'label':'x'*24,'area':'y'*16},{'id':'a','label':'Ünïcode lamp','area':'Café'},{'id':'a','label':'L','area':'A','modes':['a','b','c','d']},
                     {'id':'a','label':'L','area':'A','modes':['m'*16,'b']},{'id':'a','label':'With spaces','area':'Dining room'}):
            only=scene([good['id']]) if 'modes' not in good else {'id':'s','label':'S','lights':{good['id']:{'level':5,'mode':good['modes'][0]}}}
            parse_room_lights({'version':1,'lights':[good],'scenes':[only]})
    def test_every_rule(self):
        def file(**changes):
            obj=example();obj.update(changes);return obj
        def light(n,**changes):
            obj=example();obj['lights'][n].update(changes)
            for k in [k for k,v in changes.items() if v is None]:del obj['lights'][n][k]
            return obj
        def want(scene,light_id,**changes):
            obj=example();obj['scenes'][scene]['lights'][light_id]=changes;return obj
        def scene(n,**changes):
            obj=example();obj['scenes'][n].update(changes);return obj
        more=lambda n:[{'id':'x%d'%k,'label':'X','area':'X'} for k in range(n)]
        bad=[None,[],'x',{},file(version=2),file(version=True),file(version='1'),file(extra=1),{k:v for k,v in example().items() if k!='scenes'},
             file(lights=[]),file(lights={}),file(lights=example()['lights']+more(4)),                                   # lights no scene has
             light(0,id='Kitchen'),light(0,id='1kitchen'),light(0,id='a'*25),light(0,id='kit-chen'),light(0,id=7),light(1,id='kitchen'),light(0,id='room'),
             light(0,label=''),light(0,label='x'*25),light(0,label='a\nb'),light(0,label='a\x00'),light(0,label='\u0085x'),light(0,label=None),light(0,label=5),
             light(0,label='😀'*13),light(0,area=''),light(0,area='x'*17),light(0,area='a\tb'),light(0,area=None),light(0,extra=1),light(0,color=True),
             light(0,modes=['bright']),light(0,modes=['a','b','c','d','e']),light(0,modes=['bright','bright']),light(0,modes=['Bright','evening']),
             light(0,modes=['m'*17,'evening']),light(0,modes='bright'),light(0,modes=[]),light(0,modes=['bright',1]),
             light(3,tones=False),light(3,tones=1),light(3,tones='yes'),light(3,tones=None),
             file(scenes=[]),file(scenes={}),file(scenes=example()['scenes']*2+example()['scenes'][:1]),scene(1,id='morning'),scene(0,id='Morning'),scene(0,id='a'*25),
             scene(0,label=''),scene(0,label='x'*25),scene(0,label='a\rb'),scene(0,extra=1),{**example(),'scenes':[{k:v for k,v in example()['scenes'][0].items() if k!='label'}]},
             scene(0,lights={k:v for k,v in example()['scenes'][0]['lights'].items() if k!='hall'}),scene(0,lights={**example()['scenes'][0]['lights'],'other':{'level':0}}),
             scene(0,lights=[]),
             want(0,'counter'),want(0,'counter',level=101),want(0,'counter',level=-1),want(0,'counter',level=True),want(0,'counter',level=50.0),want(0,'counter',level='50'),
             want(0,'counter',level=None),want(0,'counter',level=10,extra=1),want(0,'counter',level=10,tone='warm'),want(0,'corner_lamp',level=0,tone='warm'),
             want(0,'corner_lamp',level=10,tone='amber'),want(0,'corner_lamp',level=10,tone='white'),want(0,'corner_lamp',level=10,tone=None),
             want(0,'corner_lamp',level=10,tone='WARM'),want(0,'kitchen',level=15),want(0,'kitchen',level=15,mode='dim'),want(0,'kitchen',level=15,mode=None),
             want(0,'kitchen',level=0,mode='bright'),want(0,'counter',level=10,mode='bright'),want(0,'kitchen',level=15,mode='bright',tone='warm')]
        for obj in bad:
            with self.assertRaises(ValueError,msg=repr(obj)[:300]):parse_room_lights(obj)
        for obj in bad[:5]:
            with self.assertRaisesRegex(ValueError,'^room lights: '):parse_room_lights(obj)
    def test_the_file_itself(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'room-lights.json'
            def write(text,mode=0o644):path.write_text(text);path.chmod(mode)
            write(EXAMPLE.read_text());self.assertEqual(len(load_room_lights(str(path))['lights']),5)
            write(EXAMPLE.read_text(),0o600);load_room_lights(str(path))                # owner-only is fine too
            for text,mode,why in ((EXAMPLE.read_text(),0o664,'written by others'),(EXAMPLE.read_text(),0o646,'written by others'),('{',0o644,'not JSON'),
                                  ('{"version":1,"version":1,"lights":[],"scenes":[]}',0o644,'twice'),
                                  ('{"version":1,"lights":[{"id":"a","label":"A","area":"A"}],"scenes":[{"id":"s","label":"S","lights":{"a":{"level":NaN}}}]}',0o644,'not a number'),
                                  (' '*16385,0o644,'more than 16384 bytes'),('\xff',0o644,'not JSON')):
                write(text,mode)
                with self.assertRaisesRegex(ValueError,'^room lights: .*'+why):load_room_lights(str(path))
            path.unlink();os.symlink(EXAMPLE,path)
            with self.assertRaisesRegex(ValueError,'not a plain file'):load_room_lights(str(path))
            with self.assertRaisesRegex(ValueError,'no such file'):load_room_lights(str(Path(tmp)/'absent'))
            with self.assertRaisesRegex(ValueError,'not a plain file'):load_room_lights(tmp)

# ---- the private bindings -----------------------------------------------------------------------
class BindTests(unittest.TestCase):
    def test_the_kitchen(self):
        bindings,modes=bind_room_lights(kitchen(),CONFIG)
        self.assertEqual(list(bindings.items()),list(ENTITY.items()));self.assertEqual(modes,{'kitchen':(SEL,SCR)})
    def test_anything_else_is_refused(self):
        def config(**changes):
            obj=copy.deepcopy(CONFIG);obj.update(changes)
            for k in [k for k,v in changes.items() if v is None]:del obj[k]
            return obj
        bad=[None,[],config(modes=None),config(extra=1),config(token=None),config(bindings={k:v for k,v in ENTITY.items() if k!='hall'}),
             config(bindings={**ENTITY,'other':'light.test_other'},labels={**CONFIG['labels'],'other':'O'}),config(bindings={**ENTITY,'hall':I}),
             config(bindings={**ENTITY,'hall':'switch.test_hall'}),config(bindings={**ENTITY,'hall':'light.Hall'}),config(bindings={**ENTITY,'hall':7}),
             config(labels={i:'x' for i in IDS[:4]}),config(labels={**CONFIG['labels'],'hall':''}),config(allow_local_http='yes'),
             config(modes={}),config(modes={'kitchen':{'select':SEL,'script':SCR},'counter':{'select':'input_select.b','script':'script.b'}}),
             config(modes={'kitchen':{'select':SEL}}),config(modes={'kitchen':{'select':'select.x','script':SCR}}),config(modes={'kitchen':{'select':SEL,'script':'automation.x'}}),
             config(modes={'kitchen':{'select':SEL,'script':SCR,'extra':1}}),config(modes={'kitchen':[SEL,SCR]}),config(modes=[])]
        for obj in bad:
            with self.assertRaisesRegex(ValueError,'^room lights: ',msg=repr(obj)[:200]):bind_room_lights(kitchen(),obj)
        room=kitchen();room['lights'].append({'id':'pendant','label':'P','area':'A','modes':('a','b'),'tones':False})
        for scene in room['scenes']:scene['lights']['pendant']={'level':0,'tone':None,'mode':None}
        two=copy.deepcopy(CONFIG);two['bindings']['pendant']='light.test_pendant';two['labels']['pendant']='P'
        two['modes']['pendant']={'select':SEL,'script':'script.other'}
        with self.assertRaisesRegex(ValueError,'serves two lights'):bind_room_lights(room,two)
    def test_a_light_without_modes_needs_no_modes_entry(self):
        obj=example();del obj['lights'][0]['modes']
        for scene in obj['scenes']:scene['lights']['kitchen'].pop('mode',None)
        config={k:v for k,v in CONFIG.items() if k!='modes'}
        self.assertEqual(bind_room_lights(parse_room_lights(obj),config)[1],{})
        with self.assertRaises(ValueError):bind_room_lights(parse_room_lights(obj),CONFIG)
    def test_nothing_is_opened_for_a_configuration_that_does_not_fit(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):RoomLights(kitchen(),{**CONFIG,'bindings':dict(list(ENTITY.items())[:4])},Path(tmp)/'ledger.db')
            with self.assertRaises(ValueError):RoomLights(kitchen(),{**CONFIG,'base_url':'ftp://x'},Path(tmp)/'ledger.db')
            self.assertEqual(os.listdir(tmp),[])
    def test_other_rooms_keep_their_limit_of_three(self):
        four={'a':'light.a','b':'light.b','c':'light.c','d':'light.d'}
        with self.assertRaisesRegex(ValueError,'one-room bindings'):HomeAssistantLights('http://127.0.0.1:1','t',four,True)
        HomeAssistantLights('http://127.0.0.1:1','t',dict(list(four.items())[:3]),True)
        HomeAssistantLights('http://127.0.0.1:1','t',{**four,'e':'light.e','f':'light.f','g':'light.g','h':'light.h'},True,most=8)
        with self.assertRaisesRegex(ValueError,'one-room bindings'):HomeAssistantLights('http://127.0.0.1:1','t',{**four,'e':'light.e','f':'light.f','g':'light.g','h':'light.h','i':'light.i'},True,most=8)

# ---- the gateway's room -------------------------------------------------------------------------
class RoomCase(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=Kitchen()
        self.room=RoomLights(kitchen(),CONFIG,Path(self.tmp.name)/'ledger.db');self.room.adapter.request=self.home.request
        self.room.confirmation_seconds=.5
    def tearDown(self):self.room.close();self.tmp.cleanup()
    def ask(self,target,kind,value,event=None):return quiet(self.room.handle,'test-tablet',event or str(uuid.uuid4()),target,kind,value)
    def frame(self):return self.room.frame()
    def scene(self,name):return next(s for s in self.frame()['scenes'] if s['id']==name)
    def active(self):return [s['id'] for s in self.frame()['scenes'] if s['active']]
    def adjusted(self):return {s['id']:s['adjusted'] for s in self.frame()['scenes'] if s['adjusted']}

class FrameTests(RoomCase):
    def test_what_each_light_reports(self):
        frame=self.frame()
        self.assertEqual(set(frame),{'lights','scenes','room'})
        self.assertEqual(frame['lights'][0],{'id':'kitchen','label':'Kitchen','area':'Kitchen','available':True,'on':True,'level':50,'tone':None,'tones':[],
                                             'mode':'bright','modes':['bright','evening']})
        self.assertEqual(frame['lights'][1],{'id':'counter','label':'Counter','area':'Kitchen','available':True,'on':False,'level':None,'tone':None,'tones':[],'mode':None,'modes':[]})
        self.assertEqual(frame['lights'][3],{'id':'corner_lamp','label':'Corner lamp','area':'Sitting','available':True,'on':True,'level':40,'tone':'neutral',
                                             'tones':list(TONES),'mode':None,'modes':[]})
        self.assertEqual([l['id'] for l in frame['lights']],IDS)
        self.assertEqual(frame['scenes'][0],{'id':'morning','label':'Morning','available':True,'active':False,'adjusted':[]})
        self.assertEqual([s['id'] for s in frame['scenes']],['morning','cooking','dinner','evening','full_on'])
        self.assertEqual(frame['room'],{'available':True,'any_on':True,'all_on':False})
        text=json.dumps(frame);self.assertNotIn('light.',text);self.assertNotIn('input_select',text);self.assertNotIn('script',text)
        self.assertEqual(self.home.calls,[])                                        # reading sends nothing
    def test_only_what_is_reported_is_claimed(self):
        self.home.lights[K]=ha('unavailable');self.home.lights[L]=ha('on',color_mode='unknown')
        frame=self.frame()
        self.assertEqual(frame['lights'][0],{'id':'kitchen','label':'Kitchen','area':'Kitchen','available':False,'on':None,'level':None,'tone':None,'tones':[],
                                             'mode':None,'modes':['bright','evening']})
        self.assertEqual((frame['lights'][3]['on'],frame['lights'][3]['level'],frame['lights'][3]['tone']),(True,None,None))
        self.assertEqual(frame['room'],{'available':True,'any_on':True,'all_on':False})        # one light gone does not take the room
        self.assertEqual([(s['available'],s['active']) for s in frame['scenes']],[(True,False)]*5)
        self.home.lights[K]=TimeoutError();self.assertFalse(self.frame()['lights'][0]['available'])
        self.home.lights[K]=lit(50);self.home.lights[L]=lit(40,color_mode='color_temp',color_temp_kelvin=3300)     # between two names
        self.assertIsNone(self.frame()['lights'][3]['tone'])
        self.home.lights[L]=lit(40,color_mode='rgb',rgb_color=[250,5,3]);self.assertEqual(self.frame()['lights'][3]['tone'],'red')
        for select in ('unavailable','dim',TimeoutError()):
            self.home.select=select;self.assertIsNone(self.frame()['lights'][0]['mode'],select)
        self.home.select='ok';self.home.mode='evening';self.assertEqual(self.frame()['lights'][0]['mode'],'evening')
    def test_a_light_without_tones_never_reports_one(self):
        # DISAGREEMENTS.md O1: the tablet ends the session on a tone that is not in `tones`.
        for kelvin in (2000,2700,4000,6500):
            self.home.lights[I]=lit(60,color_mode='color_temp',color_temp_kelvin=kelvin)
            self.home.lights[K]=lit(50,color_mode='rgb',rgb_color=[250,5,3])
            lights=self.frame()['lights']
            self.assertEqual((lights[1]['on'],lights[1]['level'],lights[1]['tone'],lights[1]['tones']),(True,60,None,[]),kelvin)
            self.assertIsNone(lights[0]['tone'])
        self.home.lights[L]=lit(40,color_mode='color_temp',color_temp_kelvin=2700)
        self.assertEqual(self.frame()['lights'][3]['tone'],'warm')        # a light with tones still reports its own
    def test_a_scene_is_available_while_a_light_it_turns_on_is(self):
        obj=example();obj['scenes'].append({'id':'night','label':'Night','lights':{i:{'level':0} for i in IDS}})
        self.room.room=parse_room_lights(obj);self.room.scene_ids={s['id']:s for s in self.room.room['scenes']}
        for e in (K,I,L,F):self.home.lights[e]=ha('unavailable')                # only the dining light is there, and it is off
        frame=self.frame()
        # Morning turns on only the ceiling, the counter and the lamp; the others turn the table light on; Night only turns lights off.
        self.assertEqual({s['id']:s['available'] for s in frame['scenes']},{'morning':False,'cooking':True,'dinner':True,'evening':True,'full_on':True,'night':True})
        self.assertEqual(frame['room'],{'available':True,'any_on':False,'all_on':False})
        self.home.lights[D]=ha('unavailable');frame=self.frame()
        self.assertFalse(any(s['available'] for s in frame['scenes']));self.assertEqual(frame['room'],{'available':False,'any_on':False,'all_on':False})
    def test_the_room_switch_row(self):
        for e in ENTITY.values():self.home.lights[e]=lit(30)
        self.assertEqual(self.frame()['room'],{'available':True,'any_on':True,'all_on':True})
        for e in ENTITY.values():self.home.lights[e]=ha('off')
        self.assertEqual(self.frame()['room'],{'available':True,'any_on':False,'all_on':False})
    def test_active_is_every_light_reporting_what_the_scene_sets(self):
        self.assertEqual(self.ask('room','scene','dinner'),{'execution':'state-confirmed'})
        self.assertEqual(self.active(),['dinner'])
        self.home.lights[I]=lit(52);self.assertEqual(self.active(),['dinner'])                   # within three points
        self.home.lights[I]=lit(54);self.assertEqual(self.active(),[])
        self.home.lights[I]=lit(50);self.home.mode='evening';self.assertEqual(self.active(),[])  # the ceiling's mode is part of it
        self.home.mode='bright';self.home.lights[L]=lit(40,color_mode='color_temp',color_temp_kelvin=4000);self.assertEqual(self.active(),[])   # and the lamp's tone
        self.home.lights[L]=lit(40,color_mode='color_temp',color_temp_kelvin=2700);self.assertEqual(self.active(),['dinner'])
        self.home.select='unavailable';self.assertEqual(self.active(),[])                       # a mode not tracked is not the scene's
    def test_adjusted_is_for_the_scene_last_applied_only(self):
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{})
        self.assertEqual(self.ask('counter','level',20),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{'cooking':['counter']});self.assertFalse(self.scene('cooking')['active'])
        self.home.lights[F]=ha('off');self.home.lights[D]=lit(90)                           # from anywhere: Google, a wall switch
        self.assertEqual(self.adjusted(),{'cooking':['counter','table','hall']})           # in light order
        self.assertEqual(self.ask('counter','level',80),{'execution':'state-confirmed'})
        self.home.lights[F]=lit(30);self.home.lights[D]=lit(30)
        self.assertEqual(self.adjusted(),{});self.assertTrue(self.scene('cooking')['active'])   # matches again
        self.home.lights[I]=lit(20);self.assertEqual(self.adjusted(),{'cooking':['counter']})   # still the last applied
        # Another scene ends it.
        self.assertEqual(self.ask('room','scene','morning'),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{})
        # Room power on is not room off: the scene stays the last applied.
        self.assertEqual(self.ask('room','power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{'morning':['table','hall']})
        # A scene that was not sent applied nothing.
        kept=copy.deepcopy(self.home.lights)
        for e in ENTITY.values():self.home.lights[e]=ha('unavailable')
        self.assertEqual(self.ask('room','scene','evening'),{'execution':'not-sent'})
        self.home.lights=kept;self.assertEqual(self.adjusted(),{'morning':['table','hall']})
        # The room switched off ends it.
        self.assertEqual(self.ask('room','power',False),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{})
        self.assertEqual(self.active(),[])                                                 # there is no off scene
    def test_a_light_switched_off_on_its_own_does_not_end_it(self):
        self.ask('room','scene','evening');self.assertEqual(self.ask('hall','power',False),{'execution':'state-confirmed'})
        self.assertEqual(self.adjusted(),{'evening':['hall']})

class RequestTests(RoomCase):
    def test_each_light_request_and_what_it_sends(self):
        for target,kind,value,calls in (
                ('kitchen','power',False,[('light/turn_off',{'entity_id':K})]),
                ('kitchen','power',True,[('light/turn_on',{'entity_id':K})]),                 # no level: it comes back as it was
                ('counter','level',60,[('light/turn_on',{'entity_id':I,'brightness_pct':60})]),  # turns an off light on
                ('corner_lamp','tone','warm',[('light/turn_on',{'entity_id':L,'color_temp_kelvin':2700})]),
                ('corner_lamp','tone','purple',[('light/turn_on',{'entity_id':L,'rgb_color':[160,0,255]})]),
                ('counter','power',False,[('light/turn_off',{'entity_id':I})])):
            self.home.calls.clear()
            self.assertEqual(self.ask(target,kind,value),{'execution':'state-confirmed'},(target,kind,value))
            self.assertEqual(self.home.calls,calls,(target,kind,value))
    def test_the_mode_script_at_the_lights_level_or_100_if_off(self):
        self.assertEqual(self.ask('kitchen','mode','evening'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'evening','level':50})])
        self.assertEqual((self.home.mode,self.home.offon,self.frame()['lights'][0]['level']),('evening',1,50))
        self.home.lights[K]=ha('off');self.home.calls.clear()
        self.assertEqual(self.ask('kitchen','mode','bright'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'bright','level':100})])
        self.home.lights[K]=ha('on');self.home.calls.clear()                                # on and reporting no level
        self.ask('kitchen','mode','evening');self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'evening','level':100})])
    def test_mode_is_sends_nothing_to_the_light(self):
        before=copy.deepcopy(self.home.lights)
        self.assertEqual(self.ask('kitchen','mode_is','evening'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('input_select/select_option',{'entity_id':SEL,'option':'evening'})])
        self.assertEqual(self.home.lights,before);self.assertEqual(self.frame()['lights'][0]['mode'],'evening')
        self.home.lights[K]=ha('unavailable');self.home.calls.clear()                       # the light itself need not be there
        self.assertEqual(self.ask('kitchen','mode_is','bright'),{'execution':'state-confirmed'})
        self.home.deaf={SEL};self.home.calls.clear()
        self.assertEqual(self.ask('kitchen','mode_is','evening'),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_room_power_is_one_request_per_light_in_light_order(self):
        # Only the lights not already so: the ceiling and the lamp are on, the rest off.
        self.assertEqual(self.ask('room','power',False),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('light/turn_off',{'entity_id':e}) for e in (K,L)])
        self.home.calls.clear()
        self.assertEqual(self.ask('room','power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('light/turn_on',{'entity_id':e}) for e in (K,I,D,L,F)])
        self.home.calls.clear();self.home.lights[D]=ha('off')
        self.assertEqual(self.ask('room','power',True),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('light/turn_on',{'entity_id':D})])
        self.home.calls.clear()
        self.assertEqual(self.ask('room','power',True),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[])     # nothing to do
        self.assertEqual(self.ask('counter','power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('light/turn_on',{'entity_id':I})])                  # one light's own power is sent as asked
        self.assertFalse(any(c[0].startswith('script/') for c in self.home.calls))         # power is never the mode script
    def test_a_scene_in_light_order_skipping_what_already_matches(self):
        # The corner lamp is at 40 already and Cooking names no tone for it: skipped.
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'bright','level':100}),('light/turn_on',{'entity_id':I,'brightness_pct':80}),
                                          ('light/turn_on',{'entity_id':D,'brightness_pct':30}),('light/turn_on',{'entity_id':F,'brightness_pct':30})])
        self.assertEqual(self.home.offon,0)                                                 # already bright: no off-on
        self.home.calls.clear()
        self.assertEqual(self.ask('room','scene','morning'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'evening','level':15}),('light/turn_on',{'entity_id':I,'brightness_pct':10}),
                                          ('light/turn_off',{'entity_id':D}),('light/turn_on',{'entity_id':L,'brightness_pct':10,'color_temp_kelvin':2700}),
                                          ('light/turn_off',{'entity_id':F})])
        self.home.calls.clear()
        self.assertEqual(self.ask('room','scene','morning'),{'execution':'state-confirmed'})  # every light matches: nothing to send
        self.assertEqual(self.home.calls,[])
        self.home.lights[L]=lit(10,color_mode='color_temp',color_temp_kelvin=4000);self.home.calls.clear()
        self.assertEqual(self.ask('room','scene','morning'),{'execution':'state-confirmed'})  # only the lamp whose tone moved
        self.assertEqual(self.home.calls,[('light/turn_on',{'entity_id':L,'brightness_pct':10,'color_temp_kelvin':2700})])
    def test_the_mode_script_only_for_the_light_with_modes(self):
        for name in ('morning','cooking','dinner','evening'):
            self.home.calls.clear();self.assertEqual(self.ask('room','scene',name),{'execution':'state-confirmed'},name)
            scripts=[p for s,p in self.home.calls if s.startswith('script/')]
            self.assertLessEqual(len(scripts),1,name)
            self.assertTrue(all(p.get('entity_id')!=K for s,p in self.home.calls),name)          # never a plain light request to it
            self.assertEqual(self.frame()['lights'][0]['mode'],{'morning':'evening','cooking':'bright','dinner':'bright','evening':'evening'}[name])
        self.home.lights[K]=lit(20);self.home.mode='bright';self.home.calls.clear()             # the wrong mode at the right level
        self.ask('room','scene','evening');self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'evening','level':20})])
    def test_a_scene_that_turns_the_ceiling_off(self):
        room=kitchen();room['scenes'][0]['lights']['kitchen']={'level':0,'tone':None,'mode':None}
        self.room.scene_ids['morning']=room['scenes'][0]
        self.ask('room','scene','morning');self.assertEqual(self.home.calls[0],('light/turn_off',{'entity_id':K}))
    def test_one_request_at_a_time_each_answered_before_the_next(self):
        self.home.slow={K:.05,I:.05,D:.05,L:.05,F:.05,'script/test_kitchen_set_mode':.1};self.room.confirmation_seconds=3
        for target,kind,value in (('room','scene','dinner'),('room','power',False),('room','power',True)):
            self.home.spans.clear()
            self.assertEqual(self.ask(target,kind,value),{'execution':'state-confirmed'})
            self.assertGreaterEqual(len(self.home.spans),4)
            for (_,answered),(began,_) in zip(self.home.spans,self.home.spans[1:]):self.assertGreaterEqual(began,answered)
        self.assertFalse(self.home.overlap)
    def test_nothing_is_ever_resent(self):
        self.home.deaf={I}
        started=time.monotonic()
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'unknown'})
        self.assertGreaterEqual(time.monotonic()-started,.5)                                 # it waited out the time
        self.assertEqual([p.get('entity_id','script') for _,p in self.home.calls],['script',I,D,F])
        self.home.calls.clear()
        self.assertEqual(self.ask('counter','level',40),{'execution':'unknown'});self.assertEqual(self.home.calls,[('light/turn_on',{'entity_id':I,'brightness_pct':40})])
        self.home.calls.clear();self.home.deaf={'script/test_kitchen_set_mode'}
        self.assertEqual(self.ask('kitchen','mode','evening'),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.home.calls.clear();self.home.deaf=set(ENTITY.values())
        self.assertEqual(self.ask('room','power',False),{'execution':'unknown'})
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[K,D,L,F])               # every lit light once; the counter never came on
    def test_a_failed_request_is_not_sent_again_and_the_next_light_has_its_turn(self):
        self.home.fail={D}
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'unknown'})
        self.assertEqual([p.get('entity_id','script') for _,p in self.home.calls],['script',I,D,F])
        self.assertEqual(self.home.lights[F]['state'],'on')
    def test_confirmed_by_what_is_reported_within_the_time(self):
        self.room.confirmation_seconds=2
        def later():time.sleep(.6);self.home.lights[I]=lit(60)
        self.home.deaf={I};threading.Thread(target=later).start()                          # Home Assistant reports it late
        self.assertEqual(self.ask('counter','level',60),{'execution':'state-confirmed'})
    def test_no_request_leaves_once_the_time_is_spent(self):
        self.home.slow={'script/test_kitchen_set_mode':.6}
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'unknown'})
        self.assertEqual(self.home.calls,[('script/test_kitchen_set_mode',{'mode':'bright','level':100})])
    def test_a_light_that_is_not_there_is_skipped_and_never_sent_to(self):
        self.room.confirmation_seconds=3
        self.home.lights[L]=ha('unavailable')
        started=time.monotonic()
        # Switched off at the wall: the rest of the room is carried out and confirmed.
        self.assertEqual(self.ask('room','scene','cooking'),{'execution':'state-confirmed'})
        self.assertLess(time.monotonic()-started,2)                                         # the others confirmed: no waiting out the time
        self.assertEqual([p.get('entity_id','script') for _,p in self.home.calls],['script',I,D,F])
        self.assertEqual(self.adjusted(),{});self.assertEqual(self.active(),['cooking'])       # applied, and active without the lamp
        frame=self.frame();self.assertFalse([l for l in frame['lights'] if l['id']=='corner_lamp'][0]['available'])
        self.home.calls.clear()
        self.assertEqual(self.ask('room','power',False),{'execution':'state-confirmed'})
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[K,I,D,F])
        self.home.lights[L]=TimeoutError();self.home.calls.clear()
        self.assertEqual(self.ask('room','power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.frame()['room'],{'available':True,'any_on':True,'all_on':True})   # all that are there
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[K,I,D,F])
        self.assertNotIn(L,[p.get('entity_id') for _,p in self.home.calls])
        # Some there and not following: unknown after the time, still never sent twice.
        self.home.lights[L]=ha('unavailable');self.home.deaf={I};self.home.calls.clear();self.room.confirmation_seconds=.5
        self.assertEqual(self.ask('room','power',False),{'execution':'unknown'})
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[K,I,D,F])
    def test_not_sent(self):
        self.home.lights[F]=ha('unavailable')
        for target,kind,value in (('hall','power',True),('hall','level',20)):
            self.assertEqual(self.ask(target,kind,value),{'execution':'not-sent'},(target,kind,value))
        kept=copy.deepcopy(self.home.lights)
        for e in ENTITY.values():self.home.lights[e]=ha('unavailable')
        for target,kind,value in (('room','scene','cooking'),('room','power',False),('room','power',True)):
            self.assertEqual(self.ask(target,kind,value),{'execution':'not-sent'},(target,kind,value))
        self.home.lights=kept
        self.home.lights[F]=ha('off');self.home.lights[K]=ha('unknown')
        self.assertEqual(self.ask('kitchen','mode','bright'),{'execution':'not-sent'});self.assertEqual(self.ask('kitchen','power',True),{'execution':'not-sent'})
        self.home.lights[K]=lit(50);self.home.lights[L]=ha('off')
        self.assertEqual(self.ask('corner_lamp','tone','warm'),{'execution':'not-sent'})        # a tone never turns a light on
        self.home.lights[L]=TimeoutError()
        self.assertEqual(self.ask('corner_lamp','tone','warm'),{'execution':'not-sent'})
        for select in ('unavailable',TimeoutError()):
            self.home.select=select;self.assertEqual(self.ask('kitchen','mode_is','evening'),{'execution':'not-sent'})
        self.assertEqual(self.home.calls,[])
    def test_what_is_not_a_request(self):
        for target,kind,value in (('room','tone','warm'),('room','level',50),('room','mode','bright'),('room','scene','night'),('room','scene','Morning'),('room','power',1),
                                  ('room','power','on'),('counter','scene','cooking'),('counter','tone','warm'),('counter','mode','bright'),('counter','mode_is','bright'),
                                  ('counter','level',0),('counter','level',101),('counter','level',True),('counter','level',50.0),('counter','level','50'),
                                  ('corner_lamp','tone','white'),('corner_lamp','tone','WARM'),('corner_lamp','tone',None),('kitchen','mode','dim'),('kitchen','mode_is','dim'),
                                  ('kitchen','mode',None),('kitchen','toggle',True),('pantry','power',True),('',True,True),(None,'power',True),(['counter'],'power',True),
                                  ('counter',None,True),('light.test_counter','power',True)):
            self.assertFalse(self.room.valid(target,kind,value),(target,kind,value))
            with self.assertRaises(ValueError,msg=(target,kind,value)):self.ask(target,kind,value)
        self.assertEqual(self.home.calls,[])
        self.assertEqual(self.room.actions.db.execute('SELECT COUNT(*) FROM actions').fetchone()[0],0)
        with self.assertRaises(ValueError):quiet(self.room.handle,'other-tablet',str(uuid.uuid4()),'counter','power',True)
        with self.assertRaises(ValueError):quiet(self.room.handle,'test-tablet','not-a-uuid','counter','power',True)
    def test_the_ledger(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.ask('room','scene','cooking',event),{'execution':'state-confirmed'})
        stored=self.room.actions.db.execute('SELECT canonical,result FROM actions WHERE event=?',(event,)).fetchone()
        self.assertEqual(stored,(json.dumps(['room_light','room','scene','cooking',sorted(ENTITY.values())],separators=(',',':')),'{"execution": "state-confirmed"}'))
        sent=len(self.home.calls)
        self.assertEqual(self.ask('room','scene','cooking',event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),sent)
        with self.assertRaisesRegex(ValueError,'conflicting'):self.ask('room','scene','dinner',event)
        with self.assertRaisesRegex(ValueError,'conflicting'):self.ask('counter','level',40,event)
        self.assertEqual(len(self.home.calls),sent)
        other=str(uuid.uuid4());self.ask('counter','level',40,other)
        self.assertEqual(self.room.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(other,)).fetchone()[0],
                         json.dumps(['room_light','counter','level',40,[I]],separators=(',',':')))
        # An intent recorded before a crash is never carried out.
        crashed=str(uuid.uuid4());self.room.actions.db.execute('INSERT INTO actions VALUES(?,?,?,NULL)',('test-tablet',crashed,json.dumps(['room_light','hall','power',True,[F]],separators=(',',':'))))
        self.room.actions.db.commit();self.home.calls.clear()
        self.assertEqual(self.ask('hall','power',True,crashed),{'execution':'unknown'});self.assertEqual(self.home.calls,[])
    def test_reports(self):
        on=lambda level,**a:{'available':True,'on':True,'level':level,'kelvin':a.get('kelvin'),'rgb':a.get('rgb')}
        off={'available':True,'on':False,'level':None,'kelvin':None,'rgb':None}
        gone={'available':False,'on':None,'level':None,'kelvin':None,'rgb':None}
        self.assertTrue(reports(off,None,{'level':0}));self.assertFalse(reports(gone,None,{'level':0}));self.assertFalse(reports(on(5),None,{'level':0}))
        self.assertTrue(reports(on(None),None,{}));self.assertFalse(reports(off,None,{}))
        self.assertTrue(reports(on(47),None,{'level':50}));self.assertFalse(reports(on(46),None,{'level':50}));self.assertFalse(reports(on(None),None,{'level':50}))
        self.assertTrue(reports(on(50,kelvin=2750),None,{'level':50,'tone':'warm'}));self.assertFalse(reports(on(50,kelvin=4000),None,{'level':50,'tone':'warm'}))
        self.assertTrue(reports(on(50),'bright',{'level':50,'mode':'bright'}));self.assertFalse(reports(on(50),None,{'level':50,'mode':'bright'}))
        self.assertTrue(reports(on(50,kelvin=4000),'evening',{'level':50,'tone':None,'mode':None}))

# ---- the start options --------------------------------------------------------------------------
class StartTests(unittest.TestCase):
    def options(self,**given):
        return argparse.Namespace(**{'room_lights':str(EXAMPLE),'home_assistant_config':'lights.json','light_min_interval':0.0,'light_group':None,'light_group_entity':None,
                                     'light_group_members':None,'light_scenes':None,'room_scenes':None,'light_ceiling_group':None,**given})
    def test_absent_it_changes_nothing(self):
        self.assertIsNone(server.start_room_lights(argparse.Namespace()))
        self.assertIsNone(server.start_room_lights(self.options(room_lights=None,light_group='x')))
    def test_given_it_is_read_strictly(self):
        self.assertEqual([l['id'] for l in server.start_room_lights(self.options())['lights']],IDS)
        for given,why in ((dict(light_group='kitchen'),'not taken with --light-group$'),(dict(light_group_entity='light.x'),'not taken with --light-group-entity'),
                          (dict(light_group_members='a,b'),'not taken with --light-group-members'),(dict(light_scenes='a=1'),'not taken with --light-scenes'),
                          (dict(room_scenes='f'),'not taken with --room-scenes'),(dict(light_ceiling_group='c'),'not taken with --light-ceiling-group'),
                          (dict(home_assistant_config=None),'needs --home-assistant-config'),(dict(light_min_interval=1.0),'not taken with --light-min-interval'),
                          (dict(room_lights='/absent/room-lights.json'),'^--room-lights: no such file')):
            with self.assertRaisesRegex(ValueError,why,msg=given):server.start_room_lights(self.options(**given))
    def args(self,tmp,config=None,**given):
        path=Path(tmp)/'lights.json';path.write_text(json.dumps(config or CONFIG));path.chmod(0o600)
        return argparse.Namespace(**{'interface':str(Path(HERE)/'examples'/'rupertlife-startup.json'),'credentials':str(Path(tmp)/'absent'),'cert':'c','key':'k',
            'rupertlife_config':None,'rupertlife_cache':None,'home_assistant_config':str(path),'light_ledger':str(Path(tmp)/'ledger.db'),'light_group':None,
            'light_group_entity':None,'light_group_members':None,'light_scenes':None,'room_scenes':None,'light_ceiling_group':None,'room_lights':str(EXAMPLE),
            'tv_config':None,'tv_extra_keys':None,'light_min_interval':0.0,'light_second_attempt':'on','bind':'127.0.0.1','bind_interface':None,'port':0,**given})
    def test_the_bindings_before_the_ledger_is_opened(self):
        for config,why in (({**CONFIG,'bindings':dict(list(ENTITY.items())[:4])},'^--room-lights: the private bindings'),({**CONFIG,'modes':{}},'^--room-lights: the private modes')):
            with tempfile.TemporaryDirectory() as tmp:
                with self.assertRaisesRegex(ValueError,why):asyncio.run(server.run(self.args(tmp,config)))
                self.assertNotIn('ledger.db',os.listdir(tmp))
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(ValueError,'ledger'):asyncio.run(server.run(self.args(tmp,light_ledger=None)))
    def test_a_good_room_gets_past_the_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):asyncio.run(server.run(self.args(tmp)))      # the absent credentials, after the room was built
            self.assertIn('ledger.db',os.listdir(tmp))
    def test_the_command_line(self):
        text=subprocess.run([sys.executable,'server.py','--help'],cwd=HERE,capture_output=True,text=True,check=True).stdout
        self.assertIn('--room-lights',text);self.assertIn("'--room-lights'",Path(HERE,'server.py').read_text())      # as the room installer looks for it
        for options,word in ((('--room-lights',str(EXAMPLE)),'--room-lights needs --home-assistant-config'),
                             (('--room-lights',str(EXAMPLE),'--home-assistant-config','x','--light-group','k'),'--room-lights is not taken with --light-group'),
                             (('--room-lights',str(EXAMPLE),'--home-assistant-config','x','--light-scenes','a=1'),'--room-lights is not taken with --light-scenes'),
                             (('--room-lights',str(EXAMPLE),'--home-assistant-config','x','--room-scenes','f'),'--room-lights is not taken with --room-scenes'),
                             (('--room-lights',str(EXAMPLE),'--home-assistant-config','x','--light-min-interval','1'),'not taken with --light-min-interval'),
                             (('--room-lights','/absent','--home-assistant-config','x'),'--room-lights: no such file')):
            bad=start(*options)
            self.assertEqual(bad.returncode,2,options);self.assertIn(word,bad.stderr,options);self.assertNotIn('Traceback',bad.stderr,options)
    def test_the_capability_list(self):
        for ok in (RL,LS+['tv-key-v1','room-lights-v1'],LS+['tv-key-v1','tv-app-v1','room-lights-v1'],LS+['light-group-v1','light-room-v1','tv-key-v1','room-lights-v1']):
            self.assertTrue(server.valid_actions(ok),ok)
        for bad in (['room-lights-v1'],['room-lights-v1']+LS,LS+['room-lights-v1','tv-key-v1'],RL+['room-lights-v1'],LS+['room-lights-v1','light-attempts-v1']):
            self.assertFalse(server.valid_actions(bad),bad)
        self.assertEqual(server.pv.CONSTANTS['capability_optional_order'][-13:-3],['room-lights-v1','doorbell-v1','tv-text-v1','tv-titles-v1','comms-v1','home-data-v1','groceries-v1','groceries-shops-v1','groceries-cart-v1','house-v1'])     # the doorbell came after it (protocol/doorbell-v1.md), then the TV keyboard (tv-text-v1), then titles (tv-titles-v1), then messages (comms-v1)

# ---- over the real TLS transport ----------------------------------------------------------------
class LiveTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.home=Kitchen();self.room=RoomLights(kitchen(),CONFIG,self.root/'ledger.db');self.room.adapter.request=self.home.request
        self.room.confirmation_seconds=.5
        self.gateway.room_lights=self.room
        with contextlib.redirect_stdout(io.StringIO()):await self.gateway.refresh_room_lights()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.room.close()
    async def capable(self,r,w,actions=RL):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
    def ask(self,target,kind,value,**changes):return {'v':1,'type':'room_light_set','event_id':str(uuid.uuid4()),'target':target,'kind':kind,'value':value,**changes}
    async def closed(self,r):self.assertEqual(await asyncio.wait_for(r.read(),3),b'')
    async def until(self,r,kind):
        async def find():
            while True:
                frame=await self.gateway.read(r)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),5)
    async def test_the_room_after_capabilities_and_no_lighting_frame(self):
        r,w=await self.connection();await self.capable(r,w)
        frame=await self.gateway.read(r)
        self.assertEqual(frame['type'],'room_lights');self.assertEqual(set(frame),{'v','type','lights','scenes','room'})
        self.assertEqual([l['id'] for l in frame['lights']],IDS);self.assertEqual([s['id'] for s in frame['scenes']],['morning','cooking','dinner','evening','full_on'])
        self.assertNotIn('light.test',json.dumps(frame))
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual(await self.gateway.read(r),{'v':1,'type':'pong'})
        await hang_up(w)
        r,w=await self.connection();await self.capable(r,w,LS)                         # a tablet that did not ask: no frame
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual(await self.gateway.read(r),{'v':1,'type':'pong'});await hang_up(w)
    async def test_a_request_its_ack_its_result_and_the_new_room(self):
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'room_lights')
        request=self.ask('room','scene','cooking');await self.gateway.write(w,request)
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'ack','event_id':request['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(await self.until(r,'room_light_result'),{'v':1,'type':'room_light_result','event_id':request['event_id'],'execution':'state-confirmed'})
        frame=await self.until(r,'room_lights');self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['cooking'])
        self.assertEqual(len(self.home.calls),4)
        while self.gateway.light_tasks:await asyncio.sleep(.01)
        request=self.ask('corner_lamp','tone','red');await self.gateway.write(w,request)
        self.assertEqual((await self.until(r,'room_light_result'))['execution'],'state-confirmed')
        frame=await self.until(r,'room_lights');self.assertEqual(frame['lights'][3]['tone'],'red')
        self.assertEqual((frame['scenes'][1]['active'],frame['scenes'][1]['adjusted']),(True,[]))          # Cooking names no tone for the lamp
        while self.gateway.light_tasks:await asyncio.sleep(.01)
        request=self.ask('counter','level',20);await self.gateway.write(w,request)
        self.assertEqual((await self.until(r,'room_light_result'))['execution'],'state-confirmed')
        frame=await self.until(r,'room_lights');self.assertEqual(frame['scenes'][1]['adjusted'],['counter'])
        while self.gateway.light_tasks:await asyncio.sleep(.01)
        request=self.ask('corner_lamp','tone','warm')
        self.home.lights[L]=ha('off');await self.gateway.write(w,request)
        self.assertEqual((await self.until(r,'room_light_result'))['execution'],'not-sent')
        await hang_up(w)
    async def test_the_next_request_may_follow_the_result_at_once(self):
        # A tablet's request is over when it is told the result; the room is read again after
        # that, and however long that read takes, the next request is taken, not refused as busy.
        release=asyncio.Event();room=self.gateway.caps['room-lights'];refresh=room.refresh
        async def slow():
            await release.wait();await refresh()
        room.refresh=slow
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'room_lights')
        await self.gateway.write(w,self.ask('counter','level',20))
        self.assertEqual((await self.until(r,'room_light_result'))['execution'],'state-confirmed')
        second=self.ask('counter','level',30);await self.gateway.write(w,second)
        self.assertEqual(await self.until(r,'ack'),{'v':1,'type':'ack','event_id':second['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual((await self.until(r,'room_light_result'))['execution'],'state-confirmed')
        release.set();await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertEqual(self.home.overlap,False);await hang_up(w)
    async def test_what_ends_the_session_and_sends_nothing(self):
        bad=[self.ask('counter','scene','cooking'),self.ask('pantry','power',True),self.ask('room','scene','night'),self.ask('counter','level',0),
             self.ask('counter','power',True,extra=1),{k:v for k,v in self.ask('counter','power',True).items() if k!='target'},self.ask('counter','power',True,event_id='x'),
             self.ask('kitchen','mode','dim'),self.ask('counter','tone','warm'),{**self.ask('counter','power',True),'group':'room'}]
        for message in bad:
            r,w=await self.connection();await self.capable(r,w);await self.until(r,'room_lights')
            await self.gateway.write(w,message);await self.closed(r);await hang_up(w)
        r,w=await self.connection();await self.capable(r,w,LS)                        # a tablet that did not negotiate it
        await self.gateway.write(w,self.ask('counter','power',True));await self.closed(r);await hang_up(w)
        self.assertEqual(self.home.calls,[])
    async def test_a_second_request_while_one_is_outstanding_ends_the_session(self):
        self.home.slow={'script/test_kitchen_set_mode':.4}
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'room_lights')
        first=self.ask('room','scene','cooking');await self.gateway.write(w,first)
        self.assertEqual((await self.until(r,'ack'))['event_id'],first['event_id'])
        await self.gateway.write(w,self.ask('counter','power',True));await self.closed(r);await hang_up(w)
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertNotIn(('light/turn_on',{'entity_id':I}),self.home.calls)                     # the second was never sent
        self.assertEqual(self.home.calls[0],('script/test_kitchen_set_mode',{'mode':'bright','level':100}))
    async def test_a_gateway_without_the_option_never_sends_it_and_closes_on_a_request(self):
        self.gateway.room_lights=None;self.gateway.room_frame=None
        r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual(await self.gateway.read(r),{'v':1,'type':'pong'})
        await self.gateway.write(w,self.ask('counter','power',True));await self.closed(r);await hang_up(w)
        self.assertEqual(self.home.calls,[])
    async def test_a_light_set_or_a_lamp_interaction_is_not_taken_here(self):
        r,w=await self.connection();await self.capable(r,w);await self.until(r,'room_lights')
        await self.gateway.write(w,{'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'kitchen','kind':'scene','value':'cooking'});await self.closed(r);await hang_up(w)
        self.assertEqual(self.home.calls,[])
    def test_the_gateway_takes_room_lights_only_alone(self):
        lighting=argparse.Namespace(actions=argparse.Namespace(devices=frozenset()))
        with self.assertRaisesRegex(ValueError,'replace'):server.Gateway({'test-tablet':self.token},{'version':1,'title':'t','controls':[{'id':'a','type':'text','label':'A'}]},lighting,None,None,self.room)
        with self.assertRaisesRegex(ValueError,'unknown room lights device'):server.Gateway({'other-tablet':self.token},{'version':1,'title':'t','controls':[{'id':'a','type':'text','label':'A'}]},None,None,None,self.room)

class FakeHomeAssistant(http.server.BaseHTTPRequestHandler):
    """Home Assistant's REST API for the kitchen, on loopback."""
    def log_message(self,*args):pass
    def reply(self,code,body):
        raw=json.dumps(body).encode();self.send_response(code);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        if self.headers.get('Authorization')!='Bearer t' or not self.path.startswith('/api/states/'):return self.reply(401,{})
        try:self.reply(200,self.server.home.request(self.path))
        except Exception:self.reply(404,{})
    def do_POST(self):
        if self.headers.get('Authorization')!='Bearer t':return self.reply(401,{})
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.posts.append((self.path,body));self.server.home.request(self.path,body);self.reply(200,[])

class RealStartTests(unittest.IsolatedAsyncioTestCase):
    """server.py as its own process with --room-lights, against a fake Home Assistant on loopback."""
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)           # a test CA, a server leaf and a token
        self.server.close();await self.server.wait_closed()
        self.ha=http.server.ThreadingHTTPServer(('127.0.0.1',0),FakeHomeAssistant);self.ha.home=Kitchen();self.ha.posts=[]
        threading.Thread(target=self.ha.serve_forever,daemon=True).start()
        self.process=None
    async def asyncTearDown(self):
        if self.process is not None and self.process.returncode is None:
            self.process.terminate()
            try:await asyncio.wait_for(self.process.wait(),5)
            except asyncio.TimeoutError:self.process.kill();await self.process.wait()
        self.ha.shutdown();self.ha.server_close();self.tmp.cleanup()
    async def test_the_kitchens_gateway(self):
        files={'devices.json':{'test-tablet':self.token},'room.json':{'version':1,'title':'Kitchen','controls':[{'id':'status','type':'text','label':'Ready'}]},
               'lights.json':{**CONFIG,'base_url':'http://127.0.0.1:%d'%self.ha.server_port}}
        for name,content in files.items():
            path=self.root/name;path.write_text(json.dumps(content));path.chmod(0o600)
        lights=self.root/'room-lights.json';lights.write_text(EXAMPLE.read_text());lights.chmod(0o644)
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
        self.process=await asyncio.create_subprocess_exec(sys.executable,'-u','server.py','--credentials',str(self.root/'devices.json'),'--interface',str(self.root/'room.json'),
            '--cert',str(self.cert),'--key',str(self.key),'--bind','127.0.0.1','--port',str(port),'--home-assistant-config',str(self.root/'lights.json'),
            '--light-ledger',str(self.root/'light-actions.sqlite3'),'--room-lights',str(lights),cwd=HERE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        async def listening():
            while True:
                line=await self.process.stdout.readline()
                if not line:return False
                if b'gateway_listening' in line:return True
        self.assertTrue(await asyncio.wait_for(listening(),20))
        async def drain():
            while await self.process.stdout.readline():pass
        drainer=asyncio.create_task(drain())
        context=ssl.create_default_context(cafile=str(self.ca))
        reader,writer=await asyncio.open_connection('127.0.0.1',port,ssl=context,server_hostname='localhost')
        gateway=server.Gateway({'test-tablet':self.token},files['room.json'])            # only for its frame reader and writer
        await gateway.write(writer,{'v':1,'type':'hello','device_id':'test-tablet','token':self.token})
        await gateway.write(writer,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':RL})
        seen=[]
        async def until(kind):
            while True:
                frame=await gateway.read(reader);seen.append(frame['type'])
                if frame['type']==kind:return frame
        frame=await asyncio.wait_for(until('room_lights'),15)
        self.assertEqual([l['id'] for l in frame['lights']],IDS);self.assertNotIn('lighting',seen);self.assertNotIn('light_groups',seen)
        event=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'room_light_set','event_id':event,'target':'room','kind':'scene','value':'cooking'})
        result=await asyncio.wait_for(until('room_light_result'),20)
        self.assertEqual(result,{'v':1,'type':'room_light_result','event_id':event,'execution':'state-confirmed'})
        self.assertEqual(self.ha.posts,[('/api/services/script/test_kitchen_set_mode',{'mode':'bright','level':100}),('/api/services/light/turn_on',{'entity_id':I,'brightness_pct':80}),
                                        ('/api/services/light/turn_on',{'entity_id':D,'brightness_pct':30}),('/api/services/light/turn_on',{'entity_id':F,'brightness_pct':30})])
        await hang_up(writer);drainer.cancel()

if __name__=='__main__':unittest.main()
