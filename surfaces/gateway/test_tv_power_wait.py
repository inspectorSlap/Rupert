"""The wait after a power-on: who is asked whether the TV is on at the moment of a tap, the one
request held across a power-on and its one second attempt, and that nothing asks the TV on a timer.

The lane runs in virtual time: the loop's clock and time.monotonic move only when every task
waits, and the adapter's blocking calls run on the loop's thread, so each scene happens in an
exact order at exact seconds. The TV and Home Assistant are fakes; the TV's local API is also
checked over HTTP on 127.0.0.1, and the held request over the real TLS transport (RUPERT_PROBE
adds the Qt client). A model of the gateway's behaviour, not a measurement of a TV."""
import ast,asyncio,contextlib,http.server,io,json,threading,time,unittest,urllib.error,uuid
from pathlib import Path
from unittest import mock
import test_transport,tv as tv_module
from capabilities import tv as tv_capability
from tv import APPS,HomeAssistantTv,LocalTv,Tv
from test_tv import FakeTv,config
from test_light_groups import hang_up

BASE=['power_on','power_off','power_toggle','volume_up','volume_down','mute_toggle','up','down','ok','back','home']
APP_KEYS=['app_netflix','app_youtube']
TABLET='test-tablet'

class Clock:
    now=1000.0

class VirtualLoop(asyncio.SelectorEventLoop):
    """The clock moves only when every task waits: to the next timer, at once. A blocking call
    runs on the loop's thread, at once; a key's answer comes back `answer()` seconds later, as
    Home Assistant's does, with the lane free to do other things meanwhile."""
    def __init__(self,clock):
        super().__init__();self.clock=clock;self.commands=None;self.answer=lambda:0
        real=self._selector.select
        def select(timeout=None):
            if timeout is None:raise RuntimeError('every task waits for something that never comes')
            if timeout>0:self.clock.now+=timeout+1e-7
            return real(0)
        self._selector.select=select
    def time(self):return self.clock.now
    def run_in_executor(self,executor,func,*args):
        future=self.create_future()
        try:done=(future.set_result,func(*args))
        except BaseException as error:done=(future.set_exception,error)
        delay=self.answer() if executor is self.commands else 0
        if delay:self.call_later(delay,*done)
        else:done[0](done[1])
        return future

class OwnTv(FakeTv):
    """The fake Home Assistant TV, and the TV's own word beside it (HomeAssistantTv.power).
    `state` is what Home Assistant reports; `own` is what the TV itself says: True, False, None
    (no local API, or neither on nor standby), an exception (it did not answer) or a function.
    Every read of either is noted with its virtual second; a key's answer takes `answer` s."""
    def __init__(self,clock,own=None):
        super().__init__();self.nudges=[];self.clock=clock;self.own=own;self.asked=[];self.reads=[];self.sent_at=[];self.answer=0;self.applies=False
    def at(self):return round(self.clock.now-1000,3)
    def power(self):
        self.asked.append(self.at())
        if isinstance(self.own,Exception):raise self.own
        return self.own() if callable(self.own) else self.own
    def read(self):
        self.reads.append(self.at());return super().read()
    def nudge(self):self.nudges.append(self.at())
    def send(self,key):
        self.sent_at.append((self.at(),key));super().send(key)

class Scene(unittest.TestCase):
    """One TV with two app keys, its lane running, in virtual time. Which app is in front is not
    followed, as in every room (follow_front is off unless a room asks, and none does)."""
    own=None
    def setUp(self):
        self.clock=Clock();self.fake=OwnTv(self.clock,self.own);self.results=[];self.rows=[];self.out=io.StringIO()
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,extra=tuple(APP_KEYS),follow_front=False);self.addCleanup(self.tv.close)
    def at(self):return round(self.clock.now-1000,3)
    def go(self,scene):
        async def main():
            async def deliver(device,writer,action,outcome):self.results.append((self.at(),action,outcome))
            async def changed():self.rows.append((self.at(),self.tv.row()['power']))
            self.tv.deliver=deliver;self.tv.changed=changed
            await self.tv.refresh()
            lane=asyncio.create_task(self.tv.run());await asyncio.sleep(0)
            try:await scene()
            finally:
                lane.cancel()
                held=([self.tv.held[1]] if getattr(self.tv,'held',None) else [])+([self.tv.rousing] if self.tv.rousing else [])
                for task in held+list(self.tv.followers):task.cancel()
                await asyncio.gather(lane,*held,*list(self.tv.followers),*list(self.tv.flights),return_exceptions=True)
        loop=VirtualLoop(self.clock);loop.commands=self.tv.commands;loop.answer=lambda:self.fake.answer
        try:
            with mock.patch.object(time,'monotonic',lambda:self.clock.now),contextlib.redirect_stdout(self.out):
                loop.run_until_complete(main())
        finally:loop.close()
    def press(self,action,key,device=TABLET,writer=None):return self.tv.submit(device,writer or object(),action,key)
    def outcomes(self):return [(action,outcome) for _,action,outcome in self.results]
    def traces(self,*stages):
        rows=[json.loads(line) for line in self.out.getvalue().splitlines() if line.startswith('{"event":"tv_trace"')]
        return [r for r in rows if not stages or r['stage'] in stages]
    def off(self):self.fake.state['power']=False
    def on(self):self.fake.state['power']=True

