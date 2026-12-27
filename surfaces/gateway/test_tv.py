"""The TV adapter and its lane, without a network: a fake Home Assistant and a fake TV."""
import asyncio,http.server,json,threading,time,unittest
from tv import EXPECT,KEYS,HomeAssistantTv,Tv

CONFIG={'base_url':'http://127.0.0.1:8123','token':'t','allow_local_http':True,'allowed_devices':['test-tablet'],
        'tv':{'id':'test_tv','media_player':'media_player.test','remote':'remote.test',
              'keys':['power_on','power_off','volume_up','volume_down','mute_on','mute_off','mute_toggle','up','down','left','right','ok','back','home']}}
def config(**tv):return {**CONFIG,'tv':{**CONFIG['tv'],**tv}}

class FakeTv:
    """Stands in for HomeAssistantTv. Records every key it is asked to send."""
    def __init__(self):
        self.state={'available':True,'power':True,'muted':None};self.sent=[];self.fail=None;self.delay=0;self.gate=None;self.applies=True
        self.shown=None;self.fronts=0          # the app key in front, for the app tests
    def read(self):
        if isinstance(self.state,Exception):raise self.state
        return dict(self.state)
    def front(self):
        self.fronts+=1
        if isinstance(self.shown,Exception):raise self.shown
        return self.shown
    def send(self,key):
        if self.gate:self.gate.wait(5)
        if self.delay:threading.Event().wait(self.delay)
        self.sent.append(key)
        if self.fail:raise self.fail
        if self.applies and key in EXPECT:self.state[EXPECT[key][0]]=EXPECT[key][1]

class ConfigTests(unittest.TestCase):
    def test_a_valid_config_lists_only_its_own_keys(self):
        tv=Tv(config(),FakeTv());self.addCleanup(tv.close)
        self.assertEqual((tv.id,tv.devices),('test_tv',frozenset(['test-tablet'])))
        self.assertEqual(tv.row(),{'id':'test_tv','available':False,'power':None,'muted':None,'keys':[]})
    def test_anything_else_is_refused(self):
        bad=[{**CONFIG,'extra':1},{k:v for k,v in CONFIG.items() if k!='token'},{**CONFIG,'allow_local_http':'yes'},
             {**CONFIG,'allowed_devices':[]},{**CONFIG,'allowed_devices':['Bad Name']},{**CONFIG,'allowed_devices':'test-tablet'},
             config(id='Bedroom TV'),config(keys=[]),config(keys=['up','up']),config(keys=['KEY_UP']),config(keys=['up','shell']),
             config(keys='up'),config(keys=[['up']]),{**CONFIG,'tv':{**CONFIG['tv'],'command':'KEY_UP'}},{**CONFIG,'tv':None},None]
        for c in bad:
            with self.assertRaises(ValueError,msg=c):Tv(c,FakeTv()).close()
    def test_the_real_adapter_validates_address_token_and_entities(self):
        ok=('http://127.0.0.1:8123','t','media_player.a','remote.a',True)
        HomeAssistantTv(*ok)
        HomeAssistantTv('https://ha.example','t','media_player.a','remote.a')
        for args in (('http://127.0.0.1:8123','t','media_player.a','remote.a',False),
                     ('http://user@127.0.0.1:8123',)+ok[1:],('http://127.0.0.1:8123/api',)+ok[1:],('ftp://127.0.0.1',)+ok[1:],
                     (ok[0],'',)+ok[2:],(ok[0],'a\nb',)+ok[2:],(ok[0],'t','light.a','remote.a',True),(ok[0],'t','media_player.a','switch.a',True),
                     (ok[0],'t','media_player.a/../x','remote.a',True),(ok[0],'t',None,'remote.a',True)):
            with self.assertRaises(ValueError,msg=args):HomeAssistantTv(*args)
    def test_every_key_is_one_fixed_service_on_one_of_the_two_entities(self):
        for key,(domain,service,extra) in KEYS.items():
            self.assertRegex(key,'^[a-z][a-z0-9_]{0,23}$')
            self.assertIn(domain,('media_player','remote'))
            self.assertRegex(service,'^[a-z_]+$')
            if domain=='remote':
                self.assertEqual((service,list(extra)),('send_command',['command']))
                self.assertEqual(len(extra['command']),1);self.assertRegex(extra['command'][0],'^KEY_[A-Z0-9]+$')
            self.assertNotIn('entity_id',extra)

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def reply(self,code,body):
        raw=json.dumps(body).encode();self.send_response(code);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        self.server.calls.append(('GET',self.path,None,self.headers.get('Authorization')))
        code,body=self.server.state;self.reply(code,body)
    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.calls.append(('POST',self.path,body,self.headers.get('Authorization')))
        self.reply(self.server.post_code,[])

