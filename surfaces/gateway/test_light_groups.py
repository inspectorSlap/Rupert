"""Room level, tone and scenes: against a fake Home Assistant, then over the real TLS transport."""
import asyncio,contextlib,io,json,ssl,tempfile,unittest,uuid
from pathlib import Path
import test_transport,light_groups
from lighting import Lighting
from light_groups import LightGroups,SCENES,TONES,UNAVAILABLE,lamp_state,matches,summarize,tone_of,valid_request
from server import valid_actions

A,B,ROOM='light.test_a','light.test_b','light.test_room'
CONFIG={'base_url':'http://127.0.0.1:1','token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
        'bindings':{'lamp_a':A,'lamp_b':B},'labels':{'lamp_a':'A','lamp_b':'B'}}
def ha(state='on',**attributes):return {'state':state,'attributes':attributes}

class FakeHome:
    """Stands in for Home Assistant's REST API. Applies a service call to its lamps at once
    unless told to ignore it, and records every call. ROOM is one light that is both lamps:
    a call to it reaches every lamp, as one Cync group command does."""
    def __init__(self):
        self.lamps={A:ha('on',brightness=178,color_mode='color_temp',color_temp_kelvin=2700),B:ha('off')}
        self.calls=[];self.ignore=False;self.fail=None;self.reports_brightness=True;self.room='on'
        self.group_off_needs_every_lamp_on=True     # as the bedroom lamps' group behaves
    def request(self,path,payload=None,timeout=5):
        if payload is None:
            entity=path.rsplit('/',1)[1]
            if entity==ROOM:
                if isinstance(self.room,Exception):raise self.room
                return {'entity_id':ROOM,'state':self.room,'attributes':{}}
            lamp=self.lamps[entity]
            if isinstance(lamp,Exception):raise lamp
            return {'entity_id':entity,**json.loads(json.dumps(lamp))}
        self.calls.append((path.rsplit('/',1)[1],payload))
        if self.fail and payload['entity_id'] in self.fail:raise TimeoutError()
        if self.ignore:return []
        if payload['entity_id']==ROOM and path.endswith('turn_off') and self.group_off_needs_every_lamp_on and any(self.lamps[e]['state']!='on' for e in (A,B)):return []
        for entity in ([A,B] if payload['entity_id']==ROOM else [payload['entity_id']]):self.apply(path,payload,self.lamps[entity])
        return []
    def apply(self,path,payload,lamp):
        if path.endswith('turn_off'):lamp.update(state='off',attributes={});return []
        attributes=dict(lamp['attributes']) if lamp['state']=='on' else {'brightness':255,'color_mode':'color_temp','color_temp_kelvin':2700}
        if 'brightness_pct' in payload:attributes['brightness']=round(payload['brightness_pct']*255/100)
        if 'color_temp_kelvin' in payload:attributes.update(color_mode='color_temp',color_temp_kelvin=payload['color_temp_kelvin']);attributes.pop('rgb_color',None)
        if 'rgb_color' in payload:attributes.update(color_mode='rgb',rgb_color=payload['rgb_color']);attributes.pop('color_temp_kelvin',None)
        if not self.reports_brightness:attributes={'color_mode':'unknown'}
        lamp.update(state='on',attributes=attributes);return []