class ReadSourceTests(Scene):
    """A tap that depends on whether the TV is on asks the TV itself, once, where it can."""
    def test_the_tv_itself_is_asked_and_an_app_goes_at_once_while_home_assistant_still_says_off(self):
        self.off();self.fake.own=True
        async def scene():
            reads=len(self.fake.reads)
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.assertEqual(self.fake.sent,['app_netflix']);self.assertEqual(self.outcomes(),[('a1','sent')])
            self.assertEqual(self.fake.asked,[0.0])                       # one read of the TV, at the tap
            self.assertEqual(len(self.fake.reads),reads)                  # and none of Home Assistant for it
            self.assertEqual(self.rows[0],(0.0,True))                     # every tablet is told the TV is on, at once
            self.assertIs(self.fake.state['power'],False)                 # Home Assistant has still not caught up
        self.go(scene)
        read=self.traces('on_read')
        self.assertEqual([(r['source'],r['power'],r['key']) for r in read],[('tv',True,'app_netflix')])
    def test_a_tv_that_stays_in_standby_is_never_sent_the_app_whatever_home_assistant_says(self):
        self.on();self.fake.own=False                                     # switched off by its own remote: Home Assistant trails
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent,['power_on','power_on'])       # turned on for the tap: two keys at most
            self.assertEqual(self.outcomes(),[('a1','unavailable')])       # and then the honest answer
        self.go(scene)
        self.assertEqual(len(self.traces('app_needs_tv_on')),1)
    def test_without_a_local_api_home_assistant_is_read_as_before(self):
        self.off()                                                        # own is None: no tv.local_api.host
        async def scene():
            reads=len(self.fake.reads)
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.assertEqual(self.outcomes(),[('a1','unavailable')]);self.assertEqual(len(self.fake.reads),reads+1)
            self.on();self.press('a2','app_youtube');await asyncio.sleep(1)
            self.assertEqual(self.outcomes()[-1],('a2','sent'));self.assertEqual(self.fake.sent,['app_youtube'])
        self.go(scene)
        self.assertEqual([(r['source'],r['power']) for r in self.traces('on_read')],[('home_assistant',False),('home_assistant',True)])
    def test_an_app_goes_to_a_tv_that_does_not_answer_and_the_row_says_unknown(self):
        # The TV on and silent on the network, Home Assistant reporting off: the app is sent
        # all the same, and the row says unknown.
        self.off();self.fake.own=TimeoutError()
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(10)
            self.assertEqual(self.fake.nudges,[0.0])                       # a wake packet first, never the toggle
            self.assertEqual(self.fake.sent_at,[(8.0,'app_netflix')]);self.assertEqual(self.outcomes(),[('a1','sent')])
            self.assertEqual(self.rows[0],(8.0,None))
            # Home Assistant still saying off changes nothing; its on ends the unknown.
            await self.tv.refresh();self.assertIsNone(self.tv.row()['power'])
            self.on();await self.tv.refresh();self.assertIs(self.tv.row()['power'],True)
            self.assertIsNone(self.tv.quiet)
        self.go(scene)
        self.assertEqual(len(self.traces('app_unanswered')),1)
    def test_an_http_error_or_a_malformed_answer_is_an_answer_not_silence(self):
        import urllib.error
        self.off()
        for odd in (urllib.error.HTTPError('http://tv/',404,'Not Found',{},None),ValueError('not json')):
            self.fake.own=odd;self.results.clear()
            async def scene():
                self.press('a1','app_netflix');await asyncio.sleep(1)
                self.assertEqual(self.outcomes(),[('a1','unavailable')],odd)
                self.assertIs(self.tv.row()['power'],False)
            self.go(scene)
        self.assertEqual(self.fake.sent,[])
    def test_an_unknown_row_ends_when_the_tv_answers_a_tap(self):
        self.off();self.fake.own=TimeoutError()
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(10)
            self.assertIsNone(self.tv.row()['power'])
            self.fake.own=False                                           # standby: the row says off
            self.press('a2','app_youtube');await asyncio.sleep(1)
            self.assertIs(self.tv.row()['power'],False)
            self.assertIsNone(self.tv.quiet)
        self.go(scene)
    def test_power_on_is_sent_while_the_row_is_unknown(self):
        # Nobody here can see the TV; the person can. The key is a toggle and they choose it.
        self.off();self.fake.own=TimeoutError()
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(10)
            self.press('a2','power_on');await asyncio.sleep(10)            # a wake packet and four looks first
            self.assertIn('power_on',self.fake.sent)
            self.assertEqual([o for a,o in self.outcomes() if a=='a2'][0],'sent')
        self.go(scene)
    def test_home_and_power_off_clear_what_is_on_the_tv(self):
        # Two apps, then Home: the tablet must not go on saying the app is on the TV.
        self.on();self.fake.own=True
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.assertEqual(self.tv.front,'app_netflix')
            self.press('a2','home');await asyncio.sleep(1)
            self.assertIsNone(self.tv.front)
            self.press('a3','app_youtube');await asyncio.sleep(1)
            self.assertEqual(self.tv.front,'app_youtube')
            self.press('a4','power_off');await asyncio.sleep(1)
            self.assertIsNone(self.tv.front)
        self.go(scene)
    def test_a_tv_that_does_not_answer_falls_back_to_home_assistant(self):
        self.on()
        for silent in (TimeoutError(),ConnectionRefusedError(),ValueError('not json')):
            self.fake.own=silent;self.fake.sent.clear();self.results.clear();self.out=io.StringIO()
            async def scene():
                self.press('a1','app_netflix');await asyncio.sleep(1)
                self.assertEqual(self.outcomes(),[('a1','sent')])
            self.go(scene)
            self.assertEqual(len(self.traces('own_read_error')),1,silent)
            self.assertEqual([r['source'] for r in self.traces('on_read')],['home_assistant'],silent)
    def test_an_answer_that_is_neither_on_nor_standby_falls_back_to_home_assistant(self):
        self.off()
        for odd in (None,'on',1,0):
            self.fake.own=(lambda value:lambda:value)(odd);self.results.clear()
            async def scene():
                self.press('a1','app_netflix');await asyncio.sleep(1)
                self.assertEqual(self.outcomes(),[('a1','unavailable')],odd)
            self.go(scene)
        self.assertEqual(self.fake.sent,[])
    def test_on_is_not_sent_to_a_tv_that_says_it_is_on_while_home_assistant_still_says_off(self):
        # The second tap on power during Home Assistant's lag: the key is a toggle and would
        # turn the TV off again.
        self.off();self.fake.own=True
        async def scene():
            self.press('a1','power_on');await asyncio.sleep(1)
            self.assertEqual(self.fake.sent,[]);self.assertEqual(self.outcomes(),[('a1','unavailable')])
            self.assertEqual(self.rows,[(0.0,True)]);self.assertEqual(self.fake.asked,[0.0])
        self.go(scene)
    def test_on_is_sent_once_to_a_tv_that_says_standby_and_is_reported_off(self):
        self.off();self.fake.own=lambda:bool(self.fake.sent)
        async def scene():
            self.press('a1','power_on');await asyncio.sleep(30)
            self.assertEqual(self.fake.sent,['power_on']);self.assertEqual(self.fake.asked,[0.0,2.0])
            self.assertEqual(self.outcomes(),[('a1','sent'),('a1','confirmed')])
        self.go(scene)
    def test_on_needs_the_row_to_say_off_as_well(self):
        self.on();self.fake.own=False        # standby by its own word, on in the row: the tablet would have sent Off
        async def scene():
            self.press('a1','power_on');await asyncio.sleep(1)
            self.assertEqual(self.fake.sent,[]);self.assertEqual(self.outcomes(),[('a1','unavailable')])
        self.go(scene)
    def test_one_read_for_each_tap_that_depends_on_it_and_none_for_any_other_key(self):
        self.on();self.fake.own=True
        async def scene():
            for n,key in enumerate(['up','ok','volume_up','back','home','mute_toggle','power_off']):
                self.press('k%d'%n,key);await asyncio.sleep(2)
            self.assertEqual(self.fake.asked,[])
            self.press('a1','app_netflix');await asyncio.sleep(2);self.press('a2','app_youtube');await asyncio.sleep(2)
            self.assertEqual(len(self.fake.asked),2)
        self.go(scene)

