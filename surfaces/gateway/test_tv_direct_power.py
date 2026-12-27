"""The power key the gateway sends itself (gateway/tv_power.py, --tv-direct-power): which way it goes, the TV's own word before
a toggle and after it, Home Assistant's lag laid under the TV's word, and that every read of
the TV is for a tap or for one change of Home Assistant's report.

In virtual time, with the fakes of test_tv_power_wait: `fake.state` is what Home Assistant
reports, `fake.own` what the TV itself says. A model of the gateway, not a measurement of a TV."""
import asyncio,json,os,tempfile,unittest
import tv_power,tv_text
from tv import NotSent,Tv
from test_tv import config
from test_tv_power_wait import APP_KEYS,BASE,OwnTv,Scene,Clock
import io

class Direct(Scene):
    """The scene of test_tv_power_wait with the gateway's own power key: `pressed` is every
    time it was pressed (virtual seconds); `press_fails` is what pressing raises."""
    def setUp(self):
        self.clock=Clock();self.fake=OwnTv(self.clock,self.own);self.results=[];self.rows=[];self.out=io.StringIO()
        self.pressed=[];self.press_fails=None
        async def power_key():
            self.pressed.append(self.at())
            if self.press_fails is not None:raise self.press_fails
        self.tv=Tv(config(keys=BASE+APP_KEYS),self.fake,extra=tuple(APP_KEYS),follow_front=False,power_key=power_key);self.addCleanup(self.tv.close)
    def ha(self,power):self.fake.state['power']=power
    def looks(self):return [(r['key'],r['power']) for r in self.traces('power_look')]

class PowerOn(Direct):
    def test_on_goes_over_the_gateways_own_connection_once_and_the_tv_confirms_it(self):
        self.ha(False);answers=iter([False,False,True])               # the tap's read, then the looks at 3 and 7 s
        self.fake.own=lambda:next(answers)
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(30)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,[])        # one key, and none through Home Assistant
            self.assertEqual(self.outcomes(),[('p1','sent'),('p1','confirmed')])
            self.assertEqual(self.fake.asked,[0.0,3.0,7.0])                                  # no look after the one that agreed
            self.assertEqual(self.rows,[(7.0,True)])                                         # the row says on from the TV's word
            self.assertIs(self.fake.state['power'],False)                                    # Home Assistant has not caught up
            # Home Assistant's off, read while the TV's on still stands, is its lag: the row stays on.
            self.assertFalse(await self.tv.refresh());self.assertIs(self.tv.row()['power'],True)
        self.go(scene)
        self.assertEqual(self.looks(),[('power_on',False),('power_on',True)])
    def test_a_tv_that_never_says_on_is_unconfirmed_after_three_looks_and_the_key_is_not_sent_again(self):
        self.ha(False);self.fake.own=False
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(60)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.asked,[0.0,3.0,7.0,12.0])
            self.assertEqual([(round(t,1),o) for t,_,o in self.results],[(0.0,'sent'),(12.0,'unconfirmed')])
            self.assertEqual(self.rows,[])                                                   # the row never said on
        self.go(scene)
    def test_a_tv_that_says_on_is_never_sent_the_toggle(self):
        self.ha(False);self.fake.own=True
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(5)
            self.assertEqual(self.pressed,[]);self.assertEqual(self.outcomes(),[('p1','unavailable')])
            self.assertEqual(self.rows,[(0.0,True)])                                         # and the tablets learn it is on
        self.go(scene)
    def test_where_nothing_reached_the_tv_home_assistant_is_asked_as_before(self):
        self.ha(False);self.fake.own=False;self.press_fails=NotSent()
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(1)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,['power_on'])
            self.assertEqual(self.outcomes(),[('p1','sent')])
        self.go(scene)
        self.assertEqual(len(self.traces('power_fallback')),1)
        self.assertEqual(self.looks(),[])                                                    # Home Assistant's key: its own confirmation, as before
    def test_a_key_that_may_have_reached_the_tv_is_unknown_and_not_sent_another_way(self):
        self.ha(False);self.fake.own=False;self.press_fails=tv_text.Closed('write')
        async def scene():
            self.press('p1','power_on');await asyncio.sleep(20)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,[]);self.assertEqual(self.outcomes(),[('p1','unknown')])
        self.go(scene)
    def test_on_straight_after_our_own_off_waits_for_the_tv_to_go_down_and_looks_once_more(self):
        self.ha(True);answers=iter([True,True,True,True,False,True])   # off's gate, off's two looks, on's read, on's second read, on's look
        self.fake.own=lambda:next(answers)
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(4.5)
            self.ha(False);await self.tv.refresh()                         # Home Assistant notices the off
            self.press('p2','power_on');await asyncio.sleep(10)
            self.assertEqual(self.pressed,[0.0,6.5])                       # the second key went 2 s after the tap, once the TV said standby
            self.assertEqual(self.outcomes(),[('p1','sent'),('p1','unconfirmed'),('p2','sent'),('p2','confirmed')])
        self.go(scene)

