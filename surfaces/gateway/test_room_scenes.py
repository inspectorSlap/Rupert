"""Whole-room scenes (--room-scenes), their seasons, and the ceiling group (--light-ceiling-group).

Every test here is local: a fake Home Assistant, and the real TLS transport on loopback with a
Python client or, with RUPERT_PROBE, the Qt client. Nothing here says anything about a real
lamp, dimmer or tablet: the levels and tones are placeholders, and whether the lamps take a
level and a tone in one group request, or the dimmer reports the level it was given, is
untried here.
"""
import argparse,asyncio,contextlib,copy,datetime,io,json,os,subprocess,sys,tempfile,time,unittest,uuid
from pathlib import Path
import server,test_transport,test_room_options
import light_groups
from lighting import Lighting
from light_actions import SecondAttempt
from light_groups import (LightGroups,SCENES,SCENE_TONES,TONES,bind_room_scenes,ceiling_light,in_season,load_room_scenes,parse_date,
                          parse_room_scenes,resolve_date,scenes_on,season_window,thanksgiving)
from test_light_groups import A,B,ROOM,CONFIG,FakeHome,ha,hang_up
from test_room_options import R,G,T,HERE,start

W='light.test_wall'
THREE={**CONFIG,'bindings':{'lamp_a':A,'lamp_b':B,'wall':W},'labels':{'lamp_a':'A','lamp_b':'B','wall':'Wall'}}
LAMPS=('lamp_a','lamp_b')
EXAMPLE=Path(HERE)/'examples'/'familyroom-scenes.json'
IN=datetime.date(2026,12,9);OUT=datetime.date(2026,11,26)       # Thanksgiving 2026 is the last day out
BASE=['chill','movie','project','all_off'];XMAS=['xmas_red_green','xmas_white','xmas_green_red']

def scenes_file(**changes):
    """The example file, with the lamps named as these tests' configuration names them."""
    obj=json.loads(EXAMPLE.read_text().replace('familyroom_left','lamp_a').replace('familyroom_right','lamp_b'))
    obj.update(changes);return obj
def room(ceiling=True,**changes):return parse_room_scenes(scenes_file(**changes),ceiling)
def quiet(fn,*args):
    with contextlib.redirect_stdout(io.StringIO()):return fn(*args)

class Home(FakeHome):
    """FakeHome with the room's dimmer beside its two lamps. Writes down, at every service
    request, what every light reported just before it, and when it was made."""
    def __init__(self):
        super().__init__();self.lamps[W]=ha('on',brightness=64);self.before=[];self.times=[]
        self.deaf={}            # entity -> how many of its next service requests are ignored
    def request(self,path,payload=None,timeout=5):
        if payload is not None:
            self.before.append((payload['entity_id'],copy.deepcopy(self.lamps)));self.times.append(time.monotonic())
            if self.deaf.get(payload['entity_id'],0)>0:
                self.deaf[payload['entity_id']]-=1;self.calls.append((path.rsplit('/',1)[1],payload));return []
        return super().request(path,payload,timeout)
    def all_on(self):
        for entity in (A,B):self.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def report(self,entity):
        return light_groups.lamp_state({'entity_id':entity,**self.lamps[entity]},entity)