class LagTests(Scene):
    """Once the TV itself has said on, Home Assistant's off is its lag, for a bounded time."""
    def woken(self):
        self.off();self.fake.own=True;self.press('a1','app_netflix')
    def test_home_assistants_off_does_not_take_the_row_back_within_the_bound(self):
        self.assertEqual(self.tv.own_lag,30.0)
        async def scene():
            self.woken();await asyncio.sleep(1)
            for _ in range(5):                                             # the five-second poll, Home Assistant still off
                await asyncio.sleep(5);self.assertFalse(await self.tv.refresh());self.assertIs(self.tv.row()['power'],True)
            await asyncio.sleep(5)                                         # 31 s: the bound has passed
            self.assertTrue(await self.tv.refresh());self.assertIs(self.tv.row()['power'],False)
        self.go(scene)
    def test_home_assistants_on_ends_it_and_a_later_off_is_news(self):
        async def scene():
            self.woken();await asyncio.sleep(1)
            self.on();await asyncio.sleep(5);self.assertFalse(await self.tv.refresh())      # caught up: the row already said on
            self.off();await asyncio.sleep(5);self.assertTrue(await self.tv.refresh())      # turned off by another hand
            self.assertIs(self.tv.row()['power'],False)
        self.go(scene)
    def test_an_off_key_ends_it(self):
        async def scene():
            self.woken();await asyncio.sleep(1)
            self.press('a2','power_off');await asyncio.sleep(.5)
            self.assertEqual(self.fake.sent,['app_netflix','power_off'])
            self.assertTrue(await self.tv.refresh());self.assertIs(self.tv.row()['power'],False)
        self.go(scene)
    def test_a_home_assistant_that_stops_reporting_is_unavailable_not_on(self):
        async def scene():
            self.woken();await asyncio.sleep(1)
            self.fake.state={'available':False,'power':None,'muted':None}
            self.assertTrue(await self.tv.refresh());self.assertEqual(self.tv.row()['keys'],[])
        self.go(scene)
    def test_power_on_is_confirmed_by_the_tvs_own_word(self):
        # On goes out, Home Assistant never catches up in the confirmation window, an app tap's
        # read hears the TV say on: the next confirmation read finds the row on.
        self.off();self.fake.own=False;self.fake.answer=2.5
        async def scene():
            self.press('a1','power_on');await asyncio.sleep(3)
            self.fake.own=True;self.fake.answer=0;self.press('a2','app_netflix');await asyncio.sleep(3)
            self.assertEqual(self.outcomes(),[('a1','sent'),('a2','sent'),('a1','confirmed')])
            self.assertEqual([at for at,_,_ in self.results],[0.0,3.0,4.5])   # the look 2 s after the key's own answer
        self.go(scene)