class HomeAssistantTests(unittest.TestCase):
    def setUp(self):
        self.ha=http.server.HTTPServer(('127.0.0.1',0),Handler);self.ha.calls=[];self.ha.post_code=200
        self.ha.state=(200,{'entity_id':'media_player.test','state':'on','attributes':{'source_list':['TV','HDMI']}})
        threading.Thread(target=self.ha.serve_forever,daemon=True).start()
        self.addCleanup(self.ha.server_close);self.addCleanup(self.ha.shutdown)
        self.tv=HomeAssistantTv('http://127.0.0.1:%d'%self.ha.server_port,'secret','media_player.test','remote.test',True)
    def test_reported_state(self):
        self.assertEqual(self.tv.read(),{'available':True,'power':True,'muted':None})
        self.assertEqual(self.ha.calls[-1],('GET','/api/states/media_player.test',None,'Bearer secret'))
        self.ha.state=(200,{'entity_id':'media_player.test','state':'off','attributes':{'is_volume_muted':True}})
        self.assertEqual(self.tv.read(),{'available':True,'power':False,'muted':True})
        self.ha.state=(200,{'entity_id':'media_player.test','state':'on','attributes':{'is_volume_muted':'no'}})
        self.assertIsNone(self.tv.read()['muted'])
        # Anything but a plain on or off is unknown, never off.
        for state in ('unavailable','unknown','idle','playing',None,1):
            self.ha.state=(200,{'entity_id':'media_player.test','state':state})
            self.assertEqual(self.tv.read(),{'available':False,'power':None,'muted':None},state)
    def test_a_wrong_or_failed_answer_is_an_error_not_a_state(self):
        for state in ((200,{'entity_id':'media_player.other','state':'on'}),(200,['on']),(404,{}),(500,{})):
            self.ha.state=state
            with self.assertRaises(Exception,msg=state):self.tv.read()
    def test_each_key_sends_exactly_its_one_request(self):
        expected={'power_on':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_POWER']}),
                  'power_off':('/api/services/media_player/turn_off',{'entity_id':'media_player.test'}),
                  'power_toggle':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_POWER']}),
                  'volume_up':('/api/services/media_player/volume_up',{'entity_id':'media_player.test'}),
                  'volume_down':('/api/services/media_player/volume_down',{'entity_id':'media_player.test'}),
                  'mute_on':('/api/services/media_player/volume_mute',{'entity_id':'media_player.test','is_volume_muted':True}),
                  'mute_off':('/api/services/media_player/volume_mute',{'entity_id':'media_player.test','is_volume_muted':False}),
                  'mute_toggle':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_MUTE']}),
                  'up':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_UP']}),
                  'down':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_DOWN']}),
                  'left':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_LEFT']}),
                  'right':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_RIGHT']}),
                  'ok':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_ENTER']}),
                  'back':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_RETURN']}),
                  'home':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_HOME']}),
                  'play':('/api/services/media_player/media_play',{'entity_id':'media_player.test'}),
                  'pause':('/api/services/media_player/media_pause',{'entity_id':'media_player.test'}),
                  'channel_up':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_CHUP']}),
                  'channel_down':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_CHDOWN']}),
                  'source':('/api/services/remote/send_command',{'entity_id':'remote.test','command':['KEY_SOURCE']})}
        self.assertEqual(set(expected),set(KEYS))            # a new key needs a line here
        for key,(path,body) in expected.items():
            self.ha.calls.clear();self.tv.send(key)
            self.assertEqual(self.ha.calls,[('POST',path,body,'Bearer secret')],key)
    def test_a_refused_request_raises_and_is_sent_once(self):
        self.ha.post_code=500
        with self.assertRaises(Exception):self.tv.send('up')
        self.assertEqual(len(self.ha.calls),1)
        with self.assertRaises(KeyError):self.tv.send('KEY_UP')
        self.assertEqual(len(self.ha.calls),1)

