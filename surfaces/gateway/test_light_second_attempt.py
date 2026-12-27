"""The second attempt: a lamp request that Home Assistant accepted and the lamps did not follow
is sent once more, never a third time, and not once anything newer has been asked.

Against a fake Home Assistant, then over the real TLS transport, then with the Qt client. The
fake can model lamps that ignore a request, as the bedroom lamps did; that is a model for
testing the gateway's behaviour, not a measurement of the real lamps."""
import asyncio,contextlib,io,json,os,ssl,subprocess,sys,tempfile,time,unittest,urllib.error,uuid
from pathlib import Path
from unittest.mock import Mock
import light_actions,light_groups,server,test_transport
from light_actions import HomeAssistantLights,LightActions,SecondAttempt
from light_groups import LightGroups
from lighting import Lighting
from server import Gateway,valid_actions
from test_light_groups import A,B,ROOM,CONFIG,FakeHome,ha,hang_up

BINDINGS={'lamp_a':'light.test_a','lamp_b':'light.test_b'}
def stages(out):return [json.loads(line) for line in out.getvalue().splitlines() if line.startswith('{"event":"light_trace"')]
def named(rows):return [r['stage'] for r in rows if r['stage']!='ha_state_read']

class DeafHome(FakeHome):
    """A fake Home Assistant whose lamps ignore the first `deaf` service calls and obey after.
    `then_fail` makes every call after those raise, as an unreachable Home Assistant does."""
    def __init__(self,deaf=1,then_fail=False):
        super().__init__();self.deaf=deaf;self.then_fail=then_fail;self.times=[];self.during_wait=None
    def request(self,path,payload=None,timeout=5):
        if payload is None:
            # A read after a service call is the wait for the lamps: a test can act in it.
            if self.calls and self.during_wait:
                act,self.during_wait=self.during_wait,None;act()
            return super().request(path,payload,timeout)
        self.times.append(time.monotonic())
        if self.deaf>0:
            self.deaf-=1;self.calls.append((path.rsplit('/',1)[1],payload));return []
        if self.then_fail:
            self.calls.append((path.rsplit('/',1)[1],payload));raise TimeoutError()
        return super().request(path,payload,timeout)

# ---- the rule itself -------------------------------------------------------------------------
class PolicyTests(unittest.TestCase):
    def setUp(self):self.second=SecondAttempt()
    def hold(self,event):self.second.current=event
    def test_on_by_default_and_waits_five_seconds_after_the_second_request(self):
        self.assertTrue(self.second.enabled);self.assertEqual(self.second.seconds,5.0);self.assertEqual(light_actions.SECOND_ATTEMPT_SECONDS,5.0)
    def test_the_last_command_noted_may_be_sent_once_more(self):
        self.second.received('one');self.hold('one');self.assertIsNone(self.second.refusal())
    def test_never_a_third(self):
        self.second.received('one');self.hold('one');self.assertIsNone(self.second.refusal())
        self.second.repeat();self.assertEqual(self.second.refusal(),'already-repeated')
    def test_any_later_command_cancels_it(self):
        self.second.received('one');self.second.received('two');self.hold('one')
        self.assertEqual(self.second.refusal(),'newer-command')
        self.hold('two');self.assertIsNone(self.second.refusal())
    def test_a_tablet_that_has_gone_gets_none(self):
        here=[True];self.second.received('one',lambda:here[0]);self.hold('one')
        self.assertIsNone(self.second.refusal());here[0]=False;self.assertEqual(self.second.refusal(),'session-ended')
    def test_a_command_that_was_not_noted_is_never_repeated(self):
        self.hold('unseen');self.assertEqual(self.second.refusal(),'not-noted')
        self.hold(None);self.assertEqual(self.second.refusal(),'not-noted')
    def test_off_refuses_everything(self):
        self.second.enabled=False;self.second.received('one');self.hold('one');self.assertEqual(self.second.refusal(),'off')
    def test_a_finished_command_is_forgotten_and_the_notes_are_bounded(self):
        self.second.received('one');self.hold('one');self.second.repeat();self.second.finished('one')
        self.assertEqual((self.second.noted,self.second.repeated),({},set()));self.assertEqual(self.second.refusal(),'not-noted')
        for n in range(200):self.second.received('e%d'%n)
        self.assertLessEqual(len(self.second.noted),64);self.assertIn('e199',self.second.noted)
    def test_the_repeat_waits_out_the_pacing_interval(self):
        self.second.spacing=.2;self.second.received('one');self.hold('one');self.second.left();start=time.monotonic()
        self.second.repeat();self.assertGreaterEqual(time.monotonic()-start,.19)
        self.second.spacing=0;self.second.received('two');self.hold('two');self.second.left();start=time.monotonic()
        self.second.repeat();self.assertLess(time.monotonic()-start,.1)
    def test_the_longest_wait_still_ends_inside_the_tablets_thirty_seconds(self):
        # held once for pacing, the wait for the first request, the wait for the second; and
        # where each lamp has its own request, one more interval between the two of each attempt
        longest=server.LIGHT_PACE_MAX+light_groups.CONFIRMATION_SECONDS+light_actions.SECOND_ATTEMPT_SECONDS
        self.assertEqual(longest,15.0);self.assertLess(longest+2*server.LIGHT_PACE_MAX,30)
        # one lamp on a gateway without room controls waits twelve seconds for the first
        self.assertLess(server.LIGHT_PACE_MAX+12.0+light_actions.SECOND_ATTEMPT_SECONDS,30)