class HoldTests(Scene):
    """After a power-on, ONE request the TV is not yet on for is held and tried once more: where
    only Home Assistant can say whether it is on. (Where the TV itself can be asked the tap turns
    it on and waits for its word: RouseTests.)"""
    own=None
    def setUp(self):
        super().setUp();self.off();self.fake.answer=2.5                    # Home Assistant answered the waking key in 2.5 s
    async def power(self):
        """On is tapped at second 0 and answered at 2.5; then keys are answered at once."""
        self.press('p1','power_on');await asyncio.sleep(3);self.fake.answer=0
        self.assertEqual(self.fake.sent,['power_on']);self.assertEqual(self.outcomes(),[('p1','sent')])
    def came_on_at(self,second):
        real=self.fake.read
        def read():
            if self.at()>=second:self.on()
            return real()
        self.fake.read=read
    def test_the_numbers(self):
        self.assertEqual((Tv.wake_window,Tv.hold_delay,Tv.own_lag),(20.0,4.0,30.0))
    def test_an_app_tapped_while_the_tv_comes_on_is_held_and_sent_on_its_second_attempt(self):
        self.came_on_at(5)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(.5)         # second 3: the TV still says standby
            self.assertEqual(self.fake.sent,['power_on']);self.assertEqual(self.outcomes(),[('p1','sent')])   # no answer yet: held
            self.assertEqual(self.tv.held[0].action,'a1')
            await asyncio.sleep(4)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(7.0,'app_netflix')])    # 4 s after the tap, once
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(7.0,'a1','sent')])
            self.assertEqual(self.fake.asked,[0.0,3.0,7.0])                # On's read, the tap's, the second attempt's
            self.assertIsNone(self.tv.held)
            self.assertIn((6.5,True),self.rows)                            # and the tablets are told the TV is on
            await asyncio.sleep(120)
            self.assertEqual(self.fake.sent,['power_on','app_netflix']);self.assertEqual(self.fake.asked,[0.0,3.0,7.0])
        self.go(scene)
        self.assertEqual([(t['stage'],t['action_id']) for t in self.traces('held','held_attempt','held_dropped')],[('held','a1'),('held_attempt','a1')])
    def test_there_is_one_second_attempt_and_never_a_third(self):
        async def scene():                                                 # the TV never comes on
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(120)
            self.assertEqual(self.fake.sent,['power_on'])
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(7.0,'a1','unavailable')])   # the honest result
            self.assertEqual(self.fake.asked,[0.0,3.0,7.0])
        self.go(scene)
        self.assertEqual([t['stage'] for t in self.traces('held','held_attempt','held_dropped','app_needs_tv_on')],['held','held_attempt','app_needs_tv_on'])
    def test_an_app_tapped_before_the_power_keys_own_answer_is_not_dropped_as_late(self):
        # "Power on, tap an app at once": the app waits behind the power key, which goes alone
        # and is answered at 2.5 s. A key that waits more than a second is dropped; this one is
        # held instead.
        self.came_on_at(5)
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(.5)
            self.press('a1','app_netflix');await asyncio.sleep(2.4);self.fake.answer=0
            self.assertEqual(self.outcomes(),[('p1','sent')]);self.assertEqual(self.tv.held[0].action,'a1')
            await asyncio.sleep(10)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(6.5,'app_netflix')])
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(6.5,'a1','sent')])   # 6 s after its tap: inside the tablet's 8
        self.go(scene)
    def test_an_ordinary_key_behind_the_power_key_is_still_dropped_as_late(self):
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(.5)
            self.press('k1','volume_down');await asyncio.sleep(3)
            self.assertEqual(self.outcomes(),[('p1','sent'),('k1','expired')]);self.assertEqual(self.fake.sent,['power_on'])
        self.go(scene)
    def test_without_a_power_on_nothing_is_held(self):
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(30)
            self.assertEqual(self.results,[(0.0,'a1','unavailable')]);self.assertEqual(self.fake.asked,[0.0])
        self.go(scene)
    def test_nothing_is_held_once_the_window_after_power_on_has_passed(self):
        async def scene():
            await self.power();await asyncio.sleep(16.9)
            self.press('a1','app_netflix');await asyncio.sleep(.05)        # 19.9 s after the key: still held
            self.assertEqual(self.tv.held[0].action,'a1');await asyncio.sleep(5)
            self.assertEqual(self.outcomes()[-1],('a1','unavailable'))
            self.press('a2','app_netflix');await asyncio.sleep(.05)        # 25 s after: the honest answer at once
            self.assertIsNone(self.tv.held);self.assertEqual(self.outcomes()[-1],('a2','unavailable'))
        self.go(scene)
    def test_a_newer_tap_replaces_the_held_one(self):
        self.came_on_at(6)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(2)
            self.press('a2','app_youtube');await asyncio.sleep(.5)         # second 5: still standby
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(5.0,'a1','expired')])
            self.assertEqual(self.tv.held[0].action,'a2')                  # one held, never two
            await asyncio.sleep(30)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(9.0,'app_youtube')])    # its own four seconds, Netflix never
            self.assertEqual([r for r in self.outcomes() if r[0]!='p1'],[('a1','expired'),('a2','sent')])
        self.go(scene)
        dropped=self.traces('held_dropped')
        self.assertEqual([(t['action_id'],t['reason']) for t in dropped],[('a1','replaced')])
    def test_a_newer_tap_that_goes_at_once_also_replaces_it(self):
        self.came_on_at(4)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(2)
            self.press('a2','app_youtube');await asyncio.sleep(30)         # second 5: the TV is on, YouTube goes
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(5.0,'app_youtube')])
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(5.0,'a1','expired')])
        self.go(scene)
    def test_a_power_key_replaces_it_and_closes_the_window(self):
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.press('p2','power_off');await asyncio.sleep(1)
            self.assertEqual(self.fake.sent,['power_on','power_off'])
            self.assertEqual([r for r in self.results if r[1]=='a1'],[(4.0,'a1','expired')])
            self.press('a2','app_netflix');await asyncio.sleep(30)         # after Off nothing is held
            self.assertEqual([r for r in self.results if r[1]=='a2'],[(5.0,'a2','unavailable')])
            self.assertEqual(self.fake.sent,['power_on','power_off'])
        self.go(scene)
    def test_an_ordinary_key_goes_as_before_and_leaves_the_held_one_alone(self):
        self.came_on_at(5)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.press('k1','volume_down');self.press('k2','ok');await asyncio.sleep(1)
            self.assertEqual(self.fake.sent,['power_on','volume_down','ok']);self.assertEqual(self.tv.held[0].action,'a1')
            await asyncio.sleep(10)
            self.assertEqual(self.fake.sent,['power_on','volume_down','ok','app_netflix'])
            self.assertEqual(self.fake.asked,[0.0,3.0,7.0])                # no read for the ordinary keys
        self.go(scene)
    def test_nothing_is_held_across_a_session_end(self):
        self.tv.devices=frozenset([TABLET,'other-tablet']);self.came_on_at(5)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(.5)
            self.tv.drop('other-tablet');self.assertEqual(self.tv.held[0].action,'a1')    # another tablet's end is not this one's
            self.tv.drop(TABLET);self.assertIsNone(self.tv.held)
            await asyncio.sleep(60)
            self.assertEqual(self.fake.sent,['power_on']);self.assertEqual(self.fake.asked,[0.0,3.0])   # not sent, not read for
            self.assertEqual([r for r in self.results if r[1]=='a1'],[])   # and no result for a session that is gone
        self.go(scene)
        self.assertEqual([(t['action_id'],t['reason']) for t in self.traces('held_dropped')],[('a1','session')])
    def test_a_session_that_ended_while_the_tv_was_asked_is_not_held(self):
        def gone():
            self.tv.drop(TABLET);return False
        async def scene():
            await self.power()
            self.fake.own=gone;await asyncio.sleep(.5)
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertIsNone(self.tv.held);self.assertEqual(self.fake.sent,['power_on'])
            self.assertEqual(self.traces('held'),[])
        self.go(scene)
    def test_an_uncertain_answer_drops_the_held_one_too(self):
        self.came_on_at(5)
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(1)
            self.fake.fail=TimeoutError();self.press('k1','ok');await asyncio.sleep(1);self.fake.fail=None
            self.assertEqual(self.outcomes()[-2:],[('k1','unknown'),('a1','expired')])
            await asyncio.sleep(30);self.assertEqual(self.fake.sent,['power_on','ok'])
        self.go(scene)
        self.assertEqual([(t['action_id'],t['reason']) for t in self.traces('held_dropped')],[('a1','uncertain')])
    def test_without_a_local_api_the_held_request_is_read_from_home_assistant(self):
        self.fake.own=None
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(.2)
            self.assertEqual(self.tv.held[0].action,'a1')
            await asyncio.sleep(3);self.on();await asyncio.sleep(10)       # Home Assistant catches up at second 6.2
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(7.0,'app_netflix')])
            self.assertEqual(self.fake.asked,[0.0,3.0,7.0])                # asked each time, and it had nothing to say
        self.go(scene)
        self.assertEqual([(t['action_id'],t['source'],t['power']) for t in self.traces('on_read')],
                         [('p1','home_assistant',False),('a1','home_assistant',False),('a1','home_assistant',True)])
    def test_a_toggle_of_a_tv_that_is_not_on_opens_the_window_too(self):
        self.came_on_at(5)
        async def scene():
            self.press('p1','power_toggle');await asyncio.sleep(3);self.fake.answer=0
            self.press('a1','app_netflix');await asyncio.sleep(10)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_toggle'),(7.0,'app_netflix')])
        self.go(scene)
    def test_a_restarted_gateway_holds_and_replays_nothing(self):
        async def scene():
            await self.power()
            self.press('a1','app_netflix');await asyncio.sleep(.5)
            self.assertEqual(self.tv.held[0].action,'a1')
            self.tv.close();await asyncio.sleep(0)                         # the gateway stops
        self.go(scene)
        again=Tv(config(keys=BASE+APP_KEYS),self.fake,extra=tuple(APP_KEYS),follow_front=False);self.addCleanup(again.close)
        self.assertIsNone(again.held);self.assertIsNone(again.woke);self.assertEqual(len(again.queue),0)
        self.assertEqual(self.fake.sent,['power_on'])

