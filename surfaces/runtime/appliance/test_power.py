import json,tempfile,unittest,os
from unittest.mock import patch
from types import SimpleNamespace
from pathlib import Path
from power import DEFAULTS,config,phase_for,sleep_due,sleep_age,age_off_charger,brightness_value,read_request,read_serial_request,read_wake_request,publish_brightness,read_hold_request,holding,age_after_hold,battery_percent,HOLD_MOST,HOLD_LEASE,Controller
from watchdog import healthy
class PowerTests(unittest.TestCase):
    def test_mailbox_rejects_invalid_and_symlink_requests(self):
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid())):
            p=Path(tmp)/'request'
            for data,expected in [(b'100',100),(b'50',50),(b'0',None),(b'101',None),(b'1000',None),(b'xx',None)]:
                p.write_bytes(data)
                self.assertEqual(read_request(p),expected)
                self.assertFalse(p.exists())
            target=Path(tmp)/'target';target.write_text('100');p.symlink_to(target)
            self.assertIsNone(read_request(p));self.assertEqual(target.read_text(),'100')
            os.mkfifo(p)
            self.assertIsNone(read_request(p))
    def test_a_ring_wake_request_is_exactly_one_word_from_the_session_user(self):
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid())):
            p=Path(tmp)/'wake-request'
            self.assertFalse(read_wake_request(p))                      # nothing there: nothing to do
            for data,expected in [(b'ring',True),(b'ring\n',False),(b'Ring',False),(b'rin',False),(b'ringring',False),(b'',False),
                                  (b'wake',False),(b'62 1',False),(b' ring',False),(b'ring\x00',False),(b'r'*4096,False)]:
                p.write_bytes(data)
                self.assertEqual(read_wake_request(p),expected,data)
                self.assertFalse(p.exists(),data)                       # always taken away
            # Never through a link, never from a FIFO, and a link's target is left alone.
            target=Path(tmp)/'target';target.write_bytes(b'ring');p.symlink_to(target)
            self.assertFalse(read_wake_request(p));self.assertEqual(target.read_bytes(),b'ring');self.assertFalse(p.is_symlink())
            os.mkfifo(p)
            self.assertFalse(read_wake_request(p));self.assertFalse(p.exists())
        # Written by anyone but the session's user: refused, and removed.
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid()+1)):
            p=Path(tmp)/'wake-request';p.write_bytes(b'ring')
            self.assertFalse(read_wake_request(p));self.assertFalse(p.exists())
    def test_a_hold_request_is_one_of_two_words_from_the_session_user(self):
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid())):
            p=Path(tmp)/'hold-request'
            self.assertIsNone(read_hold_request(p))
            for data,expected in [(b'tv-hold',True),(b'tv-done',False),(b'tv-hold\n',None),(b'tv-hol',None),(b'TV-HOLD',None),(b'',None),(b'ring',None),(b'x'*4096,None)]:
                p.write_bytes(data);self.assertIs(read_hold_request(p),expected,data);self.assertFalse(p.exists())
            target=Path(tmp)/'target';target.write_bytes(b'tv-hold');p.symlink_to(target)
            self.assertIsNone(read_hold_request(p));self.assertEqual(target.read_bytes(),b'tv-hold');self.assertFalse(p.is_symlink())
            os.mkfifo(p);self.assertIsNone(read_hold_request(p));self.assertFalse(p.exists())
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid()+1)):
            p=Path(tmp)/'hold-request';p.write_bytes(b'tv-hold');self.assertIsNone(read_hold_request(p));self.assertFalse(p.exists())
    def night(self,requests,hours,battery=True,touches=()):
        """The policy second by second, as Controller.run applies it: [(second, phase or 'sleep')]
        at each change. `requests(second)` is what the mailbox holds then."""
        with patch('power.config',return_value=dict(DEFAULTS)),patch('power.time.clock_gettime',create=True,return_value=0),patch('power.time.CLOCK_BOOTTIME',0,create=True):c=Controller()
        seen=[];touched=0
        for now in range(int(hours*3600)):
            if now in touches:touched=now
            age=now-touched
            with patch('power.read_hold_request',return_value=requests(now)),patch('builtins.print'),patch('power.battery_percent',return_value=80):
                held=c.hold(now,age)
            age=age_after_hold(age,c.cfg,None if c.hold_ended is None else now-c.hold_ended)
            phase='sleep' if not held and sleep_due(age,c.cfg,battery) else phase_for(age,c.cfg,battery and not held)
            if not seen or seen[-1][1]!=phase:seen.append((now,phase))
            if phase=='sleep':break
        return seen
    def test_while_held_the_screen_dims_and_never_goes_dark_or_sleeps_on_battery(self):
        self.assertEqual(self.night(lambda now:True if now%20==0 and now<7200 else None,1.9),[(0,'awake'),(120,'dim')])
        # Without a hold, as ever: dark at five minutes, asleep at ten.
        self.assertEqual(self.night(lambda now:None,1),[(0,'awake'),(120,'dim'),(300,'off'),(600,'sleep')])
    def test_a_hold_ends_when_the_tv_is_done_and_the_tablet_winds_down_from_there(self):
        seen=self.night(lambda now:False if now==7200 else True if now%20==0 and now<7200 else None,3)
        self.assertEqual(seen,[(0,'awake'),(120,'dim'),(7380,'off'),(7680,'sleep')])      # three and eight minutes after the TV went off
    def test_a_hold_nobody_renews_is_forgotten(self):
        seen=self.night(lambda now:True if now==0 else None,1)                              # the interface died: 90 s and no more
        self.assertEqual(seen,[(0,'awake'),(120,'dim'),(300,'off'),(600,'sleep')])
    def test_three_hours_without_a_touch_end_it_whatever_is_asked(self):
        seen=self.night(lambda now:True if now%20==0 else None,4)
        self.assertEqual(seen,[(0,'awake'),(120,'dim'),(HOLD_MOST+180,'off'),(HOLD_MOST+480,'sleep')])
        # A touch begins the three hours again.
        seen=self.night(lambda now:True if now%20==0 else None,6,touches=(7200,))
        self.assertEqual(seen,[(0,'awake'),(120,'dim'),(7200,'awake'),(7320,'dim'),(7200+HOLD_MOST+180,'off'),(7200+HOLD_MOST+480,'sleep')])
        self.assertFalse(holding(HOLD_MOST,HOLD_LEASE));self.assertFalse(holding(0,0));self.assertTrue(holding(HOLD_MOST-1,1))
    def test_the_holds_record_names_the_battery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.assertIsNone(battery_percent(root))
            (root/'charger').mkdir();(root/'gauge').mkdir();(root/'gauge'/'capacity').write_text('83\n')
            self.assertEqual(battery_percent(root),83)
    def test_phase_mailbox_keeps_saved_brightness(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'max_brightness').write_text('255')
            with patch('power.BACKLIGHT',root),patch('power.STATE',root/'state.json'),patch('power.saved_brightness',return_value=204):
                for phase in ('awake','dim','off'):
                    publish_brightness(phase)
                    state=json.loads((root/'brightness.json').read_text())
                    self.assertEqual(state['phase'],phase)
                    self.assertEqual(state['percent'],80)
                    self.assertEqual(state['version'],1)
    def test_labelled_requests_are_bounded_and_the_old_form_still_works(self):
        with tempfile.TemporaryDirectory() as tmp, patch('power.pwd.getpwnam',return_value=SimpleNamespace(pw_uid=os.getuid())):
            p=Path(tmp)/'request'
            cases=[(b'100',(100,None)),(b'7',(7,None)),(b'62 1',(62,1)),(b'100 999999999',(100,999999999)),
                   (b'62 0',None),(b'62 01',None),(b'62 1000000000',None),(b'62  1',None),(b'62 1 ',None),(b'62 1\n',None),
                   (b'62 -1',None),(b'0 5',None),(b'101 5',None),(b'62 x',None),(b' 62 1',None),(b'62\t1',None),(b'',None),
                   (b'1000 1',None),(b'62 1 2',None),(b'6'*14,None)]
            for data,expected in cases:
                p.write_bytes(data)
                self.assertEqual(read_serial_request(p),expected,data)
                self.assertFalse(p.exists())
            p.write_bytes(b'45 12');self.assertEqual(read_request(p),45)
    def test_mailbox_reports_durations_and_the_handled_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/'max_brightness').write_text('255')
            with patch('power.BACKLIGHT',root),patch('power.STATE',root/'state.json'),patch('power.saved_brightness',return_value=204):
                publish_brightness('awake')
                state=json.loads((root/'brightness.json').read_text())
                self.assertEqual((state['request_serial'],state['request_result']),(0,'none'))
                self.assertNotIn('dim_seconds',state)
                publish_brightness('dim',{**DEFAULTS,'battery_suspend_seconds':0},(41,'applied'))
                state=json.loads((root/'brightness.json').read_text())
                self.assertEqual((state['dim_seconds'],state['off_seconds'],state['battery_suspend_seconds']),(120,300,0))
                self.assertEqual((state['request_serial'],state['request_result']),(41,'applied'))
                self.assertNotIn('dim_percent',state)
                self.assertEqual(set(state),{'version','percent','updated','phase','request_serial','request_result','dim_seconds','off_seconds','battery_suspend_seconds'})
                self.assertLess(len((root/'brightness.json').read_bytes()),1024)
    def test_brightness_range(self):
        self.assertEqual(brightness_value(100,255),255)
        self.assertEqual(brightness_value(50,255),128)
        self.assertEqual(brightness_value(1,255),3)
        for invalid in (0,101,True,-5):
            with self.assertRaises(ValueError):brightness_value(invalid,255)
    def test_idle_transitions_and_activity_reset(self):
        for seconds,phase in [(0,'awake'),(119,'awake'),(120,'dim'),(299,'dim'),(300,'off'),(1000,'off')]:
            self.assertEqual(phase_for(seconds,DEFAULTS),phase)
        self.assertEqual(phase_for(0,DEFAULTS),'awake')
    def test_on_the_charger_the_screen_dims_and_never_goes_dark(self):
        for seconds,phase in [(0,'awake'),(119,'awake'),(120,'dim'),(300,'dim'),(86400,'dim')]:
            self.assertEqual(phase_for(seconds,DEFAULTS,False),phase)
        self.assertEqual(phase_for(300,DEFAULTS,True),'off')
    def test_only_battery_sleep_and_optional_disable(self):
        self.assertFalse(sleep_due(1000,DEFAULTS,False))
        self.assertFalse(sleep_due(599,DEFAULTS,True))
        self.assertTrue(sleep_due(600,DEFAULTS,True))
        self.assertFalse(sleep_due(1000,{**DEFAULTS,'battery_suspend_seconds':0},True))
    def test_a_tablet_picked_up_from_its_charger_stays_in_its_idle_screen(self):
        # 435 s idle on the charger, unplugged: it went dark within a second (2026-12-13).
        shown=lambda idle,since:phase_for(age_off_charger(idle,DEFAULTS,since),DEFAULTS,True)
        for since,phase in [(0,'dim'),(60,'dim'),(179,'dim'),(180,'off')]:
            self.assertEqual(shown(435+since,since),phase,since)
        self.assertEqual(shown(86400,0),'dim')                          # a night on the charger: not lit, not dark
        # Unplugged while in use, or long ago: as any tablet on battery.
        for idle,phase in [(0,'awake'),(119,'awake'),(120,'dim'),(299,'dim'),(300,'off')]:
            self.assertEqual(shown(idle,5000),phase)
        self.assertEqual(shown(10,0),'awake')
    def test_unplugging_restarts_the_sleep_clock(self):
        # Idle for an hour on the charger, unplugged this second: not due.
        self.assertFalse(sleep_due(sleep_age(3600,0),DEFAULTS,True))
        self.assertFalse(sleep_due(sleep_age(3600,599),DEFAULTS,True))
        # Ten minutes on battery with no touch: due.
        self.assertTrue(sleep_due(sleep_age(3600,600),DEFAULTS,True))
        # A touch after unplugging still counts from the touch.
        self.assertFalse(sleep_due(sleep_age(30,2000),DEFAULTS,True))
        # Plugged back in: never due, however long ago the supply changed.
        self.assertFalse(sleep_due(sleep_age(3600,3600),DEFAULTS,False))
        self.assertEqual(sleep_age(5,-1),0)
        # The screen goes dark on battery only; on the charger it stays dim.
        self.assertEqual(phase_for(3600,DEFAULTS,True),'off')
        self.assertEqual(phase_for(3600,DEFAULTS,False),'dim')
    def test_config_rejects_unsafe_order_types_and_unknown_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'power.json'
            for invalid in [{**DEFAULTS,'dim_seconds':True},{**DEFAULTS,'off_seconds':100},{**DEFAULTS,'battery_suspend_seconds':200},{**DEFAULTS,'extra':1}]:
                p.write_text(json.dumps(invalid))
                with self.assertRaises(ValueError):config(p)
    def test_intentional_off_only_exempts_frame_progress(self):
        r=dict(version=1,pid=5,monotonic_ms=100000,frames=2,exposed=False)
        self.assertTrue(healthy(r,100,60,(5,2),display_off=True)[0])
        self.assertFalse(healthy(r,100,60,(5,2),display_off=False)[0])
        r['monotonic_ms']=60000
        self.assertFalse(healthy(r,100,60,(5,2),display_off=True)[0])
if __name__=='__main__':unittest.main()