# ---- one lamp ----------------------------------------------------------------------------------
class OneLampTests(unittest.TestCase):
    """HomeAssistantLights.execute with a mocked Home Assistant. `reports` is what the lamp
    says at each read; a callable is asked how many service requests have been made."""
    def adapter(self,reports,noted=True,fails=()):
        a=HomeAssistantLights('https://example.test','test',BINDINGS);a.confirmation_seconds=.05;a.second.seconds=.05
        self.sent=[]
        def request(path,payload=None,timeout=5):
            self.sent.append((path,payload))
            if len(self.sent) in fails:raise TimeoutError('private backend detail')
            return []
        a.request=request;a.state=lambda control,timeout=5:reports(len(self.sent))
        self.event=str(uuid.uuid4())
        if noted:a.second.received(self.event)
        a.second.current=self.event
        return a
    def run_traced(self,a,value=True):
        out=io.StringIO()
        with contextlib.redirect_stdout(out):result=a.execute('lamp_a',value)
        return result,stages(out)
    def test_confirmed_the_first_time_sends_nothing_more(self):
        a=self.adapter(lambda n:True);result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'state-confirmed','observed':True});self.assertEqual(len(self.sent),1)
        self.assertEqual(named(rows),['service_started','service_accepted','confirmation_observed'])
    def test_not_followed_is_sent_once_more_and_the_receipt_says_so(self):
        a=self.adapter(lambda n:n>=2);result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'state-confirmed','observed':True,'attempts':2})
        self.assertEqual(self.sent,[('/api/services/light/turn_on',{'entity_id':'light.test_a'})]*2)      # the same request, to the same service
        self.assertEqual(named(rows),['service_started','service_accepted','confirmation_observed','first_attempt_unconfirmed',
                                      'second_attempt_started','second_attempt_accepted','confirmation_observed','second_attempt_observed'])
        seen={r['stage']:r for r in rows}
        self.assertIs(seen['first_attempt_unconfirmed']['observed'],False)
        self.assertEqual((seen['second_attempt_observed']['observed'],seen['second_attempt_observed']['execution']),(True,'state-confirmed'))
    def test_off_is_repeated_as_off(self):
        a=self.adapter(lambda n:n<2);result,_=self.run_traced(a,False)
        self.assertEqual(result,{'execution':'state-confirmed','observed':False,'attempts':2})
        self.assertEqual(self.sent,[('/api/services/light/turn_off',{'entity_id':'light.test_a'})]*2)
    def test_still_not_followed_is_unknown_and_never_sent_a_third_time(self):
        a=self.adapter(lambda n:False);result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False,'attempts':2});self.assertEqual(len(self.sent),2)
        self.assertEqual(rows[-1]['stage'],'second_attempt_observed');self.assertEqual(rows[-1]['execution'],'unknown')
        self.assertEqual(a.second.refusal(),'already-repeated')
    def test_a_newer_command_cancels_the_repeat(self):
        holder={}
        def reports(n):
            holder['a'].second.received('a newer command');return False
        a=holder['a']=self.adapter(reports);result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False});self.assertEqual(len(self.sent),1)
        self.assertEqual((rows[-1]['stage'],rows[-1]['reason']),('second_attempt_skipped','newer-command'))
    def test_a_tablet_that_left_during_the_wait_gets_no_repeat(self):
        a=self.adapter(lambda n:False,noted=False);a.second.received(self.event,lambda:False)
        result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False});self.assertEqual(len(self.sent),1)
        self.assertEqual((rows[-1]['stage'],rows[-1]['reason']),('second_attempt_skipped','session-ended'))
    def test_a_first_request_that_failed_is_not_sent_again(self):
        a=self.adapter(lambda n:False,fails=(1,))
        with self.assertRaises(TimeoutError):a.execute('lamp_a',True)
        self.assertEqual(len(self.sent),1)
    def test_a_second_request_that_failed_is_unknown_and_there_is_no_third(self):
        a=self.adapter(lambda n:False,fails=(2,));result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False,'attempts':2});self.assertEqual(len(self.sent),2)
        self.assertEqual((rows[-1]['stage'],rows[-1]['error']),('second_attempt_backend_error','timeout'))
        self.assertNotIn('private',json.dumps(rows))
    def test_switched_off_it_is_one_request_and_todays_trace(self):
        a=self.adapter(lambda n:False);a.second.enabled=False;result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False});self.assertEqual(len(self.sent),1)
        self.assertEqual(named(rows),['service_started','service_accepted','confirmation_observed'])
    def test_a_command_the_gateway_did_not_note_is_one_request_and_todays_trace(self):
        a=self.adapter(lambda n:False,noted=False);result,rows=self.run_traced(a)
        self.assertEqual(result,{'execution':'unknown','observed':False});self.assertEqual(len(self.sent),1)
        self.assertEqual(named(rows),['service_started','service_accepted','confirmation_observed'])
    def test_the_repeat_is_no_closer_to_the_first_than_the_pacing_interval(self):
        a=self.adapter(lambda n:False);a.second.spacing=.25;times=[];inner=a.request
        def request(path,payload=None,timeout=5):
            times.append(time.monotonic());return inner(path,payload,timeout)
        a.request=request;a.execute('lamp_a',True)
        self.assertEqual(len(times),2);self.assertGreaterEqual(times[1]-times[0],.24)