class RouseTests(Scene):
    """A tap that needs the TV on turns it on first, then goes, once. The TV's own word decides
    every power key: it is a toggle."""
    own=False
    def setUp(self):
        super().setUp();self.off()
    def comes_on(self,after,key=1):
        """The TV says on `after` seconds after the power key number `key` reaches it."""
        def own():
            keys=[at for at,k in self.fake.sent_at if k=='power_on']
            return len(keys)>=key and self.at()>=keys[key-1]+after
        self.fake.own=own
    def test_an_app_on_a_tv_in_standby_turns_it_on_and_goes_once_it_is_ready(self):
        self.comes_on(5)
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(9.0,'app_netflix')])     # on at the look at 6, 3 s to settle
            self.assertEqual(self.results,[(9.0,'a1','sent')])
            self.assertEqual(self.fake.asked,[0.0,2.0,4.0,6.0,9.0])                         # the tap's read, the looks, the last read
            self.assertEqual(self.rows[0],(6.0,True));self.assertEqual(self.fake.nudges,[])
        self.go(scene)
    def test_a_key_that_was_lost_is_sent_once_more_and_never_a_third_time(self):
        self.comes_on(4,key=2)
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(10.0,'power_on'),(17.0,'app_netflix')])
        self.go(scene)
        self.results.clear();self.fake.sent.clear();self.fake.own=False
        async def never():
            self.press('a2','app_netflix');await asyncio.sleep(120)
            self.assertEqual(self.fake.sent,['power_on','power_on']);self.assertEqual(self.outcomes(),[('a2','unavailable')])
        self.go(never)
    def test_a_tv_that_is_on_is_never_sent_the_toggle(self):
        self.fake.own=True                                                # Home Assistant still says off
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(30)
            self.press('p1','power_on');await asyncio.sleep(30)
            self.assertEqual(self.fake.sent,['app_netflix'])
        self.go(scene)
    def test_a_tv_that_does_not_answer_gets_a_wake_packet_and_the_key_only_after_it_says_standby(self):
        # Seen on a TV 27 s after it went off: off the network, the key lost.
        def own():
            if self.at()<3:raise OSError('unreachable')
            keys=[at for at,k in self.fake.sent_at if k=='power_on']
            return bool(keys) and self.at()>=keys[0]+3
        self.fake.own=own
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.nudges,[0.0])
            self.assertEqual(self.fake.sent_at,[(3.0,'power_on'),(10.0,'app_netflix')])
        self.go(scene)
    def test_on_itself_goes_the_same_way_where_home_assistant_sends_the_key(self):
        self.comes_on(4,key=2)                                            # the first key is lost
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_on'),(10.0,'power_on')])
            self.assertEqual(self.results,[(0.0,'p1','sent'),(14.0,'p1','confirmed')])
        self.go(scene)
    def test_the_key_waits_out_home_assistants_deaf_time_after_our_own_off(self):
        self.on();self.fake.own=True
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(5)
            self.off();self.comes_on(4);await self.tv.refresh()
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent_at,[(0.0,'power_off'),(20.0,'power_on'),(27.0,'app_netflix')])
        self.go(scene)
    def test_a_second_app_replaces_the_first_and_no_extra_key_goes(self):
        self.comes_on(5)
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(3)
            self.press('a2','app_youtube');await asyncio.sleep(1)
            self.press('p1','power_on');await asyncio.sleep(60)            # On as well: the same answer, no toggle
            self.assertEqual(self.fake.sent,['power_on','app_youtube'])
            self.assertEqual([o for o in self.outcomes() if o[0]!='p1'],[('a1','expired'),('a2','sent')])
            self.assertEqual([o for a,o in self.outcomes() if a=='p1'],['sent','confirmed'])
        self.go(scene)
    def test_a_power_off_meanwhile_ends_it_and_no_key_turns_the_tv_back_on(self):
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(3)
            self.press('p1','power_off');await asyncio.sleep(120)
            self.assertEqual(self.fake.sent,['power_on','power_off'])
            self.assertIn(('a1','expired'),self.outcomes());self.assertIsNone(self.tv.rousing)
        self.go(scene)
    def test_a_tablet_that_leaves_takes_its_tap_with_it(self):
        self.comes_on(5)
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(3)
            self.tv.drop(TABLET);await asyncio.sleep(60)
            self.assertEqual(self.fake.sent,['power_on']);self.assertEqual(self.results,[])
        self.go(scene)
    def test_a_room_without_on_turns_nothing_on(self):
        self.tv.keys.remove('power_on')
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.fake.sent,[]);self.assertEqual(self.outcomes(),[('a1','unavailable')])
        self.go(scene)