class AppOnATvThatIsOff(Direct):
    def test_it_is_turned_on_over_the_gateways_own_connection_and_the_app_goes(self):
        self.ha(False);self.fake.own=lambda:bool(self.pressed) and self.at()>=self.pressed[0]+5
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,['app_netflix'])
            self.assertEqual(self.results,[(9.0,'a1','sent')])
        self.go(scene)
    def test_a_tv_that_answers_with_neither_word_is_turned_on_where_home_assistant_says_off(self):
        # Seen on a TV: off, its answer carried no on or standby.
        self.ha(False);self.fake.own=lambda:True if self.pressed and self.at()>=self.pressed[0]+23 else None
        async def scene():
            self.press('a1','app_disney' if 'app_disney' in APP_KEYS else 'app_netflix');await asyncio.sleep(90)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(len(self.fake.sent),1)
            self.assertEqual([o for _,_,o in self.results],['sent'])
        self.go(scene)
    def test_a_tv_just_turned_on_is_never_turned_off_by_the_next_app(self):
        # Seen on a TV: on, its answer still carried neither word and Home Assistant still said off.
        self.ha(False);self.fake.own=None
        async def scene():
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.press('a2','app_youtube');await asyncio.sleep(60)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,['app_netflix','app_youtube'])
            self.assertEqual([(a,o) for _,a,o in self.results],[('a1','sent'),('a2','sent')])
        self.go(scene)
    def test_straight_after_an_off_there_is_no_deaf_time_to_wait_out(self):
        self.ha(True);self.fake.own=True
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(7)
            self.fake.own=lambda:len(self.pressed)>1 and self.at()>=self.pressed[1]+3
            self.press('a1','app_netflix');await asyncio.sleep(60)
            self.assertEqual(self.pressed,[0.0,7.0]);self.assertEqual(self.fake.sent,['app_netflix'])
        self.go(scene)

class PowerOff(Direct):
    def test_off_is_the_toggle_too_and_goes_only_to_a_tv_that_says_it_is_on(self):
        self.ha(True);answers=iter([True,False])                       # the gate, then the look at 1.5 s
        self.fake.own=lambda:next(answers)
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(10)
            self.assertEqual(self.pressed,[0.0]);self.assertEqual(self.fake.sent,[])
            self.assertEqual([(round(t,1),o) for t,_,o in self.results],[(0.0,'sent'),(1.5,'confirmed')])
            self.assertEqual(self.rows,[(1.5,False)])                      # off from the TV's word, while Home Assistant still says on
            self.assertFalse(await self.tv.refresh());self.assertIs(self.tv.row()['power'],False)
            self.ha(False);await self.tv.refresh();self.assertIsNone(self.tv.own_off)       # Home Assistant agrees: nothing left to lay over it
            # Home Assistant's keys were never blocked: it was not asked to turn the TV off.
        self.go(scene)
    def test_a_tv_already_in_standby_is_sent_nothing_and_the_row_says_off(self):
        self.ha(True);self.fake.own=False
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(5)
            self.assertEqual(self.pressed,[]);self.assertEqual(self.fake.sent,[]);self.assertEqual(self.outcomes(),[('p1','unavailable')])
            self.assertEqual(self.rows,[(0.0,False)])
        self.go(scene)
    def test_a_tv_that_does_not_answer_gets_home_assistants_turn_off_which_is_no_toggle(self):
        self.ha(True);self.fake.own=TimeoutError()
        async def scene():
            self.press('p1','power_off');await asyncio.sleep(1)
            self.assertEqual(self.pressed,[]);self.assertEqual(self.fake.sent,['power_off']);self.assertEqual(self.outcomes(),[('p1','sent')])
        self.go(scene)