class OneLampLedgerTests(unittest.TestCase):
    """Through the durable ledger, as the gateway runs it."""
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.path=Path(self.tmp.name)/'actions.db'
        self.adapter=HomeAssistantLights('https://example.test','test',BINDINGS);self.adapter.confirmation_seconds=.05;self.adapter.second.seconds=.05
        self.sent=[];self.follows_from=99;self.fail=None
        def request(path,payload=None,timeout=5):
            self.sent.append(path)
            if self.fail:raise self.fail
            return []
        self.adapter.request=request;self.adapter.state=lambda control,timeout=5:len(self.sent)>=self.follows_from
        self.actions=LightActions(self.path,self.adapter,['test-device']);self.event=str(uuid.uuid4())
    def tearDown(self):self.actions.close();self.tmp.cleanup()
    def call(self,event=None):
        event=event or self.event;self.adapter.second.received(event)
        try:return self.actions.handle('test-device',event,'lamp_a',True)
        finally:self.adapter.second.finished(event)
    def test_the_receipt_is_recorded_with_the_attempt_and_the_event_is_never_carried_out_again(self):
        self.follows_from=2
        self.assertEqual(self.call(),{'execution':'state-confirmed','observed':True,'attempts':2});self.assertEqual(len(self.sent),2)
        self.assertEqual(self.call(),{'execution':'state-confirmed','observed':True,'attempts':2});self.assertEqual(len(self.sent),2)
        self.actions.close();self.actions=LightActions(self.path,self.adapter,['test-device'])          # a restart
        self.assertEqual(self.call(),{'execution':'state-confirmed','observed':True,'attempts':2});self.assertEqual(len(self.sent),2)
    def test_an_unknown_after_two_attempts_stays_unknown_whatever_is_asked_again(self):
        self.assertEqual(self.call(),{'execution':'unknown','observed':False,'attempts':2});self.assertEqual(len(self.sent),2)
        self.follows_from=0
        self.assertEqual(self.call(),{'execution':'unknown','observed':False,'attempts':2});self.assertEqual(len(self.sent),2)
    def test_refused_or_failed_by_home_assistant_is_one_request(self):
        for failure in (TimeoutError(),urllib.error.URLError('down'),urllib.error.HTTPError('u',500,'private',{},None),urllib.error.HTTPError('u',401,'private',{},None)):
            self.sent.clear();self.fail=failure
            self.assertEqual(self.call(str(uuid.uuid4())),{'execution':'unknown','observed':None});self.assertEqual(len(self.sent),1,repr(failure))
    def test_an_intent_left_by_a_crash_is_never_sent_after_the_restart(self):
        self.actions.db.execute('INSERT INTO actions VALUES(?,?,?,NULL)',('test-device',self.event,json.dumps(['lamp_a','light.test_a',True],separators=(',',':'))));self.actions.db.commit()
        self.assertEqual(self.call(),{'execution':'unknown','observed':None});self.assertEqual(self.sent,[])
    def test_the_command_in_hand_is_put_down_afterwards(self):
        self.call();self.assertIsNone(self.adapter.second.current)
        self.fail=TimeoutError();self.call(str(uuid.uuid4()));self.assertIsNone(self.adapter.second.current)
    def test_a_receipt_that_claims_anything_else_about_attempts_is_not_recorded_as_such(self):
        for claim in (1,3,True,'2',None):
            self.adapter.execute=lambda control,value,claim=claim:{'execution':'state-confirmed','observed':True,'attempts':claim}
            result=self.call(str(uuid.uuid4()))
            self.assertIn(result,({'execution':'unknown','observed':None},{'execution':'state-confirmed','observed':True}),claim)
            if claim is not None:self.assertEqual(result,{'execution':'unknown','observed':None},claim)