class LaneTests(unittest.IsolatedAsyncioTestCase):
    """The lane one key at a time (overlap 1): each key waits for the answer to the one before."""
    overlap=1
    async def asyncSetUp(self):
        self.fake=FakeTv();self.results=[];self.rows=[]
        self.tv=Tv(config(),self.fake,interval=.05,expiry=.4,confirm=(.02,.02,.02),overlap=self.overlap)
        async def deliver(device,writer,action,outcome):self.results.append((action,outcome))
        async def changed():self.rows.append(self.tv.row())
        self.tv.deliver=deliver;self.tv.changed=changed
        await self.tv.refresh()
        self.lane=asyncio.create_task(self.tv.run());await asyncio.sleep(0)
    async def asyncTearDown(self):
        self.lane.cancel();await asyncio.gather(self.lane,*list(self.tv.followers),*list(self.tv.flights),return_exceptions=True);self.tv.close()
    def press(self,action,key,device='test-tablet'):return self.tv.submit(device,object(),action,key)
    async def settle(self,count,timeout=3):
        for _ in range(int(timeout/.01)):
            if len(self.results)>=count:return
            await asyncio.sleep(.01)
        self.fail('only %r'%self.results)
    async def test_keys_are_sent_once_each_in_order(self):
        for n,key in enumerate(['up','up','ok','back']):self.assertTrue(self.press('a%d'%n,key))
        await self.settle(4)
        self.assertEqual(self.fake.sent,['up','up','ok','back'])
        self.assertEqual(self.results,[('a0','sent'),('a1','sent'),('a2','sent'),('a3','sent')])
        await asyncio.sleep(.2);self.assertEqual(len(self.fake.sent),4)      # nothing repeats
    async def test_requests_are_spaced_by_the_minimum_interval(self):
        stamps=[];original=self.fake.send
        def send(key):stamps.append(time.monotonic());original(key)
        self.fake.send=send
        for n in range(4):self.press('a%d'%n,'volume_up')
        await self.settle(4)
        gaps=[b-a for a,b in zip(stamps,stamps[1:])]
        self.assertTrue(all(g>=.045 for g in gaps),gaps)
    async def test_overflow_is_refused_and_never_sent(self):
        self.fake.gate=threading.Event()                      # the first key stays in flight
        self.assertTrue(self.press('a0','up'));await asyncio.sleep(.05)
        accepted=[self.press('b%d'%n,'down') for n in range(6)]
        self.assertEqual(accepted,[True]*4+[False]*2)          # four may wait behind the one in flight
        self.fake.gate.set();self.fake.gate=None
        await self.settle(5)
        self.assertEqual(self.fake.sent.count('down')+sum(o=='expired' for _,o in self.results),4)
        self.assertEqual(len(self.fake.sent)+sum(o=='expired' for _,o in self.results),5)
    async def test_a_key_that_waited_too_long_is_dropped_not_sent_late(self):
        self.fake.gate=threading.Event()
        self.press('a0','up');await asyncio.sleep(.02);self.press('a1','down')
        await asyncio.sleep(.5);self.fake.gate.set();self.fake.gate=None
        await self.settle(2)
        self.assertEqual(self.results,[('a0','sent'),('a1','expired')]);self.assertEqual(self.fake.sent,['up'])
    async def test_an_uncertain_result_drops_what_was_queued_behind_it(self):
        self.fake.fail=TimeoutError();self.fake.gate=threading.Event()
        self.press('a0','up');await asyncio.sleep(.02);self.press('a1','down');self.press('a2','ok')
        self.fake.gate.set();self.fake.gate=None
        await self.settle(3)
        self.assertEqual(self.results,[('a0','unknown'),('a1','expired'),('a2','expired')])
        self.assertEqual(self.fake.sent,['up'])               # the failed key was not retried either
        self.fake.fail=None;self.press('a3','ok');await self.settle(4)
        self.assertEqual(self.results[-1],('a3','sent'))       # the lane itself keeps working
    async def test_a_disconnected_tablets_queue_is_forgotten(self):
        self.fake.gate=threading.Event()
        self.press('a0','up');await asyncio.sleep(.02);self.press('a1','down');self.press('a2','ok')
        self.tv.drop('test-tablet');self.fake.gate.set();self.fake.gate=None
        await self.settle(1);await asyncio.sleep(.2)
        self.assertEqual(self.fake.sent,['up']);self.assertEqual(self.results,[('a0','sent')])
    async def test_keys_not_offered_right_now_are_refused(self):
        self.assertFalse(self.press('a0','up','other-tablet'))            # not an allowed device
        self.assertFalse(self.press('a1','play'))                         # allowlisted, not configured for this TV
        self.assertFalse(self.press('a2','mute_on'))                      # explicit mute without a reported mute state
        self.assertTrue(self.press('a3','mute_toggle'));await self.settle(1)
        self.fake.state={'available':False,'power':None,'muted':None};await self.tv.refresh()
        self.assertEqual(self.tv.row()['keys'],[]);self.assertFalse(self.press('a4','up'))
        await asyncio.sleep(.1)
        self.assertEqual(self.fake.sent,['mute_toggle'])
    async def test_a_tv_that_becomes_unavailable_while_a_key_waits(self):
        self.fake.gate=threading.Event()
        self.press('a0','up');await asyncio.sleep(.02);self.press('a1','down')
        self.fake.state={'available':False,'power':None,'muted':None};await self.tv.refresh()
        self.fake.gate.set();self.fake.gate=None
        await self.settle(2)
        self.assertEqual(self.results,[('a0','sent'),('a1','unavailable')]);self.assertEqual(self.fake.sent,['up'])
    async def test_power_is_confirmed_only_by_a_later_report(self):
        self.fake.state['power']=False;await self.tv.refresh()
        self.press('a0','power_on');await self.settle(2)
        self.assertEqual(self.results,[('a0','sent'),('a0','confirmed')])
        self.assertEqual(self.rows[-1]['power'],True)          # and the tablet was told the new state
        self.assertEqual(self.fake.sent,['power_on'])
    async def test_on_is_the_power_key_and_is_sent_only_to_a_tv_that_reports_off(self):
        # The key toggles. It wakes a TV from standby; sent to a TV that is on it
        # would turn it off.
        self.assertEqual(KEYS['power_on'],KEYS['power_toggle'])
        self.press('a0','power_on');await self.settle(1)                      # the TV reports on
        self.assertEqual(self.results,[('a0','unavailable')]);self.assertEqual(self.fake.sent,[])
        # Off at the last poll, on by the time the key is pressed: the look just before
        # sending sees it, nothing is sent, and the tablet is shown the TV on.
        self.fake.state['power']=False;await self.tv.refresh();self.fake.state['power']=True;self.results.clear();self.rows.clear()
        self.press('a1','power_on');await self.settle(1)
        self.assertEqual(self.results,[('a1','unavailable')]);self.assertEqual(self.fake.sent,[])
        self.assertEqual(self.rows[-1]['power'],True)
        # A TV whose power is not reported is not sent it either.
        self.fake.state['power']=None;await self.tv.refresh();self.results.clear()
        self.press('a2','power_on');await self.settle(1)
        self.assertEqual(self.results,[('a2','unavailable')]);self.assertEqual(self.fake.sent,[])
        # Reported off: sent once.
        self.fake.state['power']=False;await self.tv.refresh();self.results.clear()
        self.press('a3','power_on');await self.settle(2)
        self.assertEqual(self.results,[('a3','sent'),('a3','confirmed')]);self.assertEqual(self.fake.sent,['power_on'])
    async def test_power_that_never_shows_is_unconfirmed_and_not_resent(self):
        self.fake.applies=False;self.fake.state['power']=False;await self.tv.refresh()
        self.press('a0','power_on');await self.settle(2)
        self.assertEqual(self.results,[('a0','sent'),('a0','unconfirmed')]);self.assertEqual(self.fake.sent,['power_on'])
    async def test_explicit_mute_is_offered_only_while_mute_is_reported(self):
        self.assertNotIn('mute_on',self.tv.row()['keys']);self.assertIn('mute_toggle',self.tv.row()['keys'])
        self.fake.state['muted']=False;self.assertTrue(await self.tv.refresh())
        self.assertIn('mute_on',self.tv.row()['keys'])
        self.press('a0','mute_on');await self.settle(2)
        self.assertEqual(self.results,[('a0','sent'),('a0','confirmed')])
    async def test_a_failed_state_read_is_unavailable_not_off(self):
        self.fake.state=TimeoutError();self.assertTrue(await self.tv.refresh())
        self.assertEqual(self.tv.row(),{'id':'test_tv','available':False,'power':None,'muted':None,'keys':[]})
        self.fake.state={'available':True,'power':'on','muted':None};self.assertFalse(await self.tv.refresh())   # malformed
        self.assertFalse(self.tv.row()['available'])
    async def test_an_older_read_never_overwrites_a_newer_one(self):
        # Seen in the build container under load: a poll's read and a later read overlapped,
        # and the older result reached the event loop last. Forced here by letting the
        # older read finish after the newer one has been applied.
        import concurrent.futures
        gate=threading.Event();first=threading.Event()
        def read():
            state=dict(self.fake.state)
            if not first.is_set():first.set();gate.wait(5)      # only the first read is held
            return state
        self.fake.read=read
        self.tv.reads.shutdown(wait=True);self.tv.reads=concurrent.futures.ThreadPoolExecutor(max_workers=2)
        self.assertIs(self.tv.state['power'],True)
        older=asyncio.create_task(self.tv.refresh())                # sees the TV on, then is held
        await asyncio.get_running_loop().run_in_executor(None,first.wait,5)
        self.fake.state['power']=False
        self.assertTrue(await self.tv.refresh())                    # newer read: off, applied
        self.assertIs(self.tv.state['power'],False)
        gate.set();self.assertFalse(await older)                    # the older "on" arrives late
        self.assertIs(self.tv.state['power'],False)                 # and changes nothing
        self.fake.state['power']=True;self.assertTrue(await self.tv.refresh())   # a later read still counts
        self.assertIs(self.tv.state['power'],True)
    async def test_a_lost_tablet_does_not_stop_the_lane(self):
        async def broken(*args):raise ConnectionResetError()
        self.tv.deliver=broken
        self.press('a0','up');self.press('a1','down');await asyncio.sleep(.3)
        self.assertEqual(self.fake.sent,['up','down']);self.assertFalse(self.lane.done())