class Poll:
    """A gateway with no tablets, for the capability's own five-second poll."""
    writers={}

class NoTimerTests(Scene):
    """The TV is asked only for a tap. The capability's poll reads Home Assistant, never the TV."""
    def test_ten_idle_minutes_of_the_poll_never_ask_the_tv(self):
        self.on();self.fake.own=True
        async def scene():
            poll=asyncio.create_task(tv_capability.Tv(Poll(),self.tv).poll())
            try:
                await asyncio.sleep(600)
                self.assertEqual(self.fake.asked,[]);self.assertEqual(self.fake.fronts,0)
                self.assertGreaterEqual(len(self.fake.reads),120)          # Home Assistant, every five seconds
                self.press('a1','app_netflix');await asyncio.sleep(600)
                self.assertEqual(len(self.fake.asked),1)                   # the tap's one read, and nothing after it
                self.off();self.fake.own=False;await self.tv.refresh()
                self.press('a2','power_on');await asyncio.sleep(600)
                looks=sum(len(group) for group in Tv.wake_looks)
                self.assertEqual(len(self.fake.asked),2+looks)             # the tap's read, the looks after its keys, no more
                self.press('a4','app_youtube');await asyncio.sleep(600)    # turned on for, tried once more, and that is all
                self.assertEqual(len(self.fake.asked),2+looks+2+looks);self.assertIn(('a4','unavailable'),self.outcomes())
            finally:
                poll.cancel();await asyncio.gather(poll,return_exceptions=True)
        self.go(scene)
    def test_only_the_lane_asks_and_only_for_a_key_in_hand(self):
        """By the source: who may ask the TV whether it is on, and that each is for a tap in hand
        or one change of Home Assistant's report, never a timer. Tv.own_word is the read for a
        tap (through on_now, or the gate before our own power-off); Tv.follow_own is the looks
        after a power key the gateway sent itself (own_looks: three at most); Tv.ask is the looks
        of one tap that turns the TV on (reach_looks, wake_looks: sixteen at most, over 32 s);
        Tv.second_opinion is the one read when Home Assistant's report goes from on to off. The lane (Tv.run) is
        the one caller of on_now and own_word's gate, and the capability names none of them."""
        gateway=Path(tv_module.__file__).parent
        tree=ast.parse((gateway/'tv.py').read_text())
        callers={}
        for cls in [n for n in tree.body if isinstance(n,ast.ClassDef)]:
            for fn in [n for n in cls.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef))]:
                for node in ast.walk(fn):
                    # x.power, x.on_now, and getattr(x,'power',...) / getattr(x,'on_now',...)
                    name=node.attr if isinstance(node,ast.Attribute) else None
                    if isinstance(node,ast.Call) and getattr(node.func,'id',None)=='getattr' and isinstance(node.args[1],ast.Constant):name=node.args[1].value
                    if name in ('power','on_now','own_word'):callers.setdefault(name,set()).add('%s.%s'%(cls.name,fn.name))
        self.assertEqual(callers['on_now'],{'Tv.run'})                     # a held request goes back through the lane
        self.assertEqual(callers['power'],{'HomeAssistantTv.power','Tv.own_word','Tv.follow_own','Tv.second_opinion','Tv.ask','Tv.can_rouse','Tv.__init__'})    # the last two only look whether there is one
        self.assertEqual(callers['own_word'],{'Tv.run','Tv.on_now'})
        self.assertLessEqual(max(len(v) for v in Tv.own_looks.values()),3)
        self.assertEqual((len(Tv.reach_looks),[len(v) for v in Tv.wake_looks]),(4,[5,7]))
        capability=(gateway/'capabilities'/'tv.py').read_text()
        self.assertNotIn('on_now',capability);self.assertNotIn('.power',capability)