class HomeAssistantLag(Direct):
    def test_home_assistants_off_out_of_nowhere_is_checked_with_the_tv_once(self):
        self.ha(True);self.fake.own=True
        async def scene():
            await self.tv.refresh()
            self.ha(False)
            self.assertFalse(await self.tv.refresh());self.assertIs(self.tv.row()['power'],True)    # the TV says on: the row stays
            self.assertEqual(self.fake.asked,[0.0])
            await asyncio.sleep(5);self.assertFalse(await self.tv.refresh())
            await asyncio.sleep(5);self.ha(True);await self.tv.refresh()
            self.assertEqual(self.fake.asked,[0.0])                                                 # still that one read
            self.assertEqual(self.rows,[])
        self.go(scene)
        self.assertEqual([(r['source'],r['power']) for r in self.traces('second_opinion')],[('tv',True)])
    def test_and_when_the_tv_says_standby_too_the_row_goes_off(self):
        self.ha(True);self.fake.own=False
        async def scene():
            await self.tv.refresh();self.ha(False)
            self.assertTrue(await self.tv.refresh());self.assertIs(self.tv.row()['power'],False)
            self.assertEqual(self.fake.asked,[0.0])
        self.go(scene)
    def test_and_when_the_tv_does_not_answer_the_row_says_unknown_not_off(self):
        # Seen once: the TV silent for a minute and a half; the tablet said off. Unknown
        # now (power null), and Home Assistant's own on ends it.
        self.ha(True);self.fake.own=TimeoutError()
        async def scene():
            await self.tv.refresh();self.ha(False)
            self.assertTrue(await self.tv.refresh());self.assertIsNone(self.tv.row()['power'])
            await asyncio.sleep(60);await self.tv.refresh();self.assertIsNone(self.tv.row()['power'])
            self.ha(True);await self.tv.refresh();self.assertIs(self.tv.row()['power'],True)
        self.go(scene)
    def test_a_home_assistant_that_stays_wrong_is_believed_after_the_lag_without_asking_again(self):
        self.ha(True);self.fake.own=True
        async def scene():
            await self.tv.refresh();self.ha(False);await self.tv.refresh()
            for _ in range(8):
                await asyncio.sleep(5);await self.tv.refresh()
            self.assertIs(self.tv.row()['power'],False);self.assertEqual(self.fake.asked,[0.0])     # one read, ever, for that one change
        self.go(scene)
    def test_no_second_opinion_where_home_assistant_sends_the_power_key(self):
        self.tv.power_key=None;self.ha(True);self.fake.own=True
        async def scene():
            await self.tv.refresh();self.ha(False)
            self.assertTrue(await self.tv.refresh());self.assertEqual(self.fake.asked,[])
        self.go(scene)

class Sent:
    """A connection that records what was sent on it."""
    def __init__(self):self.sent=[];self.closed=0
    async def send(self,text):self.sent.append(json.loads(text))
    async def close(self):self.closed+=1

class TheKey(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.dir=tempfile.TemporaryDirectory();self.addCleanup(self.dir.cleanup);os.chmod(self.dir.name,0o700)
        self.pairing=os.path.join(self.dir.name,'pairing.json')
        tv_text.write_pairing(self.pairing,'abc123','a'*64)
    def key(self,connect):return tv_power.PowerKey('192.0.2.20',self.pairing,connect=connect,settle=0)
    async def test_one_click_of_the_power_key_on_the_paired_connection_then_closed(self):
        ws=Sent();asked=[]
        async def connect(host,port,pairing,allow):
            asked.append((host,port,pairing['token'],allow));return ws,None
        await self.key(connect).press()
        self.assertEqual(asked,[('192.0.2.20',8002,'abc123',False)])                         # never a new pairing prompt
        self.assertEqual(ws.sent,[{'method':'ms.remote.control','params':{'Cmd':'Click','DataOfCmd':'KEY_POWER','Option':'false','TypeOfRemote':'SendRemoteKey'}}])
        self.assertEqual(ws.closed,1)
    async def test_a_tv_that_refuses_or_does_not_answer_the_connection_was_sent_nothing(self):
        for error in (tv_text.Refused('unauthorized'),tv_text.Unavailable('connect')):
            async def connect(host,port,pairing,allow):raise error
            with self.assertRaises(NotSent):await self.key(connect).press()
    async def test_no_pairing_is_nothing_sent(self):
        key=self.key(None);os.unlink(self.pairing)
        with self.assertRaises(NotSent):await key.press()
    async def test_a_write_that_broke_is_not_called_unsent_and_the_connection_is_closed(self):
        ws=Sent()
        async def broken(text):raise tv_text.Closed('write')
        ws.send=broken
        async def connect(host,port,pairing,allow):return ws,None
        with self.assertRaises(tv_text.Closed):await self.key(connect).press()
        self.assertEqual(ws.closed,1)
    async def test_a_renewed_token_is_kept(self):
        ws=Sent()
        async def connect(host,port,pairing,allow):return ws,{'token':'new456','certificate_sha256':'a'*64}
        await self.key(connect).press()
        self.assertEqual(tv_text.read_pairing(self.pairing)['token'],'new456')
    def test_the_keyboard_file_is_what_it_is_built_from(self):
        self.assertEqual(tv_power.from_file({'host':'192.0.2.20','pairing_file':self.pairing}).host,'192.0.2.20')
        for bad in ({'host':'192.0.2.20'},{'host':'tv.local','pairing_file':self.pairing},{'host':'192.0.2.20','pairing_file':'relative'},[]):
            with self.assertRaises(ValueError):tv_power.from_file(bad)

if __name__=='__main__':unittest.main()