# ---- the room ----------------------------------------------------------------------------------
class RoomTests(unittest.TestCase):
    """Room commands with a room entity: one request to the room, and one more if not followed."""
    entity=ROOM
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.lighting=Lighting(CONFIG,Path(self.tmp.name)/'ledger.db')
        self.groups=LightGroups(self.lighting,'room',self.entity);self.groups.confirmation_seconds=.3
        self.second=self.lighting.adapter.second;self.second.seconds=.3
        self.use(DeafHome(1))
    def tearDown(self):self.lighting.close();self.tmp.cleanup()
    def use(self,home,both_on=True):
        self.home=home;self.lighting.adapter.request=home.request
        if both_on:
            for entity in (A,B):home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
    def ask(self,kind,value,event=None,noted=True):
        event=event or str(uuid.uuid4());out=io.StringIO()
        if noted:self.second.received(event)
        try:
            with contextlib.redirect_stdout(out):result=self.groups.handle('test-tablet',event,kind,value)
        finally:self.second.finished(event)
        self.rows=stages(out);return result
    def group_stages(self):return [r['stage'] for r in self.rows if r['stage'].startswith('group_')]
    def test_confirmed_the_first_time_sends_nothing_more(self):
        self.use(DeafHome(0))
        self.assertEqual(self.ask('level',40),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual(self.group_stages(),['group_service_accepted'])
    def test_every_kind_of_request_is_sent_once_more_as_the_same_request(self):
        for kind,value,service,extra in (('power',False,'turn_off',{}),('power',True,'turn_on',{}),('level',40,'turn_on',{'brightness_pct':40}),
                                         ('tone','blue','turn_on',{'rgb_color':[0,0,255]}),('scene','night','turn_on',{'brightness_pct':5}),('scene','all_off','turn_off',{})):
            self.use(DeafHome(1))
            if (kind,value)==('power',True):
                for entity in (A,B):self.home.lamps[entity]=ha('off')
            self.assertEqual(self.ask(kind,value),{'execution':'state-confirmed','attempts':2},(kind,value))
            self.assertEqual(self.home.calls,[(service,{'entity_id':ROOM,**extra})]*2,(kind,value))
    def test_the_trace_shows_the_first_accept_the_second_send_and_what_was_seen_after_each(self):
        self.ask('level',40)
        self.assertEqual(self.group_stages(),['group_service_accepted','group_first_unconfirmed','group_second_attempt_accepted','group_second_attempt_observed'])
        sent=[(r['control'],r['requested']) for r in self.rows if r['stage'] in ('group_service_accepted','group_second_attempt_accepted')]
        self.assertEqual(sent,[('room',40),('room',40)]);self.assertEqual(self.rows[-1]['execution'],'state-confirmed')
        self.assertNotIn('light.',json.dumps(self.rows))
    def test_still_not_followed_is_unknown_and_never_sent_a_third_time(self):
        self.use(DeafHome(99))
        self.assertEqual(self.ask('power',False),{'execution':'unknown','attempts':2});self.assertEqual(len(self.home.calls),2)
        self.assertEqual(self.rows[-1]['stage'],'group_second_attempt_observed');self.assertEqual(self.rows[-1]['execution'],'unknown')
    def test_a_newer_command_cancels_the_repeat(self):
        self.use(DeafHome(99));self.home.during_wait=lambda:self.second.received('a newer command')
        self.assertEqual(self.ask('level',40),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual((self.rows[-1]['stage'],self.rows[-1]['reason']),('group_second_attempt_skipped','newer-command'))
    def test_a_tablet_that_left_gets_no_repeat(self):
        self.use(DeafHome(99));event=str(uuid.uuid4());self.second.received(event,lambda:False)
        self.assertEqual(self.ask('level',40,event,noted=False),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual(self.rows[-1]['reason'],'session-ended')
    def test_a_first_request_that_failed_is_not_sent_again(self):
        self.use(DeafHome(0));self.home.fail={ROOM}
        self.assertEqual(self.ask('power',False),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual(self.group_stages(),['group_backend_error'])
    def test_a_second_request_that_failed_is_unknown_and_there_is_no_third(self):
        self.use(DeafHome(1,then_fail=True))
        self.assertEqual(self.ask('power',False),{'execution':'unknown','attempts':2});self.assertEqual(len(self.home.calls),2)
        self.assertEqual(self.group_stages()[-2:],['group_second_attempt_backend_error','group_second_attempt_observed'])
    def test_switched_off_it_is_one_request_and_todays_trace(self):
        self.use(DeafHome(99));self.second.enabled=False
        self.assertEqual(self.ask('level',40),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual(self.group_stages(),['group_service_accepted'])
    def test_a_command_the_gateway_did_not_note_is_one_request(self):
        self.use(DeafHome(99))
        self.assertEqual(self.ask('level',40,noted=False),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual(self.group_stages(),['group_service_accepted'])
    def test_an_off_that_one_lamp_obeyed_is_repeated_to_the_lamp_still_lit(self):
        # The lamps' group obeys "off" only while every lamp is on, so a second "off" to the
        # room would be ignored. It goes to the lamp that is still lit, as one request.
        self.use(DeafHome(0));obey=self.home.apply;first=[True]
        def apply(path,payload,lamp):
            if first[0] and lamp is self.home.lamps[B]:return None        # B misses the room's off
            return obey(path,payload,lamp)
        self.home.apply=apply;self.home.during_wait=lambda:first.__setitem__(0,False)
        self.assertEqual(self.ask('power',False),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM}),('turn_off',{'entity_id':B})])
    def test_a_lamp_that_went_off_since_is_not_lit_by_a_repeated_level(self):
        self.use(DeafHome(1));self.home.during_wait=lambda:self.home.lamps[B].update(state='off',attributes={})
        self.assertEqual(self.ask('level',40),{'execution':'unknown','attempts':2})      # B can no longer report the level
        self.assertEqual(self.home.calls,[('turn_on',{'entity_id':ROOM,'brightness_pct':40}),('turn_on',{'entity_id':A,'brightness_pct':40})])
        self.assertEqual(self.home.lamps[B]['state'],'off')
    def test_a_lamp_switched_off_at_the_wall_mid_command_leaves_the_repeat_to_the_other(self):
        # B goes away during the wait: the one repeat goes to A alone, and A's report is enough.
        self.use(DeafHome(99));self.home.during_wait=lambda:self.home.lamps.__setitem__(B,ha('unavailable'))
        self.assertEqual(self.ask('power',False),{'execution':'unknown','attempts':2})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':ROOM}),('turn_off',{'entity_id':A})])
    def test_no_repeat_when_no_lamp_is_left_to_take_one(self):
        self.use(DeafHome(99))
        def gone():
            for e in (A,B):self.home.lamps[e]=ha('unavailable')
        self.home.during_wait=gone
        self.assertEqual(self.ask('power',False),{'execution':'unknown'});self.assertEqual(len(self.home.calls),1)
        self.assertEqual((self.rows[-1]['stage'],self.rows[-1]['reason']),('group_second_attempt_skipped','no-route'))
    def test_followed_between_the_last_look_and_the_repeat_is_confirmed_without_one(self):
        self.use(DeafHome(99));inner=self.groups.wait
        def wait(targets,kind,value,seconds):
            done=inner(targets,kind,value,seconds)
            for entity in (A,B):self.home.lamps[entity]=ha('off')            # the lamps report it just after the wait ended
            return done
        self.groups.wait=wait
        self.assertEqual(self.ask('power',False),{'execution':'state-confirmed'});self.assertEqual(len(self.home.calls),1)
    def test_never_more_than_two_requests_whatever_is_asked(self):
        for lit in (False,True):
            for kind,value in (('power',True),('power',False),('scene','morning'),('scene','all_off'),('level',40),('tone','warm')):
                self.use(DeafHome(99),both_on=lit);self.ask(kind,value);self.assertLessEqual(len(self.home.calls),2,(lit,kind,value))
    def test_the_ledger_records_the_attempt_and_never_carries_the_event_out_again(self):
        event=str(uuid.uuid4())
        self.assertEqual(self.ask('level',40,event),{'execution':'state-confirmed','attempts':2});self.assertEqual(len(self.home.calls),2)
        self.assertEqual(self.ask('level',40,event),{'execution':'state-confirmed','attempts':2});self.assertEqual(len(self.home.calls),2)
        self.assertEqual(self.group_stages(),[])
    def test_the_repeat_is_no_closer_to_the_first_than_the_pacing_interval(self):
        self.use(DeafHome(1));self.groups.confirmation_seconds=.05;self.second.spacing=.4
        self.assertEqual(self.ask('level',40),{'execution':'state-confirmed','attempts':2})
        self.assertEqual(len(self.home.times),2);self.assertGreaterEqual(self.home.times[1]-self.home.times[0],.39)
    def test_the_command_in_hand_is_put_down_afterwards(self):
        self.ask('level',40);self.assertIsNone(self.second.current)

class LampByLampTests(RoomTests):
    """Without a room entity each lamp has its own request. A repeat goes only to a lamp that
    has not reported it, still as one request for that lamp."""
    entity=None
    test_every_kind_of_request_is_sent_once_more_as_the_same_request=None
    test_an_off_that_one_lamp_obeyed_is_repeated_to_the_lamp_still_lit=None
    test_a_lamp_that_went_off_since_is_not_lit_by_a_repeated_level=None
    test_the_trace_shows_the_first_accept_the_second_send_and_what_was_seen_after_each=None
    test_still_not_followed_is_unknown_and_never_sent_a_third_time=None
    test_a_first_request_that_failed_is_not_sent_again=None
    test_a_second_request_that_failed_is_unknown_and_there_is_no_third=None
    test_a_lamp_switched_off_at_the_wall_mid_command_leaves_the_repeat_to_the_other=None
    test_no_repeat_when_no_lamp_is_left_to_take_one=None
    test_followed_between_the_last_look_and_the_repeat_is_confirmed_without_one=None
    test_never_more_than_two_requests_whatever_is_asked=None
    test_the_ledger_records_the_attempt_and_never_carries_the_event_out_again=None
    test_the_repeat_is_no_closer_to_the_first_than_the_pacing_interval=None
    test_a_command_the_gateway_did_not_note_is_one_request=None
    test_a_newer_command_cancels_the_repeat=None
    test_a_tablet_that_left_gets_no_repeat=None
    test_confirmed_the_first_time_sends_nothing_more=None
    test_switched_off_it_is_one_request_and_todays_trace=None
    def lamps_sent(self):return [c[1]['entity_id'] for c in self.home.calls]
    def test_confirmed_the_first_time_each_lamp_gets_its_one_request(self):
        self.use(DeafHome(0))
        self.assertEqual(self.ask('level',40),{'execution':'state-confirmed'});self.assertEqual(self.lamps_sent(),[A,B])
    def test_not_followed_by_either_lamp_each_gets_one_more_and_never_a_third(self):
        self.use(DeafHome(99))
        self.assertEqual(self.ask('level',40),{'execution':'unknown','attempts':2});self.assertEqual(self.lamps_sent(),[A,B,A,B])
    def test_a_newer_command_or_a_tablet_that_left_or_the_switch_off_means_one_request_each(self):
        self.use(DeafHome(99));self.home.during_wait=lambda:self.second.received('a newer command')
        self.assertEqual(self.ask('level',40),{'execution':'unknown'});self.assertEqual(self.lamps_sent(),[A,B])
        self.use(DeafHome(99));event=str(uuid.uuid4());self.second.received(event,lambda:False)
        self.assertEqual(self.ask('level',40,event,noted=False),{'execution':'unknown'});self.assertEqual(self.lamps_sent(),[A,B])
        self.use(DeafHome(99))
        self.assertEqual(self.ask('level',40,noted=False),{'execution':'unknown'});self.assertEqual(self.lamps_sent(),[A,B])
        self.use(DeafHome(99));self.second.enabled=False
        self.assertEqual(self.ask('level',40),{'execution':'unknown'});self.assertEqual(self.lamps_sent(),[A,B])
        self.assertEqual(self.group_stages(),['group_service_accepted','group_service_accepted'])
    def test_only_the_lamp_that_did_not_follow_gets_the_repeat(self):
        self.use(DeafHome(0));obey=self.home.apply;first=[True]
        def apply(path,payload,lamp):
            if first[0] and lamp is self.home.lamps[B]:return None        # B misses its first request
            return obey(path,payload,lamp)
        self.home.apply=apply;self.home.during_wait=lambda:first.__setitem__(0,False)
        self.assertEqual(self.ask('level',40),{'execution':'state-confirmed','attempts':2})
        self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A,B,B])
        sent=[(r['stage'],r['control']) for r in self.rows if r['stage'].endswith('accepted')]
        self.assertEqual(sent,[('group_service_accepted','lamp_a'),('group_service_accepted','lamp_b'),('group_second_attempt_accepted','lamp_b')])
    def test_no_lamp_is_ever_sent_more_than_two_requests(self):
        for kind,value in (('scene','morning'),('scene','all_off'),('level',40),('tone','warm')):
            self.use(DeafHome(99));self.ask(kind,value)
            for entity in (A,B):self.assertLessEqual(sum(c[1]['entity_id']==entity for c in self.home.calls),2,(kind,value))
    def test_a_first_request_that_failed_for_one_lamp_stops_any_repeat(self):
        self.use(DeafHome(0));self.home.fail={A}
        self.assertEqual(self.ask('level',40),{'execution':'unknown'});self.assertEqual([c[1]['entity_id'] for c in self.home.calls],[A,B])

# ---- over the real transport -------------------------------------------------------------------
L=['light-state-v1'];G=L+['light-group-v1'];ATTEMPTS='light-attempts-v1'
class SwitchTests(unittest.TestCase):
    def test_the_capability_is_optional_and_last(self):
        for ok in (L+[ATTEMPTS],G+[ATTEMPTS],G+['light-room-v1',ATTEMPTS],G+['light-room-v1','tv-key-v1',ATTEMPTS],L+['tv-key-v1',ATTEMPTS]):self.assertTrue(valid_actions(ok),ok)
        for bad in ([ATTEMPTS],[ATTEMPTS]+L,L+[ATTEMPTS,'light-group-v1'],L+[ATTEMPTS,'tv-key-v1'],L+[ATTEMPTS,ATTEMPTS]):self.assertFalse(valid_actions(bad),bad)
    def test_the_option_turns_it_off_without_a_code_change(self):
        with tempfile.TemporaryDirectory() as root:
            lighting=Lighting(CONFIG,Path(root)/'ledger.db')
            try:
                self.assertTrue(lighting.adapter.second.enabled)                       # on unless told otherwise
                server.light_second_attempt(lighting,'on');self.assertTrue(lighting.adapter.second.enabled)
                server.light_second_attempt(lighting,'off');self.assertFalse(lighting.adapter.second.enabled)
            finally:lighting.close()
        server.light_second_attempt(None,'on')                                         # a gateway without lamps runs as before
        for bad in ((None,'off'),(None,'maybe'),(None,None),(None,True)):
            with self.assertRaises(ValueError,msg=repr(bad)):server.light_second_attempt(*bad)
    def test_the_command_line_knows_the_option_and_defaults_to_on(self):
        here=os.path.dirname(os.path.abspath(server.__file__))
        text=subprocess.run([sys.executable,'server.py','--help'],cwd=here,capture_output=True,text=True,check=True).stdout
        self.assertIn('--light-second-attempt {on,off}',text)
        source=open(os.path.join(here,'server.py')).read()
        self.assertIn("'--light-second-attempt',choices=('on','off'),default='on'",source)
        bad=subprocess.run([sys.executable,'server.py','--credentials','c','--interface','i','--cert','c','--key','k','--light-second-attempt','twice'],cwd=here,capture_output=True,text=True)
        self.assertNotEqual(bad.returncode,0);self.assertIn('invalid choice',bad.stderr)

class LiveTests(unittest.IsolatedAsyncioTestCase):
    """Two tablets on one gateway with the room entity, as the bedroom's runs, and a fake Home
    Assistant behind it."""
    probe=test_transport.TransportTests.probe
    entity=ROOM
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.tokens={'test-tablet':self.token,'other-tablet':'t'*43}
        self.gateway=Gateway(dict(self.tokens),{'version':1,'title':'TLS test','controls':[{'id':'relax','type':'button','label':'Relax'}]})
        self.home=DeafHome(99);self.lighting=Lighting({**CONFIG,'allowed_devices':list(self.tokens)},self.root/'ledger.db');self.lighting.adapter.request=self.home.request
        for entity in (A,B):self.home.lamps[entity]=ha('on',brightness=128,color_mode='color_temp',color_temp_kelvin=4000)
        self.groups=LightGroups(self.lighting,'room',self.entity);self.groups.confirmation_seconds=.4
        self.lighting.adapter.confirmation_seconds=.4;self.second=self.lighting.adapter.second;self.second.seconds=.4
        self.gateway.lighting=self.lighting;self.gateway.groups=self.groups
        self.gateway.light_states=await self.lighting.states();await self.gateway.refresh_groups()
    async def asyncTearDown(self):
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        await test_transport.TransportTests.asyncTearDown(self);self.lighting.close()
    async def tablet(self,actions,device='test-tablet'):
        ctx=ssl.create_default_context(cafile=str(self.ca))
        r,w=await asyncio.open_connection('127.0.0.1',self.port,ssl=ctx,server_hostname='localhost')
        await self.gateway.write(w,{'v':1,'type':'hello','device_id':device,'token':self.tokens[device]})
        self.assertEqual((await self.gateway.read(r))['type'],'snapshot')
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
        self.assertEqual((await self.gateway.read(r))['type'],'lighting')
        if 'light-group-v1' in actions:self.assertEqual((await self.gateway.read(r))['type'],'light_groups')
        return r,w
    async def answer(self,r,kind):
        """The next message of this type; lamp and room frames in between are passed over."""
        while True:
            message=await asyncio.wait_for(self.gateway.read(r),5)
            if message['type']==kind:return message
    def level(self,value=40):return {'v':1,'type':'light_set','event_id':str(uuid.uuid4()),'group':'room','kind':'level','value':value}
    def lamp(self,control='lamp_a',value=False):return {'v':1,'type':'interaction','event_id':str(uuid.uuid4()),'control':control,'value':value}
    async def test_a_room_request_not_followed_is_sent_once_more_and_then_confirmed(self):
        self.home.deaf=1;r,w=await self.tablet(G);request=self.level();await self.gateway.write(w,request)
        self.assertEqual((await self.answer(r,'ack'))['execution'],'pending')
        # A tablet that did not ask for `attempts` is sent the result exactly as before.
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed'})
        self.assertEqual(len(self.home.calls),2);self.assertEqual((await self.answer(r,'light_groups'))['groups'][0]['level'],40);await hang_up(w)
    async def test_still_not_followed_is_unknown_after_exactly_two_requests(self):
        r,w=await self.tablet(G);request=self.level();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'unknown'})
        await asyncio.sleep(1.2);self.assertEqual(len(self.home.calls),2);await hang_up(w)
    async def test_a_tablet_that_asked_is_told_how_many_attempts_were_made(self):
        r,w=await self.tablet(G+[ATTEMPTS])
        self.home.deaf=0;request=self.level(30);await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed','attempts':1})
        self.home.deaf=1;request=self.level(50);await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'state-confirmed','attempts':2})
        self.home.deaf=99;request=self.level(60);await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'unknown','attempts':2})
        self.home.deaf=99;request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'action_result'),{'v':1,'type':'action_result','event_id':request['event_id'],'execution':'unknown','observed':True,'attempts':2})
        self.home.deaf=0;request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'action_result'),{'v':1,'type':'action_result','event_id':request['event_id'],'execution':'state-confirmed','observed':False,'attempts':1})
        await hang_up(w)
    async def test_one_lamp_not_followed_is_sent_once_more(self):
        self.home.deaf=1;r,w=await self.tablet(L);request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual((await self.answer(r,'ack'))['execution'],'pending')
        self.assertEqual(await self.answer(r,'action_result'),{'v':1,'type':'action_result','event_id':request['event_id'],'execution':'state-confirmed','observed':False})
        self.assertEqual(self.home.calls,[('turn_off',{'entity_id':A})]*2);await hang_up(w)
    async def test_one_lamp_still_not_followed_is_unknown_after_exactly_two_requests(self):
        r,w=await self.tablet(L);request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'action_result'),{'v':1,'type':'action_result','event_id':request['event_id'],'execution':'unknown','observed':True})
        await asyncio.sleep(1.2);self.assertEqual(len(self.home.calls),2);await hang_up(w)
    async def test_another_tablets_command_cancels_the_repeat_and_is_itself_carried_out(self):
        r,w=await self.tablet(G);other_r,other_w=await self.tablet(G,'other-tablet')
        first=self.level(40);await self.gateway.write(w,first);await self.answer(r,'ack')
        await asyncio.sleep(.1)                                                  # the first is accepted and being waited for
        self.home.deaf=0;later=self.level(70);await self.gateway.write(other_w,later);await self.answer(other_r,'ack')
        self.assertEqual((await self.answer(r,'light_set_result'))['execution'],'unknown')
        self.assertEqual((await self.answer(other_r,'light_set_result'))['execution'],'state-confirmed')
        # The first went once; nothing of it was sent after the later request arrived.
        self.assertEqual([c[1]['brightness_pct'] for c in self.home.calls],[40,70])
        self.assertEqual(self.home.lamps[A]['attributes']['brightness'],round(70*255/100))
        await hang_up(w);await hang_up(other_w)
    async def test_a_tablet_that_hung_up_gets_no_repeat(self):
        r,w=await self.tablet(G);await self.gateway.write(w,self.level());await self.answer(r,'ack')
        await asyncio.sleep(.1);await hang_up(w)
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True);await asyncio.sleep(.6)
        self.assertEqual(len(self.home.calls),1)
    async def test_the_next_request_may_follow_the_result_at_once(self):
        # The flaky CI failure (ValueError: frame): the gateway sent the result, then read the
        # room again, and only then let the tablet's next request in; a request sent the moment
        # the result arrived was refused as busy and the session ended. The read is held here
        # until the end, so the next requests always arrive while it is still going.
        release=asyncio.Event();groups=self.gateway.caps['light-groups'];refresh=groups.refresh
        async def slow():
            await release.wait();await refresh()
        groups.refresh=slow
        self.home.deaf=0;r,w=await self.tablet(G)
        await self.gateway.write(w,self.level(30))
        self.assertEqual((await self.answer(r,'light_set_result'))['execution'],'state-confirmed')
        request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'ack'),{'v':1,'type':'ack','event_id':request['event_id'],'outcome':'received','execution':'pending'})
        self.assertEqual((await self.answer(r,'action_result'))['execution'],'state-confirmed')
        await self.gateway.write(w,self.level(50))
        self.assertEqual((await self.answer(r,'light_set_result'))['execution'],'state-confirmed')
        release.set();await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True)
        self.assertEqual((self.second.noted,self.second.current),({},None));await hang_up(w)
    async def test_nothing_is_left_noted_after_a_command(self):
        r,w=await self.tablet(G);await self.gateway.write(w,self.level());await self.answer(r,'light_set_result')
        await self.gateway.write(w,self.lamp());await self.answer(r,'action_result');await asyncio.sleep(.05)
        self.assertEqual((self.second.noted,self.second.repeated,self.second.current),({},set(),None));await hang_up(w)
    async def test_switched_off_every_request_goes_exactly_once(self):
        server.light_second_attempt(self.lighting,'off')
        r,w=await self.tablet(G+[ATTEMPTS]);request=self.level();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'unknown','attempts':1})
        request=self.lamp();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'action_result'),{'v':1,'type':'action_result','event_id':request['event_id'],'execution':'unknown','observed':True,'attempts':1})
        await asyncio.sleep(1.0);self.assertEqual(len(self.home.calls),2);await hang_up(w)      # one for the room, one for the lamp
    async def test_pacing_holds_the_repeat_too(self):
        self.gateway.pace_lights(1.0);self.assertEqual(self.second.spacing,1.0)
        self.home.deaf=1;r,w=await self.tablet(G);await self.gateway.write(w,self.level())
        self.assertEqual((await self.answer(r,'light_set_result'))['execution'],'state-confirmed')
        self.assertEqual(len(self.home.times),2);self.assertGreaterEqual(self.home.times[1]-self.home.times[0],.99);await hang_up(w)
    # ---- with the Qt client: a runtime that knows nothing of second attempts ---------------------
    @staticmethod
    def rows(events):return [e['groups'][0] for e in events if e.get('event')=='room_view']
    async def test_qt_not_followed_once_is_confirmed_by_the_second_request(self):
        self.home.deaf=1
        events=await self.probe(3000,'room:level=30')
        self.assertNotIn(ATTEMPTS,self.gateway.capabilities['test-tablet']['actions'])
        rows=self.rows(events);self.assertEqual((rows[-1]['level'],rows[-1]['outcome'],rows[-1]['pending'],rows[-1]['enabled']),(30,'confirmed',False,True))
        self.assertEqual(len(self.home.calls),2);self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))
        self.assertEqual(sum(e.get('event')=='light_set_result' and e.get('execution')=='state-confirmed' for e in events),1)
    async def test_qt_never_followed_is_not_confirmed_after_two_requests_and_the_session_holds(self):
        events=await self.probe(3000,'room:level=30')
        rows=self.rows(events);self.assertEqual((rows[-1]['level'],rows[-1]['outcome'],rows[-1]['pending']),(50,'unknown',False))
        waiting=[r for r in rows if r['pending']];self.assertTrue(waiting);self.assertTrue(all(not r['enabled'] for r in waiting))
        self.assertEqual(len(self.home.calls),2);self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))