class StateTests(unittest.TestCase):
    def test_only_what_is_reported_is_claimed(self):
        self.assertEqual(lamp_state({'entity_id':A,**ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=2700)},A),
                         {'available':True,'on':True,'level':50,'kelvin':2700,'rgb':None})
        self.assertEqual(lamp_state({'entity_id':A,**ha('on',brightness=255,color_mode='rgb',rgb_color=[255,0,0],color_temp_kelvin=None)},A),
                         {'available':True,'on':True,'level':100,'kelvin':None,'rgb':[255,0,0]})
        # What the bedroom lamps reported at discovery: on, and nothing else.
        self.assertEqual(lamp_state({'entity_id':A,**ha('on',brightness=None,color_mode='unknown',color_temp_kelvin=None,rgb_color=None)},A),
                         {'available':True,'on':True,'level':None,'kelvin':None,'rgb':None})
        self.assertEqual(lamp_state({'entity_id':A,**ha('off',brightness=128)},A),{'available':True,'on':False,'level':None,'kelvin':None,'rgb':None})
        self.assertEqual(lamp_state({'entity_id':A,**ha('on',brightness=1)},A)['level'],1)       # the lowest step is not rounded to nothing
        for state in ('unavailable','unknown',None,'dim'):self.assertEqual(lamp_state({'entity_id':A,'state':state},A),UNAVAILABLE)
        for bad in ({'brightness':'128'},{'brightness':True},{'brightness':0},{'brightness':300},{'color_mode':'color_temp','color_temp_kelvin':'warm'},
                    {'color_mode':'rgb','rgb_color':[255,0]},{'color_mode':'rgb','rgb_color':'red'},{'color_mode':'rgb','rgb_color':[255,0,999]},
                    {'color_mode':'rgb','color_temp_kelvin':2700},{'color_mode':'color_temp','rgb_color':[255,0,0]}):
            self.assertEqual(lamp_state({'entity_id':A,**ha('on',**bad)},A),{'available':True,'on':True,'level':None,'kelvin':None,'rgb':None},bad)
        for wrong in ({'entity_id':B,'state':'on'},['on'],None):
            with self.assertRaises(ValueError):lamp_state(wrong,A)
    def test_a_tone_is_named_only_when_the_lamp_reports_it(self):
        lamp=lambda **a:lamp_state({'entity_id':A,**ha('on',brightness=255,**a)},A)
        self.assertEqual(tone_of(lamp(color_mode='color_temp',color_temp_kelvin=2700)),'warm')
        self.assertEqual(tone_of(lamp(color_mode='color_temp',color_temp_kelvin=2790)),'warm')
        self.assertIsNone(tone_of(lamp(color_mode='color_temp',color_temp_kelvin=3300)))        # between two names
        self.assertEqual(tone_of(lamp(color_mode='rgb',rgb_color=[250,6,3])),'red')
        self.assertIsNone(tone_of(lamp(color_mode='rgb',rgb_color=[255,128,0])))
        self.assertIsNone(tone_of(lamp(color_mode='unknown')))
        for name,fields in TONES.items():
            self.assertRegex(name,'^[a-z]{1,16}$');self.assertEqual(len(fields),1)
            self.assertIn(list(fields)[0],('color_temp_kelvin','rgb_color'))
        self.assertTrue(all(2000<=f['color_temp_kelvin']<=7000 for f in TONES.values() if 'color_temp_kelvin' in f))   # inside what the lamps accept
    def test_the_room_row(self):
        on=lambda level,**a:{'available':True,'on':True,'level':level,'kelvin':a.get('kelvin'),'rgb':a.get('rgb')}
        off={'available':True,'on':False,'level':None,'kelvin':None,'rgb':None}
        row=lambda states:summarize('room',states)['groups'][0]
        active=lambda states:[s['id'] for s in summarize('room',states)['scenes'] if s['active']]
        self.assertEqual(row({'a':on(70,kelvin=2700),'b':on(71,kelvin=2700)}),
                         {'id':'room','available':True,'dimmable':True,'any_on':True,'level':70,'mixed':False,'tone':'warm','tones':list(TONES)})
        self.assertEqual(active({'a':on(70),'b':on(71)}),['evening'])
        mixed=row({'a':on(30),'b':on(70)});self.assertEqual((mixed['level'],mixed['mixed']),(None,True))     # never averaged
        self.assertEqual(active({'a':on(30),'b':on(70)}),[])
        one=row({'a':on(30,rgb=[0,0,255]),'b':off});self.assertEqual((one['level'],one['mixed'],one['tone'],one['any_on']),(30,False,'blue',True))
        self.assertEqual(active({'a':on(30),'b':off}),[])                                                       # a scene is both lamps
        none=row({'a':off,'b':off});self.assertEqual((none['level'],none['any_on'],none['tone']),(None,False,None))
        self.assertEqual(active({'a':off,'b':off}),['all_off'])
        blind=row({'a':on(None),'b':on(None)});self.assertEqual((blind['level'],blind['mixed'],blind['any_on']),(None,False,True))
        self.assertEqual(active({'a':on(None),'b':on(None)}),[])                                                # unreported is never active
        self.assertIsNone(row({'a':on(50,kelvin=2700),'b':on(50,kelvin=6500)})['tone'])
        # One lamp off at the wall: the row is the lamp that is there.
        gone=summarize('room',{'a':on(70),'b':dict(UNAVAILABLE)})
        self.assertEqual((gone['groups'][0]['available'],gone['groups'][0]['any_on'],gone['groups'][0]['level']),(True,True,70))
        self.assertEqual(active({'a':on(70),'b':dict(UNAVAILABLE)}),['evening'])
        both=summarize('room',{'a':dict(UNAVAILABLE),'b':dict(UNAVAILABLE)})
        self.assertEqual((both['groups'][0]['available'],both['groups'][0]['any_on'],both['groups'][0]['level']),(False,False,None))
        self.assertFalse(any(s['available'] or s['active'] for s in both['scenes']))
    def test_the_room_row_with_a_room_entity(self):
        on=lambda level:{'available':True,'on':True,'level':level,'kelvin':2700,'rgb':None}
        off={'available':True,'on':False,'level':None,'kelvin':None,'rgb':None}
        row=lambda states,room:summarize('room',states,room)['groups'][0]
        self.assertEqual(len(row({'a':on(70),'b':on(70)},None)),8)                         # no entity: the row is the first eight fields
        both=row({'a':on(70),'b':on(70)},True)
        self.assertEqual(list(both)[:8],list(row({'a':on(70),'b':on(70)},None)));self.assertEqual(len(both),10)
        self.assertEqual((both['switchable'],both['all_on'],both['any_on']),(True,True,True))
        one=row({'a':on(70),'b':off},True);self.assertEqual((one['switchable'],one['all_on'],one['any_on']),(True,False,True))
        dark=row({'a':off,'b':off},True);self.assertEqual((dark['switchable'],dark['all_on'],dark['any_on']),(True,False,False))
        # The entity gone: the whole room is unavailable and nothing is claimed for it.
        lost=summarize('room',{'a':on(70),'b':on(70)},False)
        self.assertEqual({k:lost['groups'][0][k] for k in ('available','switchable','all_on','any_on','level','tone','mixed')},
                         {'available':False,'switchable':False,'all_on':False,'any_on':False,'level':None,'tone':None,'mixed':False})
        self.assertFalse(any(s['available'] or s['active'] for s in lost['scenes']))
        down=row({'a':on(70),'b':dict(UNAVAILABLE)},True);self.assertEqual((down['available'],down['switchable'],down['all_on']),(True,True,True))   # all that are there
    def test_request_values(self):
        for kind,value in (('level',1),('level',100),('tone','warm'),('tone','purple'),('scene','night'),('scene','all_off'),('power',True),('power',False)):self.assertTrue(valid_request(kind,value))
        for kind,value in (('level',0),('level',101),('level',50.0),('level','50'),('level',True),('level',None),('tone','amber'),('tone',[255,0,0]),
                           ('tone',2700),('scene','party'),('scene',30),('rgb',[1,2,3]),('power',1),('power',0),('power','on'),('power',None),('power','toggle'),('kelvin',2700),('service','light.turn_on'),(None,None)):
            self.assertFalse(valid_request(kind,value),(kind,value))
    def test_advertised_capabilities(self):
        L,G,R,T='light-state-v1','light-group-v1','light-room-v1','tv-key-v1'
        for ok in ([],[L],[L,G],[L,T],[L,G,T],[L,G,R],[L,G,R,T]):self.assertTrue(valid_actions(ok),ok)
        # Room power only ever accompanies the room capability, and the order is fixed.
        for bad in ([G],[T],[R],[L,R],[L,R,T],[L,R,G],[L,G,T,R],[L,G,R,R],[L,T,G],[L,L],[L,G,G],[L,'shell'],[G,L],L,None,[L,None],[[L]]):self.assertFalse(valid_actions(bad),bad)

class SendTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=FakeHome()
        self.lighting=Lighting(CONFIG,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'room');self.groups.confirmation_seconds=.3
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def run_request(self,kind,value,event=None):return self.groups.handle('test-tablet',event or str(uuid.uuid4()),kind,value)
    def test_level_goes_only_to_lamps_that_are_on_and_never_turns_one_on(self):
        self.assertEqual(self.run_request('level',30),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':30})])
        self.assertEqual(self.home.lamps[B]['state'],'off')
        self.home.lamps[A]=ha('off');self.home.calls.clear()
        self.assertEqual(self.run_request('level',60),{'execution':'not-sent'});self.assertEqual(self.home.calls,[])
    def test_tone_sends_one_named_value_and_no_level(self):
        self.home.lamps[B]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
        self.assertEqual(self.run_request('tone','candle'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'color_temp_kelvin':2000}),('turn_on',{'entity_id':B,'color_temp_kelvin':2000})])
        self.home.calls.clear();self.assertEqual(self.run_request('tone','blue'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'rgb_color':[0,0,255]}),('turn_on',{'entity_id':B,'rgb_color':[0,0,255]})])
    def test_a_scene_sets_both_lamps_and_no_tone(self):
        self.assertEqual(self.run_request('scene','night'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':5}),('turn_on',{'entity_id':B,'brightness_pct':5})])
        self.assertEqual(self.home.lamps[A]['attributes']['color_temp_kelvin'],2700)          # the lamp's tone was left alone
        self.home.calls.clear();self.assertEqual(self.run_request('scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':A}),('turn_off',{'entity_id':B})])
        self.home.lamps[B]=ha('unavailable');self.home.calls.clear()                       # off at the wall: the other lamp still takes it
        self.assertEqual(self.run_request('scene','morning'),{'execution':'state-confirmed'});self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A])
    def test_accepted_but_ignored_is_unknown_and_sent_once(self):
        self.home.ignore=True
        self.assertEqual(self.run_request('level',30),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_lamps_that_report_no_level_cannot_confirm_one(self):
        self.home.reports_brightness=False
        self.assertEqual(self.run_request('level',30),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_a_failed_request_is_unknown_and_the_other_lamp_still_gets_its_one(self):
        self.home.lamps[B]=ha('on',brightness=128);self.home.fail={A}
        self.assertEqual(self.run_request('level',30),{'execution':'unknown'})
        self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A,B])
    def test_the_ledger_never_repeats_a_request(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.run_request('level',30,event),{'execution':'state-confirmed'})
        self.assertEqual(self.run_request('level',30,event),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),1)
        with self.assertRaises(ValueError):self.run_request('level',40,event)             # same id, different request
        with self.assertRaises(ValueError):self.groups.handle('test-tablet',event,'tone','warm')
        # An intent recorded before a crash, with no result: unknown, and not sent now.
        crashed=str(uuid.uuid4())
        self.lighting.actions.db.execute('INSERT INTO actions VALUES(?,?,?,NULL)',('test-tablet',crashed,json.dumps(['group','room','level',55,sorted([A,B])],separators=(',',':'))));self.lighting.actions.db.commit()
        self.assertEqual(self.run_request('level',55,crashed),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        # The on/off ledger and this one share a table without confusing each other's ids.
        self.groups.adapter.confirmation_seconds=.3
        self.assertEqual(set(self.lighting.actions.handle('test-tablet',str(uuid.uuid4()),'lamp_a',True)),{'execution','observed'})
        with self.assertRaises(ValueError):self.lighting.actions.handle('test-tablet',event,'lamp_a',True)   # a room request's id is not a switch's
    def test_bounds(self):
        for args in (('other-tablet',str(uuid.uuid4()),'level',30),('test-tablet','bad','level',30),('test-tablet',str(uuid.uuid4()),'level',0),
                     ('test-tablet',str(uuid.uuid4()),'tone','amber'),('test-tablet',str(uuid.uuid4()),'service','x')):
            with self.assertRaises(ValueError,msg=args):self.groups.handle(*args)
        self.assertEqual(self.home.calls,[])
        with self.assertRaises(ValueError):LightGroups(self.lighting,'Bed Room')
    def test_room_power_does_not_exist_without_a_room_entity(self):
        self.assertFalse(self.groups.valid('power',True));self.assertTrue(self.groups.valid('level',30))
        with self.assertRaises(ValueError):self.run_request('power',True)
        self.assertEqual(self.groups.send('power',True),{'execution':'not-sent'})          # and never a request per lamp
        self.assertEqual(self.home.calls,[])
        self.assertEqual(len(self.groups.frame()['groups'][0]),8)

class RoomEntityTests(unittest.TestCase):
    """With a room entity every command is one service request: to the room when every lamp
    is its target, to the one lamp otherwise. Never one request per lamp."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.home=FakeHome()
        self.lighting=Lighting(CONFIG,Path(self.tmp.name)/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'room',ROOM);self.groups.confirmation_seconds=.3
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def run_request(self,kind,value):return self.groups.handle('test-tablet',str(uuid.uuid4()),kind,value)
    def both_on(self):
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def test_the_wait_for_the_lamps_is_five_seconds_for_room_and_single_lamp_commands(self):
        groups=LightGroups(self.lighting,'room',ROOM)
        self.assertEqual(light_groups.CONFIRMATION_SECONDS,5.0)
        self.assertEqual(groups.confirmation_seconds,5.0);self.assertEqual(groups.adapter.confirmation_seconds,5.0)
    def test_the_trace_names_what_was_asked_and_where_it_went(self):
        self.both_on();out=io.StringIO()
        with contextlib.redirect_stdout(out):self.run_request('scene','night')
        sent=[json.loads(line) for line in out.getvalue().splitlines() if '"group_service_accepted"' in line]
        self.assertEqual([(r['control'],r['requested']) for r in sent],[('room','night')])
        self.home.lamps[B]=ha('off');out=io.StringIO()
        with contextlib.redirect_stdout(out):self.run_request('level',40)
        sent=[json.loads(line) for line in out.getvalue().splitlines() if '"group_service_accepted"' in line]
        self.assertEqual([(r['control'],r['requested']) for r in sent],[('lamp_a',40)])
    def test_room_on_and_off_are_one_request_each_with_nothing_else_in_it(self):
        self.assertEqual(self.run_request('power',True),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM})])
        self.assertEqual([self.home.lamps[e]['state'] for e in (A,B)],['on','on'])
        self.assertEqual(self.home.lamps[A]['attributes']['brightness'],178)               # on is not a level or a tone
        self.home.calls.clear()
        self.assertEqual(self.run_request('power',False),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
        self.assertEqual([self.home.lamps[e]['state'] for e in (A,B)],['off','off'])
    def test_off_with_one_lamp_lit_goes_to_that_lamp_because_the_group_ignores_it(self):
        # On the lamps: room off and All off did nothing, three times of three, whenever
        # one lamp was already off; with both on they worked every time.
        for kind,value in (('power',False),('scene','all_off')):
            for lit,dark in ((A,B),(B,A)):
                self.home.lamps[lit]=ha('on',brightness=128,color_mode='rgb',rgb_color=[0,0,255]);self.home.lamps[dark]=ha('off');self.home.calls.clear()
                self.assertEqual(self.run_request(kind,value),{'execution':'state-confirmed'},(kind,lit))
                self.assertEqual(self.home.calls,[('turn_off',{'entity_id':lit})])
                self.assertEqual([self.home.lamps[e]['state'] for e in (A,B)],['off','off'])
        # Both on: still one request to the room. Both already off: the room, and nothing to do.
        self.both_on();self.home.calls.clear()
        self.assertEqual(self.run_request('power',False),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
        self.home.calls.clear()
        self.assertEqual(self.run_request('power',False),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
        # The lit lamp's own request needs no room entity.
        self.home.lamps[A]=ha('on',brightness=128);self.home.room='unavailable';self.home.calls.clear()
        self.assertEqual(self.run_request('power',False),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('turn_off',{'entity_id':A})])
    def test_a_scene_is_one_request_to_the_room(self):
        self.assertEqual(self.run_request('scene','night'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':5})])
        self.home.calls.clear();self.assertEqual(self.run_request('scene','all_off'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
    def test_level_and_tone_for_both_lamps_are_one_request_to_the_room(self):
        self.both_on()
        self.assertEqual(self.run_request('level',30),{'execution':'state-confirmed'})
        self.assertEqual(self.run_request('tone','blue'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':30}),('turn_on',{'entity_id':ROOM,'rgb_color':[0,0,255]})])
    def test_level_and_tone_for_the_one_lit_lamp_go_to_that_lamp_and_never_light_the_other(self):
        self.assertEqual(self.run_request('level',30),{'execution':'state-confirmed'})
        self.assertEqual(self.run_request('tone','candle'),{'execution':'state-confirmed'})
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':30}),('turn_on',{'entity_id':A,'color_temp_kelvin':2000})])
        self.assertEqual(self.home.lamps[B]['state'],'off')
    def test_no_command_is_ever_more_than_one_request(self):
        for lit in (False,True):
            for kind,value in (('power',True),('power',False),('scene','morning'),('scene','all_off'),('level',40),('tone','warm')):
                self.home=FakeHome();self.lighting.adapter.request=self.home.request
                if lit:self.both_on()
                self.run_request(kind,value);self.assertLessEqual(len(self.home.calls),1,(lit,kind,value))
    def test_confirmation_is_the_lamps_own_reports_not_the_rooms(self):
        self.home.ignore=True
        self.assertEqual(self.run_request('power',True),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.home.ignore=False;self.home.calls.clear()
        self.home.apply=lambda path,payload,lamp:lamp.update(state='on',attributes={}) if lamp is self.home.lamps[A] else None   # one lamp obeys
        self.home.lamps[A]=ha('off')
        self.assertEqual(self.run_request('power',True),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_a_failed_request_is_unknown_and_not_repeated(self):
        self.both_on();self.home.fail={ROOM}
        self.assertEqual(self.run_request('power',False),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
    def test_without_the_room_entity_nothing_for_the_room_is_sent(self):
        for state in ('unavailable','unknown',TimeoutError()):
            self.home.room=state;self.both_on()
            for kind,value in (('power',False),('scene','night'),('level',30),('tone','blue')):
                self.assertEqual(self.run_request(kind,value),{'execution':'not-sent'},(state,kind))
            frame=self.groups.frame()
            self.assertEqual((frame['groups'][0]['available'],frame['groups'][0]['switchable']),(False,False))
            self.assertFalse(any(s['available'] for s in frame['scenes']))
        self.assertEqual(self.home.calls,[])
        # One lamp is still that lamp's own request: the room entity is not needed for it.
        self.home.lamps[B]=ha('off')
        self.assertEqual(self.run_request('level',30),{'execution':'state-confirmed'});self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':30})])
    def test_a_lamp_off_at_the_wall_does_not_stop_a_room_request(self):
        # One lamp shut off by hand must not make the whole room's request fail.
        self.home.lamps[B]=ha('unavailable')
        for kind,value in (('power',True),('scene','night'),('power',False)):
            self.home.calls.clear()
            self.assertEqual(self.run_request(kind,value),{'execution':'state-confirmed'},(kind,value))
            self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A],(kind,value))      # one request, to the lamp that is there
        self.home.lamps[A]=ha('unavailable');self.home.calls.clear()
        for kind,value in (('power',True),('power',False),('scene','night')):self.assertEqual(self.run_request(kind,value),{'execution':'not-sent'})
        self.assertEqual(self.home.calls,[])
    def test_the_room_entity_is_never_a_lamp_or_anything_but_a_light(self):
        for bad in (A,B,'switch.test_room','light.Test','light.','light.a b','light.a/../b','test_room',7,['light.x'],''):
            with self.assertRaises(ValueError,msg=bad):LightGroups(self.lighting,'room',bad)
    def test_the_row_says_whether_every_lamp_is_on(self):
        row=self.groups.frame()['groups'][0];self.assertEqual((row['switchable'],row['any_on'],row['all_on']),(True,True,False))
        self.both_on();row=self.groups.frame()['groups'][0];self.assertEqual((row['any_on'],row['all_on']),(True,True))

L,G=['light-state-v1'],['light-state-v1','light-group-v1']
R=G+['light-room-v1']

async def hang_up(writer):
    """Close the test's side. The gateway may still be sending to it; that is not a failure."""
    writer.close()
    try:await writer.wait_closed()
    except (ssl.SSLError,ConnectionError):pass
class LiveGroupTests(unittest.IsolatedAsyncioTestCase):
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.home=FakeHome();self.lighting=Lighting(CONFIG,self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        self.groups=LightGroups(self.lighting,'room');self.groups.confirmation_seconds=.3
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
    async def capable(self,r,w,actions=G):
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting')
        if 'light-group-v1' in actions:
            frame=await self.gateway.read(r);self.assertEqual(frame['type'],'light_groups');return frame
    def ask(self,kind,value,**changes):return {'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'room','kind':kind,'value':value,**changes}
    async def closed(self,r):self.assertEqual(await asyncio.wait_for(r.read(),2),b'')
    async def test_an_older_room_read_never_replaces_a_newer_one(self):
        loop=asyncio.get_running_loop();older,newer=loop.create_future(),loop.create_future();answers=[older,newer]
        async def states():return await answers.pop(0)
        self.groups.states=states
        first=asyncio.create_task(self.gateway.refresh_groups());await asyncio.sleep(0)
        second=asyncio.create_task(self.gateway.refresh_groups());await asyncio.sleep(0)
        newer.set_result({'groups':['newer'],'scenes':[]});await second      # the later read answers first
        older.set_result({'groups':['older'],'scenes':[]});await first
        self.assertEqual(self.gateway.group_frame,{'groups':['newer'],'scenes':[]})
    async def test_a_capable_tablet_is_shown_the_room_and_its_scenes(self):
        r,w=await self.connection();frame=await self.capable(r,w)
        self.assertEqual(frame['groups'],[{'id':'room','available':True,'dimmable':True,'any_on':True,'level':70,'mixed':False,'tone':'warm','tones':list(TONES)}])
        self.assertEqual([(s['id'],s['available'],s['active']) for s in frame['scenes']],[(n,True,False) for n in SCENES])
        self.assertNotIn('light.',json.dumps(frame));await hang_up(w)
    async def test_level_is_received_then_confirmed_then_shown(self):
        r,w=await self.connection();await self.capable(r,w)
        request=self.ask('level',30);await self.gateway.write(w,request)
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'ack','event_id':request['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed'})
        frame=await self.gateway.read(r);self.assertEqual((frame['type'],frame['groups'][0]['level']),('light_groups',30))
        self.assertEqual(len(self.home.calls),1);await hang_up(w)
    async def test_scene_becomes_active_only_when_both_lamps_report_it(self):
        r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,self.ask('scene','evening'))
        await self.gateway.read(r);self.assertEqual((await self.gateway.read(r))['execution'],'state-confirmed')
        frame=await self.gateway.read(r);self.assertEqual([s['id'] for s in frame['scenes'] if s['active']],['evening'])
        await hang_up(w)
    async def test_ignored_request_is_unknown_and_the_room_is_unchanged(self):
        # Sent once: the second attempt is switched off here, so this is the gateway as it was
        # before there was one. What it does by default is in test_light_second_attempt.py.
        self.lighting.adapter.second.enabled=False
        self.home.ignore=True
        r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,self.ask('tone','blue'))
        await self.gateway.read(r);self.assertEqual((await self.gateway.read(r))['execution'],'unknown')
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')   # no changed frame followed
        self.assertEqual(len(self.home.calls),1);await hang_up(w)
    async def test_one_command_at_a_time_across_lamps_and_room(self):
        original=self.groups.execute
        async def slow(*args):
            await asyncio.sleep(.3);return await original(*args)
        self.groups.execute=slow
        r,w=await self.connection();await self.capable(r,w)
        await self.gateway.write(w,self.ask('level',30));await self.gateway.read(r)
        await self.gateway.write(w,{'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':'lamp_a','value':False})
        await self.closed(r)
        await asyncio.wait_for(asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True),5)   # the first one ends, however slow the machine
        self.assertEqual(len(self.home.calls),1);await hang_up(w)
    async def test_an_older_client_gets_no_room_frame_and_cannot_set_it(self):
        r,w=await self.connection();await self.capable(r,w,L)
        await self.gateway.write(w,{'v':1,'type':'ping'});self.assertEqual((await self.gateway.read(r))['type'],'pong')
        await self.gateway.write(w,self.ask('level',30));await self.closed(r)
        self.assertEqual(self.home.calls,[]);await hang_up(w)
    async def test_anything_outside_the_fixed_requests_ends_the_session(self):
        bad=[self.ask('level',0),self.ask('level',30.5),self.ask('tone','amber'),self.ask('tone',[255,0,0]),self.ask('scene','party'),self.ask('rgb',[1,2,3]),
             self.ask('level',30,group='kitchen'),self.ask('level',30,event_id='x'),{**self.ask('level',30),'entity_id':A},{**self.ask('level',30),'brightness_pct':99},
             {k:v for k,v in self.ask('level',30).items() if k!='group'}]
        for message in bad:
            r,w=await self.connection();await self.capable(r,w)
            await self.gateway.write(w,message);await self.closed(r);await hang_up(w)
        self.assertEqual(self.home.calls,[])
    async def test_the_lamp_feed_and_switches_still_work_beside_it(self):
        r,w=await self.connection();await self.capable(r,w)
        self.lighting.adapter.execute=lambda control,value:{'execution':'state-confirmed','observed':value}
        event=str(uuid.uuid4());await self.gateway.write(w,{'v':1,'type':'interaction','event_id':event,'control':'lamp_b','value':True})
        self.assertEqual((await self.gateway.read(r))['execution'],'pending')
        result=await self.gateway.read(r);self.assertEqual((result['type'],result['execution'],result['observed']),('action_result','state-confirmed',True))
        await hang_up(w)
    # ---- with a room entity -----------------------------------------------------------------
    async def with_room(self):
        self.groups.entity=ROOM;self.gateway.group_frame=None;await self.gateway.refresh_groups()
    async def test_only_a_tablet_that_asked_is_shown_the_room_fields(self):
        await self.with_room()
        r,w=await self.connection();frame=await self.capable(r,w,R)
        self.assertEqual(list(frame['groups'][0]),['id','available','dimmable','any_on','level','mixed','tone','tones','switchable','all_on'])
        self.assertEqual((frame['groups'][0]['switchable'],frame['groups'][0]['all_on']),(True,False))
        self.assertNotIn('light.',json.dumps(frame));await hang_up(w)
        r,w=await self.connection();frame=await self.capable(r,w)
        self.assertEqual(list(frame['groups'][0]),['id','available','dimmable','any_on','level','mixed','tone','tones']);await hang_up(w)
    async def test_room_power_is_one_request_confirmed_then_shown(self):
        await self.with_room()
        r,w=await self.connection();await self.capable(r,w,R)
        request=self.ask('power',True);await self.gateway.write(w,request)
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'ack','event_id':request['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual(await self.gateway.read(r),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed'})
        frame=await self.gateway.read(r);self.assertEqual((frame['type'],frame['groups'][0]['all_on']),('light_groups',True))
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM})]);await hang_up(w)
    async def test_room_power_needs_the_entity_the_capability_and_a_plain_boolean(self):
        r,w=await self.connection();await self.capable(r,w,R)               # no room entity on this gateway
        await self.gateway.write(w,self.ask('power',True));await self.closed(r);await hang_up(w)
        await self.with_room()
        r,w=await self.connection();await self.capable(r,w)                 # a tablet that did not ask for it
        await self.gateway.write(w,self.ask('power',True));await self.closed(r);await hang_up(w)
        for value in (1,0,'on','toggle',None,[True]):
            r,w=await self.connection();await self.capable(r,w,R)
            await self.gateway.write(w,self.ask('power',value));await self.closed(r);await hang_up(w)
        self.assertEqual(self.home.calls,[])
    # ---- with the Qt client -------------------------------------------------------------------
    @staticmethod
    def views(events):return [e for e in events if e.get('event')=='room_view']
    async def test_qt_level_end_to_end(self):
        events=await self.probe(2000,'room:level=30')
        # The room capability brings room power with it; the tablet offers scene-save-v1 with any light contract
        # (a gateway without saved scenes, as here, never answers it).
        self.assertEqual(self.gateway.capabilities['test-tablet']['actions'],R+['scene-save-v1'])
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'brightness_pct':30})])
        rows=[v['groups'][0] for v in self.views(events)]
        self.assertEqual((rows[0]['level'],rows[0]['outcome'],rows[0]['enabled']),(70,'idle',True))
        waiting=[r for r in rows if r['pending']]
        self.assertTrue(waiting);self.assertTrue(all(not r['enabled'] and r['outcome'] in ('sending','received') for r in waiting))
        self.assertEqual((rows[-1]['level'],rows[-1]['outcome'],rows[-1]['pending'],rows[-1]['enabled']),(30,'confirmed',False,True))
        self.assertEqual(sum(e.get('event')=='light_set_result' and e.get('execution')=='state-confirmed' for e in events),1)
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_tone_and_scene(self):
        events=await self.probe(2000,'room:tone=blue')
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':A,'rgb_color':[0,0,255]})])
        last=self.views(events)[-1]['groups'][0];self.assertEqual((last['tone'],last['toneOutcome'],last['tonePending']),('blue','confirmed',False))
        self.home.calls.clear()
        events=await self.probe(2000,'room:scene=night')
        self.assertEqual([c[1].get('brightness_pct') for c in self.home.calls],[5,5])
        scenes={s['id']:s for s in self.views(events)[-1]['scenes']}
        self.assertEqual((scenes['night']['active'],scenes['night']['outcome']),(True,'confirmed'));self.assertFalse(scenes['evening']['active'])
    async def test_qt_room_power_end_to_end(self):
        await self.with_room()
        events=await self.probe(2000,'room:power=on')
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM})])
        rows=[v['groups'][0] for v in self.views(events)]
        self.assertEqual((rows[0]['switchEnabled'],rows[0]['all_on'],rows[0]['powerOutcome']),(True,False,'idle'))
        waiting=[r for r in rows if r['powerPending']]
        self.assertTrue(waiting);self.assertTrue(all(not r['switchEnabled'] and not r['enabled'] and r['powerOutcome'] in ('sending','received') for r in waiting))
        self.assertEqual((rows[-1]['all_on'],rows[-1]['powerOutcome'],rows[-1]['powerPending'],rows[-1]['switchEnabled']),(True,'confirmed',False,True))
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
        self.home.calls.clear()
        events=await self.probe(2000,'room:power=off')
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM})])
        last=self.views(events)[-1]['groups'][0];self.assertEqual((last['any_on'],last['level'],last['powerOutcome']),(False,None,'confirmed'))
    async def test_qt_room_without_an_entity_shows_no_power_and_still_works(self):
        events=await self.probe(2000,'room:power=on')
        self.assertFalse(any('switchEnabled' in v['groups'][0] for v in self.views(events)));self.assertEqual(self.home.calls,[])
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
    async def test_qt_ignored_request_is_not_confirmed_and_not_resent(self):
        # With the second attempt switched off, as above.
        self.lighting.adapter.second.enabled=False
        self.home.ignore=True
        events=await self.probe(2500,'room:level=30')
        rows=[v['groups'][0] for v in self.views(events)]
        self.assertEqual((rows[-1]['level'],rows[-1]['outcome'],rows[-1]['pending']),(70,'unknown',False))
        self.assertEqual(len(self.home.calls),1)
    async def test_qt_client_without_the_option_is_unchanged(self):
        events=await self.probe(1200,'send')
        self.assertEqual(self.gateway.capabilities['test-tablet']['actions'],L)
        self.assertEqual(sum(e['event']=='gateway_ack' for e in events),1);self.assertEqual(self.home.calls,[])

if __name__=='__main__':unittest.main()