class Description(http.server.BaseHTTPRequestHandler):
    """The TV's own description (GET /api/v2/), as the probe read it: a `device` with `PowerState`."""
    def log_message(self,*args):pass
    def do_GET(self):
        self.server.calls.append(self.path)
        if self.server.wait:time.sleep(self.server.wait)
        raw=self.server.body if isinstance(self.server.body,bytes) else json.dumps(self.server.body).encode()
        self.send_response(self.server.code);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)

class LocalPowerTests(unittest.TestCase):
    def setUp(self):
        self.api=http.server.HTTPServer(('127.0.0.1',0),Description)
        self.api.calls=[];self.api.code=200;self.api.wait=0;self.api.body={'device':{'PowerState':'on','name':'x'},'version':'2.0.25'}
        threading.Thread(target=self.api.serve_forever,daemon=True).start()
        self.addCleanup(self.api.server_close);self.addCleanup(self.api.shutdown)
        self.local=LocalTv('127.0.0.1',self.api.server_port)
    def test_power_is_one_read_of_the_tvs_own_description(self):
        self.assertIs(self.local.power(),True)
        self.assertEqual(self.api.calls,['/api/v2/'])
        self.api.body={'device':{'PowerState':'standby'}};self.assertIs(self.local.power(),False)
        self.assertEqual(len(self.api.calls),2)
    def test_anything_but_on_or_standby_is_not_an_answer(self):
        for body in ({'device':{'PowerState':'off'}},{'device':{'PowerState':True}},{'device':{}},{'device':'on'},{},['on'],{'PowerState':'on'}):
            self.api.body=body;self.assertIsNone(self.local.power(),body)
    def test_a_tv_that_fails_or_is_too_slow_raises(self):
        self.api.body=b'<html>';self.assertRaises(ValueError,self.local.power)
        self.api.body=b'{"device":{"PowerState":"on","pad":"'+b'x'*70000+b'"}}';self.assertRaises(ValueError,self.local.power)
        self.api.body={'device':{'PowerState':'on'}};self.api.code=500
        with self.assertRaises(urllib.error.HTTPError) as refused:self.local.power()
        refused.exception.close()
        self.api.code=200;self.api.wait=.4
        with self.assertRaises(Exception):self.local.power(timeout=.1)
        self.assertEqual(LocalTv.power.__defaults__,(1.5,))               # a tap is waiting: the TV gets a second and a half
    def test_the_adapter_asks_the_tv_only_where_the_room_has_its_address(self):
        ha=('http://127.0.0.1:9','t','media_player.a','remote.a',True)
        self.assertIsNone(HomeAssistantTv(*ha).power());self.assertEqual(self.api.calls,[])
        self.assertIs(HomeAssistantTv(*ha,tuple(APP_KEYS),self.local).power(),True);self.assertEqual(self.api.calls,['/api/v2/'])
        self.api.code=503
        with self.assertRaises(urllib.error.HTTPError) as refused:HomeAssistantTv(*ha,tuple(APP_KEYS),self.local).power()
        refused.exception.close()

class WakingTv(FakeTv):
    """In real time, for the wire: Home Assistant goes on saying off; the TV itself says standby
    until `on_after` seconds after the power key, then on."""
    def __init__(self):
        super().__init__();self.state['power']=False;self.applies=False;self.woken=None;self.on_after=.25;self.asked=0
    def power(self):
        self.asked+=1;return self.woken is not None and time.monotonic()-self.woken>=self.on_after
    def send(self,key):
        super().send(key)
        if key=='power_on':self.woken=time.monotonic()

