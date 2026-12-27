"""Exercise real executable startup selection and content-free liveness output."""
import json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
BINARY=sys.argv.pop(1)
def interface(title):return {'version':1,'title':title,'controls':[{'id':'text','type':'text','label':title}]}
class StartupTests(unittest.TestCase):
    def run_app(self,root,prefer=True,duration='80',heartbeat=False):
        args=[BINARY,'--interface',str(root/'startup.json'),'--cache',str(root/'cache.json'),'--quit-after-ms',duration]
        if prefer:args.append('--prefer-cache')
        if heartbeat:args+=['--heartbeat',str(root/'heartbeat.json')]
        env={**os.environ,'QT_QPA_PLATFORM':'offscreen','QT_QUICK_BACKEND':'software','QT_QUICK_CONTROLS_STYLE':'Basic'}
        return subprocess.run(args,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,check=True,timeout=10)
    def test_valid_saved_display_wins_only_when_requested(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);(p/'startup.json').write_text(json.dumps(interface('Startup fixture')))
            (p/'cache.json').write_text(json.dumps(interface('Saved fixture')))
            result=self.run_app(p)
            self.assertIn('"source":"cache"',result.stdout)
            self.assertEqual(json.loads((p/'cache.json').read_text())['title'],'Saved fixture')
            result=self.run_app(p,prefer=False)
            self.assertIn('"source":"interface"',result.stdout)
            self.assertEqual(json.loads((p/'cache.json').read_text())['title'],'Startup fixture')
    def test_missing_or_corrupt_saved_display_falls_back(self):
        for corrupted in (False,True):
            with self.subTest(corrupted=corrupted),tempfile.TemporaryDirectory() as tmp:
                p=Path(tmp);(p/'startup.json').write_text(json.dumps(interface('Startup fixture')))
                if corrupted:(p/'cache.json').write_text('{broken')
                result=self.run_app(p)
                self.assertIn('"source":"interface"',result.stdout)
                self.assertEqual(json.loads((p/'cache.json').read_text())['title'],'Startup fixture')
    def test_heartbeat_contains_only_liveness_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);(p/'startup.json').write_text(json.dumps(interface('Private fixture')))
            self.run_app(p,duration='2500',heartbeat=True)
            r=json.loads((p/'heartbeat.json').read_text())
            self.assertEqual(set(r),{'version','pid','monotonic_ms','frames','exposed'})
            self.assertEqual(r['version'],1);self.assertGreater(r['pid'],0);self.assertGreater(r['monotonic_ms'],0)
    def test_features_and_surfaces_are_answered_without_a_display(self):
        # A platform that cannot start here proves no application object is made.
        env={**os.environ,'QT_QPA_PLATFORM':'no-such-platform'}
        out=subprocess.run([BINARY,'--features'],env=env,capture_output=True,text=True,timeout=10)
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(out.stdout.split(),['tv','light-groups','room-lights','doorbell','doorbell-call','tv-text','tv-titles','comms','home-data','groceries','house','room-names'])
        out=subprocess.run([BINARY,'--surfaces'],env=env,capture_output=True,text=True,timeout=10)
        self.assertEqual(out.returncode,0,out.stderr)
        for pack in ('bedroom','familyroom','kitchen','twolamps','seasonal','manylights'):self.assertIn(pack,out.stdout.split())
    def test_an_unknown_option_is_logged_and_ignored(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);(p/'startup.json').write_text(json.dumps(interface('Startup fixture')))
            args=[BINARY,'--garage-door','--interface',str(p/'startup.json'),'--future=1','-tv','--quit-after-ms','80']
            env={**os.environ,'QT_QPA_PLATFORM':'offscreen','QT_QUICK_BACKEND':'software','QT_QUICK_CONTROLS_STYLE':'Basic'}
            out=subprocess.run(args,env=env,capture_output=True,text=True,timeout=10)
            self.assertEqual(out.returncode,0,out.stderr)
            self.assertIn('"event":"runtime_loaded"',out.stdout)
            self.assertIn('"source":"interface"',out.stdout)
            self.assertIn('Ignoring unknown option --garage-door',out.stderr)
            self.assertIn('Ignoring unknown option --future',out.stderr)
            # Any other command-line error still stops it, as before.
            out=subprocess.run([BINARY,'--interface',str(p/'startup.json'),'--quit-after-ms'],env=env,capture_output=True,text=True,timeout=10)
            self.assertEqual(out.returncode,1)
            self.assertNotIn('runtime_loaded',out.stdout)
if __name__=='__main__':unittest.main()