class LiveLampByLampTests(LiveTests):
    """A gateway without the room entity: a room request is one request per lamp, so the
    counts differ. One-lamp commands and what a tablet is told are the same and are inherited."""
    entity=None
    test_a_room_request_not_followed_is_sent_once_more_and_then_confirmed=None
    test_still_not_followed_is_unknown_after_exactly_two_requests=None
    test_another_tablets_command_cancels_the_repeat_and_is_itself_carried_out=None
    test_a_tablet_that_hung_up_gets_no_repeat=None
    test_switched_off_every_request_goes_exactly_once=None
    test_pacing_holds_the_repeat_too=None
    test_qt_not_followed_once_is_confirmed_by_the_second_request=None
    test_qt_never_followed_is_not_confirmed_after_two_requests_and_the_session_holds=None
    def lamps_sent(self):return [c[1]['entity_id'] for c in self.home.calls]
    async def test_never_followed_is_two_requests_for_each_lamp_and_no_more(self):
        r,w=await self.tablet(G);request=self.level();await self.gateway.write(w,request)
        self.assertEqual(await self.answer(r,'light_set_result'),{'v':1,'type':'light_set_result','event_id':request['event_id'],'execution':'unknown'})
        await asyncio.sleep(1.2);self.assertEqual(self.lamps_sent(),[A,B,A,B]);await hang_up(w)
    async def test_a_later_command_or_a_tablet_that_left_means_one_request_for_each_lamp(self):
        r,w=await self.tablet(G);other_r,other_w=await self.tablet(G,'other-tablet')
        await self.gateway.write(w,self.level(40));await self.answer(r,'ack');await asyncio.sleep(.1)
        self.home.deaf=0;await self.gateway.write(other_w,self.level(70));await self.answer(other_r,'ack')
        self.assertEqual((await self.answer(r,'light_set_result'))['execution'],'unknown')
        self.assertEqual((await self.answer(other_r,'light_set_result'))['execution'],'state-confirmed')
        self.assertEqual([(c[1]['entity_id'],c[1]['brightness_pct']) for c in self.home.calls],[(A,40),(B,40),(A,70),(B,70)])
        await hang_up(other_w);self.home.calls.clear();self.home.deaf=99
        await self.gateway.write(w,self.level(20));await self.answer(r,'ack');await asyncio.sleep(.1);await hang_up(w)
        await asyncio.gather(*list(self.gateway.light_tasks),return_exceptions=True);await asyncio.sleep(.6)
        self.assertEqual(self.lamps_sent(),[A,B])

if __name__=='__main__':unittest.main()