class OverlapTests(LaneTests):
    """The lane as the gateway runs it: every one-at-a-time test above, again with up to four
    ordinary keys awaiting their answers at once, where the outcome must be the same; and
    what overlap changes."""
    overlap=4
    # These three hold a key back by keeping the one before it unanswered. With overlap the
    # later key is already on its way, so they are restated below.
    test_a_key_that_waited_too_long_is_dropped_not_sent_late=None
    test_an_uncertain_result_drops_what_was_queued_behind_it=None
    test_a_tv_that_becomes_unavailable_while_a_key_waits=None
    test_a_disconnected_tablets_queue_is_forgotten=None
    async def test_a_slow_answer_does_not_hold_the_next_key(self):
        # Home Assistant answers each key a second after the TV already has it.
        self.fake.delay=.5;began=time.monotonic()
        for n,key in enumerate(['volume_down']*4):self.assertTrue(self.press('a%d'%n,key));await asyncio.sleep(.06)
        await self.settle(4)
        self.assertEqual(self.results,[('a%d'%n,'sent') for n in range(4)])      # none expired, in order
        self.assertEqual(self.fake.sent,['volume_down']*4)
        self.assertLess(time.monotonic()-began,1.2)                                # not four answers end to end
    async def test_overlapping_keys_still_begin_in_order_and_an_interval_apart(self):
        stamps=[];original=self.fake.send;self.fake.delay=.3
        def send(key):stamps.append((time.monotonic(),key));original(key)
        self.fake.send=send
        for n,key in enumerate(['up','down','left','right']):self.press('a%d'%n,key)
        await self.settle(4)
        self.assertEqual([k for _,k in stamps],['up','down','left','right'])
        gaps=[b[0]-a[0] for a,b in zip(stamps,stamps[1:])]
        self.assertTrue(all(g>=.045 for g in gaps),gaps)
    async def test_no_more_than_the_overlap_await_answers_and_the_rest_wait_or_expire(self):
        self.fake.gate=threading.Event();flying=[]
        original=self.fake.send
        def send(key):flying.append(key);original(key)
        self.fake.send=send
        for n in range(4):self.assertTrue(self.press('a%d'%n,'up'))
        await asyncio.sleep(.3);self.assertEqual(len(flying),4)                   # four on their way
        self.assertTrue(self.press('a4','down'));await asyncio.sleep(.6)           # a fifth waits, and waits too long
        self.assertEqual(len(flying),4)
        self.fake.gate.set();self.fake.gate=None
        await self.settle(5)
        self.assertEqual(sorted(self.results),[('a0','sent'),('a1','sent'),('a2','sent'),('a3','sent'),('a4','expired')])
        self.assertEqual(self.fake.sent,['up']*4)
    async def test_a_power_key_goes_alone(self):
        self.fake.gate=threading.Event();flying=[]
        original=self.fake.send
        def send(key):flying.append(key);original(key)
        self.fake.send=send
        self.press('a0','up');await asyncio.sleep(.1)
        self.press('a1','power_off');await asyncio.sleep(.2)
        self.assertEqual(flying,['up'])                                            # not while another key is unanswered
        self.fake.gate.set();await self.settle(1);await asyncio.sleep(.1)
        self.assertEqual(flying,['up','power_off'])
        self.fake.gate=threading.Event();self.fake.state['power']=True
        self.press('a2','power_off');await asyncio.sleep(.1);self.press('a3','up');await asyncio.sleep(.2)
        self.assertEqual(flying[-1],'power_off');self.assertEqual(flying.count('up'),1)   # and nothing beside it
        self.fake.gate.set();self.fake.gate=None
    async def test_an_uncertain_answer_drops_what_has_not_begun(self):
        self.fake.fail=TimeoutError();self.fake.gate=threading.Event()
        for n in range(4):self.press('a%d'%n,'up')
        await asyncio.sleep(.3);self.press('a4','down');self.press('a5','ok')       # two that have not begun
        self.fake.gate.set();self.fake.gate=None
        await self.settle(6)
        outcomes=dict(self.results)
        self.assertEqual([outcomes['a%d'%n] for n in range(6)],['unknown']*4+['expired']*2)
        self.assertEqual(self.fake.sent,['up']*4)                                  # nothing retried, nothing sent late
    async def test_a_disconnected_tablets_waiting_keys_are_forgotten(self):
        self.fake.gate=threading.Event()
        for n in range(4):self.press('a%d'%n,'up')
        await asyncio.sleep(.3);self.press('a4','down')
        self.tv.drop('test-tablet');self.fake.gate.set();self.fake.gate=None
        await self.settle(4);await asyncio.sleep(.2)
        self.assertEqual(self.fake.sent,['up']*4);self.assertEqual(len(self.results),4)
    async def test_a_tv_that_becomes_unavailable_before_a_key_begins(self):
        self.fake.gate=threading.Event()
        for n in range(4):self.press('a%d'%n,'up')
        await asyncio.sleep(.3);self.press('a4','down')
        self.fake.state={'available':False,'power':None,'muted':None};await self.tv.refresh()
        self.fake.gate.set();self.fake.gate=None
        await self.settle(5)
        self.assertEqual(dict(self.results)['a4'],'unavailable');self.assertEqual(self.fake.sent,['up']*4)

if __name__=='__main__':unittest.main()