# ---- the file -----------------------------------------------------------------------------------
class ParseTests(unittest.TestCase):
    def test_the_example_file(self):
        parsed=load_room_scenes(str(EXAMPLE),True)
        self.assertEqual([s['id'] for s in parsed['scenes']],BASE+XMAS)
        self.assertEqual({s['id']:(s['level'],s['tone'],s['ceiling']) for s in parsed['scenes'][:4]},
                         {'chill':(60,'warm',50),'movie':(25,'warm',0),'project':(80,'neutral',100),'all_off':(0,None,0)})
        self.assertEqual(parsed['scenes'][4]['tones'],{'familyroom_left':'red','familyroom_right':'green'})
        self.assertEqual((parsed['scenes'][5]['tone'],parsed['scenes'][5]['tones']),('white',None))
        self.assertEqual(parsed['scenes'][6]['tones'],{'familyroom_left':'green','familyroom_right':'red'})
        self.assertEqual({s['season'] for s in parsed['scenes']},{None,'christmas'})
        for s in parsed['scenes']:self.assertRegex(s['id'],'^[a-z][a-z0-9_]{0,23}$')       # what a tablet takes
        bind_room_scenes(parsed,{'familyroom_left':A,'familyroom_right':B})
        with self.assertRaisesRegex(ValueError,'ceiling is set only'):load_room_scenes(str(EXAMPLE),False)
    def test_the_same_tone_for_every_lamp_is_one_tone(self):
        obj=scenes_file();obj['scenes'][4]['lamps']['tones']={'lamp_a':'red','lamp_b':'red'}
        scene=parse_room_scenes(obj,True)['scenes'][4];self.assertEqual((scene['tone'],scene['tones']),('red',None))
    def test_without_a_ceiling(self):
        obj=scenes_file()
        for scene in obj['scenes']:del scene['ceiling']
        self.assertTrue(all(s['ceiling'] is None for s in parse_room_scenes(obj,False)['scenes']))
        with self.assertRaisesRegex(ValueError,'every scene has ceiling'):parse_room_scenes(obj,True)
    def test_anything_else_is_refused(self):
        def scene(**changes):return {'id':'chill','lamps':{'level':60},'ceiling':{'level':50},**changes}
        def file(*scenes,**top):return {'version':1,'scenes':list(scenes),**top}
        bad=[None,[],'x',{'version':1},{'scenes':[scene()]},file(scene(),version=2),file(scene(),version=True),file(scene(),version='1'),file(scene(),extra=1),
             file(),{'version':1,'scenes':{}},file(*[scene(id='s%d'%n) for n in range(33)]),
             file(scene(extra=1)),file({'id':'chill','ceiling':{'level':5}}),file(scene(id='Chill')),file(scene(id='1x')),file(scene(id='a'*25)),file(scene(id='a-b')),
             file(scene(id=7)),file(scene(),scene()),
             file(scene(lamps={})),file(scene(lamps={'level':101})),file(scene(lamps={'level':-1})),file(scene(lamps={'level':True})),file(scene(lamps={'level':50.0})),
             file(scene(lamps={'level':'50'})),file(scene(lamps={'level':None})),file(scene(lamps=[60])),file(scene(lamps={'level':60,'kelvin':2700})),
             file(scene(lamps={'level':60,'tone':'amber'})),file(scene(lamps={'level':60,'tone':None})),file(scene(lamps={'level':60,'tone':['red']})),
             file(scene(lamps={'level':60,'tone':'WARM'})),file(scene(lamps={'level':0,'tone':'warm'})),file(scene(lamps={'level':60,'rgb_color':[1,2,3]})),
             file(scene(lamps={'level':60,'tone':'red','tones':{'lamp_a':'red','lamp_b':'green'}})),file(scene(lamps={'level':0,'tones':{'lamp_a':'red','lamp_b':'green'}})),
             file(scene(lamps={'level':60,'tones':{'lamp_a':'red'}})),file(scene(lamps={'level':60,'tones':{'lamp_a':'red','Lamp_b':'green'}})),
             file(scene(lamps={'level':60,'tones':{'lamp_a':'red','lamp_b':'teal'}})),file(scene(lamps={'level':60,'tones':{'lamp_a':'red','lamp_b':None}})),
             file(scene(lamps={'level':60,'tones':['red','green']})),file(scene(lamps={'level':60,'tones':{'a':'red','b':'red','c':'red','d':'green'}})),
             file(scene(ceiling=None)),file(scene(ceiling={})),file(scene(ceiling={'level':101})),file(scene(ceiling={'level':50,'tone':'warm'})),file(scene(ceiling=50)),
             file(scene(ceiling={'level':True})),file({'id':'chill','lamps':{'level':60}}),
             file(scene(season='christmas')),file(scene(season=None)),file(scene(season=['x']),seasons={'x':{'from':'12-01','to':'12-31'}}),
             file(scene(),seasons={'christmas':{'from':'12-01','to':'12-31'}}),                                                   # a season nothing uses
             file(scene(season='Xmas'),seasons={'Xmas':{'from':'12-01','to':'12-31'}}),file(scene(season='x'),seasons={'x':{'from':'12-01'}}),
             file(scene(season='x'),seasons={'x':{'from':'12-01','to':'12-31','by':'01-01'}}),file(scene(season='x'),seasons={'x':['12-01','12-31']}),
             file(scene(season='x'),seasons=[]),file(*[scene(id='s%d'%n,season='x%d'%n) for n in range(9)],seasons={'x%d'%n:{'from':'12-01','to':'12-31'} for n in range(9)}),
             file(*[scene(id='s%d'%n) for n in range(9)])]
        for obj in bad:
            with self.assertRaises(ValueError,msg=repr(obj)[:200]):parse_room_scenes(obj,True)
    def test_dates(self):
        for good,year,day in (('12-25',2026,'2026-12-25'),('12-25+7',2026,'2027-01-01'),('thanksgiving+1',2026,'2026-11-27'),('thanksgiving',2027,'2027-11-25'),
                              ('11-thu-4',2028,'2028-11-23'),('05-mon-last',2026,'2026-05-25'),('09-mon-1',2026,'2026-09-07'),('01-05-10',2027,'2026-12-26'),
                              ('02-28',2028,'2028-02-28'),('12-31+90',2026,'2027-03-31'),('01-01-90',2026,'2025-10-03'),('10-sun-last',2026,'2026-10-25')):
            self.assertEqual(resolve_date(parse_date(good),year).isoformat(),day,good)
        for bad in ('','12-25 ','12/25','1-25','13-01','00-10','12-32','02-29','04-31','12-25+91','12-25-91','12-25+007','12-25+','12-25++1','11-thu-5','11-thu-0',
                    '11-thursday-4','11-Thu-4','Thanksgiving','thanksgiving+1+1','xmas','easter',None,7,['12-25']):
            with self.assertRaises(ValueError,msg=repr(bad)):parse_date(bad)
    def test_the_most_scenes_on_any_day_is_eight(self):
        def file(seasons,counts):
            scenes=[{'id':'base%d'%n,'lamps':{'level':10}} for n in range(counts[0])]
            for name,n in counts[1].items():scenes+=[{'id':'%s%d'%(name,k),'season':name,'lamps':{'level':10}} for k in range(n)]
            return {'version':1,'seasons':seasons,'scenes':scenes}
        apart={'christmas':{'from':'thanksgiving+1','to':'12-25+7'},'halloween':{'from':'10-24','to':'10-31+7'},'summer':{'from':'07-01','to':'07-31'}}
        # Ten in the file, never more than seven on one day: taken.
        self.assertEqual(len(parse_room_scenes(file(apart,(4,{'christmas':3,'halloween':3,'summer':1})),False)['scenes']),11)
        # One day too many: the day after Halloween's week ends is Nov 7; Thanksgiving+1 is never before Nov 23.
        close={'christmas':{'from':'thanksgiving+1','to':'12-25+7'},'late':{'from':'11-20','to':'11-30'}}
        with self.assertRaisesRegex(ValueError,'at most 8 scenes on any one day'):parse_room_scenes(file(close,(4,{'christmas':3,'late':2})),False)
        self.assertEqual(len(parse_room_scenes(file(close,(4,{'christmas':3,'late':1})),False)['scenes']),8)
        # Thanksgiving falls on Nov 22 at the earliest: a season to Nov 22 never meets one from the day after.
        early={'christmas':{'from':'thanksgiving+1','to':'12-25+7'},'early':{'from':'11-15','to':'11-22'}}
        self.assertEqual(len(parse_room_scenes(file(early,(4,{'christmas':3,'early':2})),False)['scenes']),9)
        early['early']['to']='11-23'
        with self.assertRaisesRegex(ValueError,'at most 8'):parse_room_scenes(file(early,(4,{'christmas':3,'early':2})),False)
    def test_the_lamps_named_for_each_tone_are_the_lamp_group(self):
        parsed=room()
        bind_room_scenes(parsed,{'lamp_a':A,'lamp_b':B})
        for lamps in ({'lamp_a':A},{'lamp_a':A,'lamp_c':B},{'lamp_a':A,'lamp_b':B,'wall':W}):
            with self.assertRaisesRegex(ValueError,'tones names every lamp',msg=lamps):bind_room_scenes(parsed,lamps)
    def test_the_ceiling_light_is_the_one_light_outside_the_lamp_group(self):
        self.assertEqual(ceiling_light(THREE['bindings'],{'lamp_a':A,'lamp_b':B}),('wall',W))
        for lamps in (CONFIG['bindings'],THREE['bindings'],{'lamp_a':A}):
            bindings=THREE['bindings'] if lamps is not CONFIG['bindings'] else CONFIG['bindings']
            with self.assertRaises(ValueError,msg=lamps):ceiling_light(bindings,lamps)
    def test_the_file_itself(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'scenes.json'
            def write(text,mode=0o644):path.write_text(text);path.chmod(mode)
            write(EXAMPLE.read_text());self.assertEqual(len(load_room_scenes(str(path),True)['scenes']),7)
            write(EXAMPLE.read_text(),0o600);load_room_scenes(str(path),True)         # owner-only is fine too
            for text,mode,why in ((EXAMPLE.read_text(),0o664,'written by others'),(EXAMPLE.read_text(),0o646,'written by others'),('{',0o644,'not JSON'),
                                  ('{"version":1,"version":1,"scenes":[{"id":"a","lamps":{"level":1}}]}',0o644,'twice'),
                                  ('{"version":1,"scenes":[{"id":"a","lamps":{"level":NaN}}]}',0o644,'not a number'),
                                  (' '*16385,0o644,'more than 16384 bytes'),('\xff',0o644,'not JSON')):
                write(text,mode)
                with self.assertRaisesRegex(ValueError,'^room scenes: .*'+why):load_room_scenes(str(path),False)
            path.unlink();os.symlink(EXAMPLE,path)
            with self.assertRaisesRegex(ValueError,'not a plain file'):load_room_scenes(str(path),True)
            with self.assertRaisesRegex(ValueError,'no such file'):load_room_scenes(str(Path(tmp)/'absent'),True)
            with self.assertRaisesRegex(ValueError,'not a plain file'):load_room_scenes(tmp,True)
    def test_the_holiday_white_is_not_a_room_tone(self):
        self.assertFalse(set(SCENE_TONES)&set(TONES));self.assertNotIn('white',TONES)
        for name,fields in SCENE_TONES.items():self.assertRegex(name,'^[a-z]{1,16}$');self.assertEqual(len(fields),1)
        self.assertLessEqual(len(TONES),16)

# ---- seasons ------------------------------------------------------------------------------------
class SeasonTests(unittest.TestCase):
    def test_thanksgiving(self):
        for year,day in ((2024,28),(2025,27),(2026,26),(2027,25),(2028,23),(2029,22),(2030,28),(2031,27),(2032,25),(2033,24)):
            self.assertEqual(thanksgiving(year),datetime.date(year,11,day))
            self.assertEqual(thanksgiving(year).weekday(),3)
    def test_christmas_is_the_day_after_thanksgiving_to_a_week_after_christmas(self):
        christmas=room()['seasons']['christmas']
        for year in range(2024,2034):
            first,last=season_window(christmas,year)
            self.assertEqual((first,last),(thanksgiving(year)+datetime.timedelta(days=1),datetime.date(year+1,1,1)))
            one=datetime.timedelta(days=1)
            for day,inside in ((thanksgiving(year),False),(first,True),(datetime.date(year,12,1),True),(datetime.date(year,12,25),True),
                               (datetime.date(year,12,31),True),(datetime.date(year+1,1,1),True),(datetime.date(year+1,1,2),False),(datetime.date(year,7,4),False)):
                self.assertEqual(in_season(christmas,day),inside,day)
    def test_a_window_that_crosses_new_year_without_an_offset(self):
        season=(parse_date('12-20'),parse_date('01-05'))
        for day,inside in (('2026-12-19',False),('2026-12-20',True),('2026-12-31',True),('2027-01-01',True),('2027-01-05',True),('2027-01-06',False),('2027-06-01',False)):
            self.assertEqual(in_season(season,datetime.date.fromisoformat(day)),inside,day)
        self.assertEqual(season_window(season,2026),(datetime.date(2026,12,20),datetime.date(2027,1,5)))
    def test_a_window_moved_into_the_year_before(self):
        season=(parse_date('01-05-10'),parse_date('01-10'))          # Dec 26 to Jan 10
        for day,inside in (('2026-12-25',False),('2026-12-26',True),('2026-12-28',True),('2027-01-10',True),('2027-01-11',False)):
            self.assertEqual(in_season(season,datetime.date.fromisoformat(day)),inside,day)
    def test_the_scenes_of_a_day(self):
        parsed=room()
        for day,ids in (('2026-11-26',BASE),('2026-11-27',BASE+XMAS),('2026-12-25',BASE+XMAS),('2027-01-01',BASE+XMAS),('2027-01-02',BASE),
                        ('2027-11-25',BASE),('2027-11-26',BASE+XMAS),('2028-11-23',BASE),('2028-11-24',BASE+XMAS),('2026-07-04',BASE)):
            self.assertEqual(scenes_on(parsed,datetime.date.fromisoformat(day)),ids,day)

# ---- the second attempt, one per part -----------------------------------------------------------
class PartAttemptTests(unittest.TestCase):
    def test_each_part_once_and_never_twice(self):
        second=SecondAttempt();second.received('one');second.current='one'
        self.assertIsNone(second.refusal('lamps'));second.repeat('lamps')
        self.assertEqual(second.refusal('lamps'),'already-repeated');self.assertIsNone(second.refusal('ceiling'))
        self.assertIsNone(second.refusal())                              # the command as one step is its own
        second.repeat('ceiling');self.assertEqual(second.refusal('ceiling'),'already-repeated')
        second.received('two');self.assertEqual(second.refusal('other'),'newer-command')
        second.finished('one');self.assertEqual(second.repeated,set())
        second.current='two';second.repeat();second.repeat('x');second.finished('two');self.assertEqual(second.repeated,set())

# ---- the gateway's room -------------------------------------------------------------------------
class RoomCase(unittest.TestCase):
    entity=ROOM
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=Home()
        self.lighting=Lighting(THREE,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'familyroom',self.entity,None,LAMPS,room(),'familyroom_ceiling')
        self.groups.confirmation_seconds=.3;self.groups.today=lambda:IN
        self.second=self.lighting.adapter.second;self.second.seconds=.3
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def ask(self,kind,value,event=None,noted=False,group=None):
        event=event or str(uuid.uuid4())
        if noted:self.second.received(event)
        try:return quiet(self.groups.handle,'test-tablet',event,kind,value,group)
        finally:self.second.finished(event)
    def ceiling(self,kind,value,event=None,**given):return self.ask(kind,value,event,group='familyroom_ceiling',**given)
    def entities(self):return [p['entity_id'] for _,p in self.home.calls]

class FrameTests(RoomCase):
    def test_two_rows_and_the_days_scenes(self):
        frame=self.groups.frame()
        self.assertEqual([g['id'] for g in frame['groups']],['familyroom','familyroom_ceiling'])
        self.assertEqual(frame['groups'][1],{'id':'familyroom_ceiling','available':True,'dimmable':True,'any_on':True,'level':25,'mixed':False,
                                             'tone':None,'tones':[],'switchable':True,'all_on':True})
        lamp_row=frame['groups'][0];self.assertEqual(len(lamp_row),10);self.assertEqual(lamp_row['tones'],list(TONES))
        self.assertEqual([(s['id'],s['available'],s['active']) for s in frame['scenes']],[(n,True,False) for n in BASE+XMAS])
        self.assertNotIn('light.',json.dumps(frame));self.assertNotIn('white',frame['groups'][0]['tones'])
        self.groups.today=lambda:OUT
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes']],BASE)
    def test_within_what_the_tablet_takes_on_every_day_of_a_year(self):
        day=datetime.date(2026,1,1)
        while day.year==2026:
            self.groups.today=lambda day=day:day;frame=self.groups.frame()
            self.assertLessEqual(len(frame['groups']),2);self.assertLessEqual(len(frame['scenes']),8)
            day+=datetime.timedelta(days=30)
    def test_the_ceiling_row_says_only_what_the_dimmer_reports(self):
        self.home.lamps[W]=ha('off');row=self.groups.frame()['groups'][1]
        self.assertEqual((row['available'],row['any_on'],row['level'],row['all_on'],row['switchable']),(True,False,None,False,True))
        self.home.lamps[W]=ha('on');row=self.groups.frame()['groups'][1]
        self.assertEqual((row['any_on'],row['level']),(True,None))                     # on, no brightness reported: none claimed
        self.home.lamps[W]=ha('unavailable');frame=self.groups.frame();row=frame['groups'][1]
        self.assertEqual((row['available'],row['any_on'],row['level'],row['switchable'],row['all_on']),(False,False,None,False,False))
        self.assertTrue(frame['groups'][0]['available'])                               # the lamps' own row is not the ceiling's
        self.assertFalse(any(s['available'] or s['active'] for s in frame['scenes']))  # a whole-room scene needs the whole room
    def test_a_scene_is_active_only_when_the_lamps_and_the_ceiling_report_it(self):
        self.assertEqual(self.ask('scene','chill'),{'execution':'state-confirmed'})
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],['chill'])
        self.home.lamps[W]=ha('on',brightness=round(70*255/100));self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],[])
        self.home.lamps[W]=ha('on',brightness=round(51*255/100));self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],['chill'])
        self.home.lamps[A]['attributes']['color_temp_kelvin']=4000                       # a lamp's tone moved
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],[])
        self.assertEqual(self.ask('scene','xmas_red_green'),{'execution':'state-confirmed'})
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],['xmas_red_green'])
        self.assertEqual(self.ask('scene','xmas_green_red'),{'execution':'state-confirmed'})
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],['xmas_green_red'])
        self.assertEqual(self.ask('scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual([s['id'] for s in self.groups.frame()['scenes'] if s['active']],['all_off'])
    def test_out_of_season_a_holiday_scene_does_not_exist(self):
        self.groups.today=lambda:OUT
        for name in XMAS:
            self.assertFalse(self.groups.valid('scene',name))
            with self.assertRaises(ValueError):self.ask('scene',name)
        self.assertEqual(self.home.calls,[])
        self.assertEqual(self.lighting.actions.db.execute('SELECT COUNT(*) FROM actions').fetchone()[0],0)
        self.groups.today=lambda:IN;self.assertTrue(self.groups.valid('scene','xmas_white'))
    def test_no_lamp_only_scene_is_left(self):
        for name in SCENES:
            if name not in BASE:self.assertFalse(self.groups.valid('scene',name),name)
        self.assertEqual(self.groups.scenes,{})

class ExecutionTests(RoomCase):
    def test_lamps_first_then_the_ceiling_each_one_request(self):
        for name,calls in (('chill',[('turn_on',{'entity_id':ROOM,'brightness_pct':60,'color_temp_kelvin':2700}),('turn_on',{'entity_id':W,'brightness_pct':50})]),
                           ('movie',[('turn_on',{'entity_id':ROOM,'brightness_pct':25,'color_temp_kelvin':2700}),('turn_off',{'entity_id':W})]),
                           ('project',[('turn_on',{'entity_id':ROOM,'brightness_pct':80,'color_temp_kelvin':4000}),('turn_on',{'entity_id':W,'brightness_pct':100})]),
                           ('xmas_white',[('turn_on',{'entity_id':ROOM,'brightness_pct':100,'color_temp_kelvin':5000}),('turn_off',{'entity_id':W})])):
            self.home.calls.clear();self.home.before.clear()
            self.assertEqual(self.ask('scene',name),{'execution':'state-confirmed'},name)
            self.assertEqual(self.home.calls,calls,name)
            # The ceiling's request left only once both lamps reported the scene: never together.
            scene=self.groups.scene_ids[name]
            lamps_then={e:light_groups.lamp_state({'entity_id':e,**self.home.before[1][1][e]},e) for e in (A,B)}
            self.assertTrue(all(light_groups.lamp_is(s,scene['level'],scene['tone']) for s in lamps_then.values()),name)
    def test_all_off_takes_the_whole_room(self):
        self.home.all_on()
        self.assertEqual(self.ask('scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM}),('turn_off',{'entity_id':W})])
        self.assertEqual([self.home.lamps[e]['state'] for e in (A,B,W)],['off']*3)
        # One lamp lit: the lamps' part goes to that lamp, as room off always has; then the ceiling.
        self.home.lamps[B]=ha('on',brightness=128);self.home.lamps[W]=ha('on',brightness=128);self.home.calls.clear()
        self.assertEqual(self.ask('scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':B}),('turn_off',{'entity_id':W})])
    def test_a_tone_per_lamp_is_one_request_per_lamp_one_after_the_other(self):
        self.assertEqual(self.ask('scene','xmas_red_green'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':100,'rgb_color':[255,0,0]}),
                                          ('turn_on',{'entity_id':B,'brightness_pct':100,'rgb_color':[0,255,0]}),('turn_off',{'entity_id':W})])
        # B's request left only once A reported red, and the ceiling's once B reported green.
        a_then=light_groups.lamp_state({'entity_id':A,**self.home.before[1][1][A]},A);self.assertTrue(light_groups.lamp_is(a_then,100,'red'))
        b_then=light_groups.lamp_state({'entity_id':B,**self.home.before[2][1][B]},B);self.assertTrue(light_groups.lamp_is(b_then,100,'green'))
        self.home.calls.clear()
        self.assertEqual(self.ask('scene','xmas_green_red'),{'execution':'state-confirmed'})
        self.assertEqual(self.entities(),[A,B,W])
        self.assertEqual([p.get('rgb_color') for _,p in self.home.calls[:2]],[[0,255,0],[255,0,0]])
    def test_never_closer_than_the_pacing_interval(self):
        self.groups.spacing=.25
        self.assertEqual(self.ask('scene','xmas_red_green'),{'execution':'state-confirmed'})
        gaps=[b-a for a,b in zip(self.home.times,self.home.times[1:])]
        self.assertEqual(len(gaps),2);self.assertTrue(all(g>=.24 for g in gaps),gaps)
    def test_a_light_off_at_the_wall_is_skipped_and_the_rest_carried_out(self):
        # One lamp shut off by hand must not make the whole room's request fail.
        for entity,others in ((A,[B,W]),(B,[A,W]),(W,[ROOM])):
            for name in ('chill','xmas_red_green'):
                self.home=Home();self.lighting.adapter.request=self.home.request;self.home.lamps[entity]=ha('unavailable')
                self.assertEqual(self.ask('scene',name),{'execution':'state-confirmed'},(entity,name))
                self.assertNotIn(entity,self.entities(),(entity,name))
                if name=='chill':self.assertEqual(self.entities(),others,(entity,name))
        self.home=Home();self.lighting.adapter.request=self.home.request
        for entity in (A,B,W):self.home.lamps[entity]=ha('unavailable')
        self.assertEqual(self.ask('scene','chill'),{'execution':'not-sent'});self.assertEqual(self.home.calls,[])
        self.home=Home();self.lighting.adapter.request=self.home.request;self.home.room='unavailable'
        self.assertEqual(self.ask('scene','chill'),{'execution':'not-sent'});self.assertEqual(self.home.calls,[])
    def test_one_second_attempt_for_each_part(self):
        self.home.deaf={ROOM:1,W:1}
        self.assertEqual(self.ask('scene','chill',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.entities(),[ROOM,ROOM,W,W])
        self.home=Home();self.lighting.adapter.request=self.home.request;self.home.deaf={A:1,B:1,W:1}
        self.assertEqual(self.ask('scene','xmas_red_green',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.entities(),[A,A,B,B,W,W])
        self.home=Home();self.lighting.adapter.request=self.home.request;self.home.deaf={W:1}
        self.assertEqual(self.ask('scene','chill',noted=True),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.entities(),[ROOM,W,W])
    def test_never_a_third(self):
        self.home.deaf={ROOM:99,W:99}
        self.assertEqual(self.ask('scene','chill',noted=True),{'execution':'unknown','attempts':2})
        self.assertEqual(self.entities(),[ROOM,ROOM,W,W])                 # the ceiling still has its turn after the lamps did not follow
        self.home=Home();self.lighting.adapter.request=self.home.request;self.home.deaf={B:99}
        self.assertEqual(self.ask('scene','xmas_red_green',noted=True),{'execution':'unknown','attempts':2})
        self.assertEqual(self.entities(),[A,B,B,W])
    def test_not_noted_or_switched_off_it_is_sent_once(self):
        self.home.deaf={ROOM:99,W:99}
        self.assertEqual(self.ask('scene','chill'),{'execution':'unknown'});self.assertEqual(self.entities(),[ROOM,W])
        self.second.enabled=False;self.home.calls.clear()
        self.assertEqual(self.ask('scene','chill',noted=True),{'execution':'unknown'});self.assertEqual(self.entities(),[ROOM,W])
    def test_a_refused_request_is_not_sent_again_and_the_next_part_still_has_its_turn(self):
        self.home.fail={ROOM}
        self.assertEqual(self.ask('scene','chill',noted=True),{'execution':'unknown'})
        self.assertEqual(self.entities(),[ROOM,W]);self.assertEqual(self.home.lamps[W]['attributes']['brightness'],round(50*255/100))
    def test_the_ledger(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.ask('scene','chill',event),{'execution':'state-confirmed'})
        stored=self.lighting.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(event,)).fetchone()[0]
        self.assertEqual(stored,json.dumps(['group','familyroom','scene','chill',sorted([A,B,W])],separators=(',',':')))
        sent=len(self.home.calls)
        self.assertEqual(self.ask('scene','chill',event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),sent)
        with self.assertRaisesRegex(ValueError,'conflicting'):self.ask('scene','movie',event)
        with self.assertRaisesRegex(ValueError,'conflicting'):self.ceiling('level',40,event)
        self.assertEqual(len(self.home.calls),sent)

class CeilingTests(RoomCase):
    def test_level_only_while_it_is_on(self):
        self.assertEqual(self.ceiling('level',40),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':W,'brightness_pct':40})])
        self.home.lamps[W]=ha('off');self.home.calls.clear()
        self.assertEqual(self.ceiling('level',40),{'execution':'not-sent'});self.assertEqual(self.home.calls,[])
        self.home.lamps[W]=ha('unavailable')
        self.assertEqual(self.ceiling('level',40),{'execution':'not-sent'});self.assertEqual(self.ceiling('power',True),{'execution':'not-sent'})
        self.assertEqual(self.home.calls,[])
    def test_power(self):
        self.assertEqual(self.ceiling('power',False),{'execution':'state-confirmed'})
        self.assertEqual(self.ceiling('power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':W}),('turn_on',{'entity_id':W})])
        self.assertEqual(self.home.lamps[A]['state'],'on');self.assertEqual(self.home.lamps[B]['state'],'off')     # the lamps as they were
    def test_only_level_and_power_for_it(self):
        for kind,value in (('tone','warm'),('level',0),('level',101),('level',40.0),('level',True),('power',1),('power','on'),('scene','chill'),('scene','all_off'),('rgb',[1,2,3])):
            self.assertFalse(self.groups.valid_for('familyroom_ceiling',kind,value),(kind,value))
            with self.assertRaises(ValueError,msg=(kind,value)):self.ceiling(kind,value)
        for group in ('kitchen','familyroom_main','wall','',None,7):
            self.assertFalse(self.groups.valid_for(group,'level',40),group)
        self.assertTrue(self.groups.valid_for('familyroom','scene','chill'));self.assertTrue(self.groups.valid_for('familyroom','tone','warm'))
        self.assertEqual(self.home.calls,[])
    def test_one_second_attempt(self):
        self.home.deaf={W:1}
        self.assertEqual(self.ceiling('level',40,noted=True),{'execution':'state-confirmed','attempts':2});self.assertEqual(self.entities(),[W,W])
        self.home.deaf={W:99};self.home.calls.clear()
        self.assertEqual(self.ceiling('power',False,noted=True),{'execution':'unknown','attempts':2});self.assertEqual(self.entities(),[W,W])
        self.home.calls.clear()
        self.assertEqual(self.ceiling('power',False),{'execution':'unknown'});self.assertEqual(self.entities(),[W])
    def test_the_ledger_and_the_lamps_untouched(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.ceiling('level',40,event),{'execution':'state-confirmed'})
        stored=self.lighting.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(event,)).fetchone()[0]
        self.assertEqual(stored,json.dumps(['group','familyroom_ceiling','level',40,[W]],separators=(',',':')))
        self.assertEqual(self.ceiling('level',40,event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),1)
        with self.assertRaisesRegex(ValueError,'conflicting'):self.ask('level',40,event)          # the lamps' level, same id
        self.assertFalse(any(p['entity_id'] in (A,B,ROOM) for _,p in self.home.calls))
    def test_the_lamp_groups_own_requests_are_as_they_were(self):
        self.home.all_on()
        for kind,value,call in (('level',60,('turn_on',{'entity_id':ROOM,'brightness_pct':60})),('tone','warm',('turn_on',{'entity_id':ROOM,'color_temp_kelvin':2700})),
                                ('power',False,('turn_off',{'entity_id':ROOM}))):
            self.home.calls.clear();self.assertEqual(self.ask(kind,value),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[call])
        self.assertEqual(self.home.lamps[W],ha('on',brightness=64))

class ConstructionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=Home()
        self.lighting=Lighting(THREE,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def test_what_is_refused(self):
        parsed=room()
        for args,why in (((ROOM,None,LAMPS,None,'familyroom_ceiling'),'needs whole-room scenes'),((ROOM,{'a':1},LAMPS,parsed,'familyroom_ceiling'),'not both'),
                         ((None,None,LAMPS,parsed,'familyroom_ceiling'),'room entity'),((ROOM,None,LAMPS,parsed,'familyroom'),'an id of its own'),
                         ((ROOM,None,LAMPS,parsed,'Ceiling'),'an id of its own'),((ROOM,None,LAMPS,parsed,None),'every scene sets the ceiling'),
                         ((ROOM,None,LAMPS,room(False,seasons={},scenes=[{'id':'a','lamps':{'level':1}}]),'familyroom_ceiling'),'every scene sets the ceiling'),
                         ((ROOM,None,('lamp_a','lamp_b','wall'),parsed,'familyroom_ceiling'),'tones names every lamp'),
                         ((ROOM,None,('lamp_a',),room(seasons={},scenes=[{'id':'a','lamps':{'level':1},'ceiling':{'level':1}}]),'familyroom_ceiling'),'exactly one light')):
            with self.assertRaisesRegex(ValueError,why,msg=args[3:]):LightGroups(self.lighting,'familyroom',*args)
    def test_the_bedroom_as_it_was(self):
        with tempfile.TemporaryDirectory() as tmp:
            home=FakeHome();lighting=Lighting(CONFIG,Path(tmp)/'ledger.db');lighting.adapter.request=home.request
            try:
                groups=LightGroups(lighting,'room',ROOM);groups.confirmation_seconds=.3
                self.assertEqual((groups.room,groups.ceiling,groups.ceiling_id,groups.scenes),(None,None,None,SCENES))
                frame=groups.frame();self.assertEqual(len(frame['groups']),1);self.assertEqual([s['id'] for s in frame['scenes']],list(SCENES))
                self.assertEqual(frame,light_groups.summarize('room',groups.read(),True,SCENES))
                self.assertFalse(groups.valid_for('room_ceiling','level',40));self.assertTrue(groups.valid_for('room','scene','night'))
                event=str(uuid.uuid4())
                self.assertEqual(quiet(groups.handle,'test-tablet',event,'scene','night'),{'execution':'state-confirmed'})
                self.assertEqual(home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':5})])
                stored=lighting.actions.db.execute('SELECT canonical FROM actions WHERE event=?',(event,)).fetchone()[0]
                self.assertEqual(stored,json.dumps(['group','room','scene','night',sorted([A,B])],separators=(',',':')))
            finally:lighting.close()
    def test_whole_room_scenes_without_a_ceiling(self):
        obj=scenes_file()
        for scene in obj['scenes']:del scene['ceiling']
        with tempfile.TemporaryDirectory() as tmp:
            home=FakeHome();lighting=Lighting(CONFIG,Path(tmp)/'ledger.db');lighting.adapter.request=home.request
            try:
                groups=LightGroups(lighting,'room',ROOM,None,None,parse_room_scenes(obj,False));groups.confirmation_seconds=.3;groups.today=lambda:IN
                frame=groups.frame();self.assertEqual(len(frame['groups']),1);self.assertEqual([s['id'] for s in frame['scenes']],BASE+XMAS)
                self.assertEqual(quiet(groups.handle,'test-tablet',str(uuid.uuid4()),'scene','xmas_red_green'),{'execution':'state-confirmed'})
                self.assertEqual([p['entity_id'] for _,p in home.calls],[A,B])
            finally:lighting.close()

# ---- the start options --------------------------------------------------------------------------
class StartRoomTests(unittest.TestCase):
    def options(self,**given):
        return argparse.Namespace(**{'light_group':'familyroom','light_group_entity':ROOM,'light_scenes':None,'room_scenes':None,'light_ceiling_group':None,**given})
    def test_absent_they_change_nothing(self):
        self.assertEqual(server.start_room(argparse.Namespace()),(None,None))
        self.assertEqual(server.start_room(self.options()),(None,None))
    def test_given_they_are_read_strictly(self):
        parsed,ceiling=server.start_room(self.options(room_scenes=str(EXAMPLE),light_ceiling_group='familyroom_ceiling'))
        self.assertEqual((len(parsed['scenes']),ceiling),(7,'familyroom_ceiling'))
        for bad,why in ((dict(room_scenes=str(EXAMPLE),light_group=None),'--room-scenes needs --light-group'),
                        (dict(room_scenes=str(EXAMPLE),light_group_entity=None,light_ceiling_group='c'),'needs --light-group-entity'),
                        (dict(room_scenes=str(EXAMPLE),light_scenes='a=1',light_ceiling_group='c'),'replaces --light-scenes'),
                        (dict(light_ceiling_group='c'),'--light-ceiling-group needs --room-scenes'),
                        (dict(light_ceiling_group='c',light_group=None),'--light-ceiling-group needs --light-group'),
                        (dict(room_scenes=str(EXAMPLE),light_ceiling_group='familyroom'),'an id other than'),
                        (dict(room_scenes=str(EXAMPLE),light_ceiling_group='Ceiling'),'--light-ceiling-group: '),
                        (dict(room_scenes=str(EXAMPLE),light_ceiling_group=''),'--light-ceiling-group: '),
                        (dict(room_scenes=str(EXAMPLE)),'^--room-scenes: ceiling is set only'),
                        (dict(room_scenes='/absent/scenes.json',light_ceiling_group='c'),'^--room-scenes: no such file')):
            with self.assertRaisesRegex(ValueError,why,msg=bad):server.start_room(self.options(**bad))
    def args(self,tmp,members='lamp_a,lamp_b',scenes=None,**given):
        path=Path(tmp)/'lights.json';path.write_text(json.dumps(THREE));path.chmod(0o600)
        scene_path=Path(tmp)/'scenes.json';scene_path.write_text(json.dumps(scenes or scenes_file()))
        return argparse.Namespace(**{'interface':str(Path(HERE)/'examples'/'rupertlife-startup.json'),'credentials':str(Path(tmp)/'absent'),'cert':'c','key':'k',
            'rupertlife_config':None,'rupertlife_cache':None,'home_assistant_config':str(path),'light_ledger':str(Path(tmp)/'ledger.db'),'light_group':'familyroom',
            'light_group_entity':ROOM,'light_group_members':members,'light_scenes':None,'room_scenes':str(scene_path),'light_ceiling_group':'familyroom_ceiling',
            'tv_config':None,'tv_extra_keys':None,'light_min_interval':0.0,'light_second_attempt':'on','bind':'127.0.0.1','bind_interface':None,'port':0,**given})
    def test_against_the_configuration_before_the_ledger_is_opened(self):
        named=scenes_file();named['scenes'][4]['lamps']['tones']={'lamp_a':'red','lamp_x':'green'}
        for given,why in ((dict(members='lamp_a,lamp_b,wall'),'^--room-scenes: tones names every lamp'),
                          (dict(members='lamp_a,lamp_b,wall',scenes={'version':1,'scenes':[{'id':'a','lamps':{'level':1},'ceiling':{'level':1}}]}),'^--light-ceiling-group: .*exactly one light'),
                          (dict(scenes=named),'^--room-scenes: tones names every lamp')):
            with tempfile.TemporaryDirectory() as tmp:
                with self.assertRaisesRegex(ValueError,why,msg=given):asyncio.run(server.run(self.args(tmp,**given)))
                self.assertNotIn('ledger.db',os.listdir(tmp))
    def test_a_good_room_gets_past_the_checks(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):asyncio.run(server.run(self.args(tmp)))      # the absent credential file, after the room was built
            self.assertIn('ledger.db',os.listdir(tmp))
    def test_the_command_line(self):
        text=subprocess.run([sys.executable,'server.py','--help'],cwd=HERE,capture_output=True,text=True,check=True).stdout
        self.assertIn('--room-scenes',text);self.assertIn('--light-ceiling-group',text)
        source=Path(HERE,'server.py').read_text()
        self.assertIn("'--room-scenes'",source);self.assertIn("'--light-ceiling-group'",source)       # as the room installer looks for them
        for options,word in ((('--light-group','r','--light-group-entity',ROOM,'--room-scenes','/absent'),'--room-scenes: no such file'),
                             (('--light-group','r','--room-scenes',str(EXAMPLE)),'--room-scenes needs --light-group-entity'),
                             (('--light-group','r','--light-group-entity',ROOM,'--room-scenes',str(EXAMPLE)),'--room-scenes: ceiling is set only'),
                             (('--light-group','r','--light-group-entity',ROOM,'--room-scenes',str(EXAMPLE),'--light-scenes','a=1','--light-ceiling-group','c'),'replaces --light-scenes'),
                             (('--light-group','r','--light-ceiling-group','c'),'--light-ceiling-group needs --room-scenes')):
            bad=start(*options)
            self.assertEqual(bad.returncode,2,options);self.assertIn(word,bad.stderr,options);self.assertNotIn('Traceback',bad.stderr,options)
        good=start('--light-group','r','--light-group-entity',ROOM,'--room-scenes',str(EXAMPLE),'--light-ceiling-group','c')
        self.assertNotEqual(good.returncode,0);self.assertIn('FileNotFoundError',good.stderr);self.assertNotIn('--room-scenes',good.stderr)

# ---- over the real TLS transport ----------------------------------------------------------------
class LiveRoomTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.home=Home();self.lighting=Lighting(THREE,self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'familyroom',ROOM,None,LAMPS,room(),'familyroom_ceiling')
        self.groups.confirmation_seconds=.3;self.groups.today=lambda:IN;self.lighting.adapter.confirmation_seconds=.3
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
    async def capable(self,r,w,actions=R):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting')
        frame=await self.gateway.read(r);self.assertEqual(frame['type'],'light_groups');return frame
    def ask(self,kind,value,group='familyroom'):return {'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':group,'kind':kind,'value':value}
    async def until(self,r,kind):
        async def find():
            while True:
                frame=await self.gateway.read(r)
                if frame['type']==kind:return frame
        return await asyncio.wait_for(find(),5)
    async def test_two_rows_and_the_scenes(self):
        r,w=await self.connection();frame=await self.capable(r,w)
        self.assertEqual([(g['id'],len(g)) for g in frame['groups']],[('familyroom',10),('familyroom_ceiling',10)])
        self.assertEqual([s['id'] for s in frame['scenes']],BASE+XMAS);self.assertNotIn('light.',json.dumps(frame));await hang_up(w)
        r,w=await self.connection();frame=await self.capable(r,w,G)              # no room capability: eight fields in each row
        self.assertEqual([len(g) for g in frame['groups']],[8,8]);await hang_up(w)
    async def test_a_scene_and_the_ceilings_level_and_power(self):
        r,w=await self.connection();await self.capable(r,w)
        for request,calls in ((self.ask('scene','movie'),[('turn_on',{'entity_id':ROOM,'brightness_pct':25,'color_temp_kelvin':2700}),('turn_off',{'entity_id':W})]),
                              (self.ask('power',True,'familyroom_ceiling'),[('turn_on',{'entity_id':W})]),
                              (self.ask('level',40,'familyroom_ceiling'),[('turn_on',{'entity_id':W,'brightness_pct':40})])):
            self.home.calls.clear()
            await self.gateway.write(w,request)
            self.assertEqual((await self.until(r,'ack'))['execution'],'pending')
            self.assertEqual(await self.until(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed'})
            self.assertEqual(self.home.calls,calls,request['kind'])
            while self.gateway.light_tasks:await asyncio.sleep(.01)
        frame=await self.until(r,'light_groups');self.assertEqual(frame['groups'][1]['level'],40)
        await hang_up(w)
    async def test_what_ends_the_session_and_sends_nothing(self):
        bad=[self.ask('scene','chill','familyroom_ceiling'),self.ask('tone','warm','familyroom_ceiling'),self.ask('level',0,'familyroom_ceiling'),
             self.ask('level',40,'kitchen'),self.ask('scene','night'),self.ask('scene','evening'),self.ask('level',40,['familyroom_ceiling'])]
        for message in bad:
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,message);self.assertEqual(await asyncio.wait_for(r.read(),2),b'',message);await hang_up(w)
        r,w=await self.connection();await self.capable(r,w,G)                   # ceiling power needs the room capability too
        await self.gateway.write(w,self.ask('power',False,'familyroom_ceiling'));self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
        self.groups.today=lambda:OUT;self.gateway.group_frame=None;await self.gateway.refresh_groups()
        r,w=await self.connection();frame=await self.capable(r,w);self.assertEqual([s['id'] for s in frame['scenes']],BASE)
        await self.gateway.write(w,self.ask('scene','xmas_white'));self.assertEqual(await asyncio.wait_for(r.read(),2),b'');await hang_up(w)
        self.assertEqual(self.home.calls,[])
    async def test_qt_client_takes_two_rows_and_the_scenes_and_asks_for_one(self):
        events=await self.probe(2500,'room:scene=chill')
        views=[e for e in events if e.get('event')=='room_view']
        self.assertTrue(views)
        self.assertEqual([g['id'] for g in views[0]['groups']],['familyroom','familyroom_ceiling'])
        self.assertEqual([s['id'] for s in views[0]['scenes']],BASE+XMAS)
        ceiling=views[0]['groups'][1];self.assertEqual((ceiling['level'],ceiling['tones'],ceiling['switchEnabled'],ceiling['enabled']),(25,[],True,True))
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':60,'color_temp_kelvin':2700}),('turn_on',{'entity_id':W,'brightness_pct':50})])
        scenes={s['id']:s for s in views[-1]['scenes']}
        self.assertEqual((scenes['chill']['active'],scenes['chill']['outcome']),(True,'confirmed'));self.assertFalse(scenes['movie']['active'])
        self.assertEqual(views[-1]['groups'][1]['level'],50)
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_client_sets_the_ceiling_by_its_own_group_id(self):
        # The second row is the ceiling: a level asked of it goes out as the ceiling's, never the lamps'.
        events=await self.probe(2500,'room:level=40@1')
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':W,'brightness_pct':40})])
        views=[e for e in events if e.get('event')=='room_view']
        self.assertEqual(views[-1]['groups'][1]['level'],40);self.assertEqual(views[-1]['groups'][0]['level'],views[0]['groups'][0]['level'])
        self.assertEqual(views[-1]['groups'][1]['outcome'],'confirmed');self.assertEqual(views[-1]['groups'][0]['outcome'],'idle')
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_client_holiday_scene(self):
        events=await self.probe(2500,'room:scene=xmas_red_green')
        self.assertEqual([p['entity_id'] for _,p in self.home.calls],[A,B,W])
        scenes={s['id']:s for s in [e for e in events if e.get('event')=='room_view'][-1]['scenes']}
        self.assertEqual((scenes['xmas_red_green']['active'],scenes['xmas_red_green']['outcome']),(True,'confirmed'))
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_client_out_of_season(self):
        self.groups.today=lambda:OUT;self.gateway.group_frame=None;await self.gateway.refresh_groups()
        events=await self.probe(1500,'room:scene=xmas_white')
        views=[e for e in events if e.get('event')=='room_view']
        self.assertEqual([s['id'] for s in views[0]['scenes']],BASE);self.assertEqual(self.home.calls,[])
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))

class RealStartRoomTests(unittest.IsolatedAsyncioTestCase):
    """server.py as its own process, with the family room's options, against a fake Home Assistant."""
    asyncSetUp=test_room_options.RealStartTests.asyncSetUp
    asyncTearDown=test_room_options.RealStartTests.asyncTearDown
    write_files=test_room_options.RealStartTests.write_files
    launch=test_room_options.RealStartTests.launch
    listening=test_room_options.RealStartTests.listening
    session=test_room_options.RealStartTests.session
    until=test_room_options.RealStartTests.until
    async def test_the_family_rooms_options(self):
        self.home.lamps[W]=ha('on',brightness=64)
        self.files['lights.json']['bindings']['familyroom_main']=W;self.files['lights.json']['labels']['familyroom_main']='Ceiling'
        scenes=self.root/'room-scenes.json';scenes.write_text(EXAMPLE.read_text());scenes.chmod(0o644)
        await self.launch('--light-group-members','familyroom_left,familyroom_right','--room-scenes',str(scenes),'--light-ceiling-group','familyroom_ceiling',
                          '--tv-extra-keys','rewind,fast_forward,play_pause')
        self.assertTrue(await self.listening())
        gateway,reader,writer,seen=await self.session()
        self.assertEqual([g['id'] for g in seen['light_groups']['groups']],['familyroom','familyroom_ceiling'])
        # The real date: the season decides what is offered today.
        self.assertEqual([s['id'] for s in seen['light_groups']['scenes']],scenes_on(load_room_scenes(str(EXAMPLE),True),datetime.date.today()))
        self.ha.posts.clear()
        event=str(uuid.uuid4());await gateway.write(writer,{'v':1,'type':'light_set','event_id':event,'group':'familyroom','kind':'scene','value':'project'})
        self.assertEqual((await self.until(gateway,reader,'light_set_result'))['execution'],'state-confirmed')
        self.assertEqual(self.ha.posts,[('/api/services/light/turn_on',{'entity_id':ROOM,'brightness_pct':80,'color_temp_kelvin':4000}),
                                        ('/api/services/light/turn_on',{'entity_id':W,'brightness_pct':100})])
        await hang_up(writer)

if __name__=='__main__':unittest.main()