class WireTests(unittest.IsolatedAsyncioTestCase):
    """Power, then an app at once, over the real TLS transport: the frames are the ones a tablet
    already knows (no new type, field or outcome word), so the runtime in service keeps working."""
    connection=test_transport.TransportTests.connection
    probe=test_transport.TransportTests.probe
    ACTIONS=['light-state-v1','tv-key-v1','tv-app-v1']
    WORDS={'refused','expired','unavailable','sent','unknown','confirmed','unconfirmed'}     # tv_first_outcomes + tv_later_outcomes
    async def asyncSetUp(self):
        await test_transport.TransportTests.asyncSetUp(self)
        self.fake=WakingTv()
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,interval=.02,expiry=.5,confirm=(.05,.05,.05),extra=tuple(APP_KEYS),follow_front=False)
        self.tv.hold_delay=.5;self.tv.wake_window=5
        self.tv.wake_looks=((.1,)*20,(.1,)*20);self.tv.ready_settle=.1     # seconds on a real TV
        self.gateway.tv=self.tv;self.tv.deliver=self.gateway.tv_result;self.tv.changed=self.gateway.broadcast_tv;self.tv.apps_changed=self.gateway.broadcast_tv_apps
        with contextlib.redirect_stdout(io.StringIO()):await self.tv.refresh()
        self.lane=asyncio.create_task(self.tv.run())
    async def asyncTearDown(self):
        held=[self.tv.held[1]] if self.tv.held else []
        for task in [self.lane]+held:task.cancel()
        await asyncio.gather(self.lane,*held,*list(self.tv.followers),return_exceptions=True)
        self.tv.close();await test_transport.TransportTests.asyncTearDown(self)
    async def session(self):
        r,w=await self.connection()
        await self.gateway.write(w,{'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':self.ACTIONS})
        self.assertEqual([(await self.gateway.read(r))['type'] for _ in range(2)],['tv','tv_apps'])
        return r,w
    def press(self,name):return {'v':1,'type':'tv_key','action_id':str(uuid.uuid4()),'tv':'test_tv','key':name}
    async def test_power_then_an_app_at_once_is_answered_in_frames_a_tablet_already_knows(self):
        r,w=await self.session()
        power,app=self.press('power_on'),self.press('app_netflix')
        await self.gateway.write(w,power);await self.gateway.write(w,app)
        frames=[]
        while not any(f.get('action_id')==app['action_id'] for f in frames):frames.append(await asyncio.wait_for(self.gateway.read(r),5))
        for f in frames:
            if f['type']=='tv_result':
                self.assertEqual(set(f),{'v','type','action_id','outcome'});self.assertIn(f['outcome'],self.WORDS)
            elif f['type']=='tv':
                self.assertEqual(set(f),{'v','type','tvs'});self.assertEqual(set(f['tvs'][0]),{'id','available','power','muted','keys'})
            else:self.assertEqual(set(f),{'v','type','tv','front','recent','pins'})
        self.assertEqual(frames[0],{'v':1,'type':'tv_result','action_id':power['action_id'],'outcome':'sent'})
        self.assertEqual(frames[-1],{'v':1,'type':'tv_result','action_id':app['action_id'],'outcome':'sent'})    # held, then sent: one first result
        self.assertEqual(sum(f.get('action_id')==app['action_id'] for f in frames),1)
        self.assertTrue(any(f['type']=='tv' and f['tvs'][0]['power'] is True for f in frames))        # the row said on before the result
        self.assertEqual(self.fake.sent,['power_on','app_netflix']);self.assertIs(self.fake.state['power'],False)
        await hang_up(w)
    async def test_a_tablet_that_hangs_up_takes_its_held_request_with_it(self):
        self.fake.on_after=.1
        r,w=await self.session()
        await self.gateway.write(w,self.press('power_on'));await self.gateway.write(w,self.press('app_netflix'))
        for _ in range(100):
            if self.tv.held:break
            await asyncio.sleep(.01)
        self.assertEqual(self.tv.held[0].key,'app_netflix')
        await hang_up(w)
        for _ in range(100):
            if not self.tv.held:break
            await asyncio.sleep(.01)
        self.assertIsNone(self.tv.held)
        r,w=await self.session();await asyncio.sleep(1)                     # the same tablet again: nothing of the old session
        await self.gateway.write(w,{'v':1,'type':'ping'})
        frames=[await asyncio.wait_for(self.gateway.read(r),2)]
        while frames[-1]['type']!='pong':frames.append(await asyncio.wait_for(self.gateway.read(r),2))
        self.assertFalse(any(f['type']=='tv_result' for f in frames))
        self.assertEqual(self.fake.sent,['power_on']);await hang_up(w)
    async def test_qt_client_power_then_an_app_at_once(self):
        # The runtime's own transport (unchanged by this work): both keys pressed at once.
        events=await self.probe(3500,'tv:power_on,app_netflix')
        self.assertEqual([(e['key'],e['accepted']) for e in events if e.get('event')=='tv_press'],[('power_on',True),('app_netflix',True)])
        results=[(e['key'],e['outcome']) for e in events if e.get('event')=='tv_result']
        self.assertIn(('power_on','sent'),results);self.assertIn(('app_netflix','sent'),results)
        self.assertEqual(sum(key=='app_netflix' for key,_ in results),1)
        self.assertFalse(any(e.get('event')=='retry_scheduled' for e in events))                         # the session was never ended
        views=[e['row'] for e in events if e.get('event')=='tv_view' and 'row' in e]
        self.assertIs(views[0]['power'],False);self.assertIs(views[-1]['power'],True)
        self.assertEqual(self.fake.sent,['power_on','app_netflix'])

if __name__=='__main__':unittest.main()
