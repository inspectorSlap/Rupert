"""Load each bundled surface pack in the real device executable, with no simulator fixtures.

Passing means every QML file, font and image the pack names is in the binary and loads without
a QML warning when no fixture object exists. It does not qualify rendering, touch or power on
the tablet.
"""
import json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
BINARY=sys.argv.pop(1)
class PackLoadTests(unittest.TestCase):
    def run_app(self,surface):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)
            (p/'startup.json').write_text(json.dumps({'version':1,'title':'Fixture','controls':[{'id':'text','type':'text','label':'Fixture'}]}))
            args=[BINARY,'--interface',str(p/'startup.json'),'--cache',str(p/'cache.json'),'--quit-after-ms','600']
            if surface is not None:args+=['--surface',surface]
            env={**os.environ,'QT_QPA_PLATFORM':'offscreen','QT_QUICK_BACKEND':'software','QT_QUICK_CONTROLS_STYLE':'Basic'}
            return subprocess.run(args,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=15)
    def assert_clean(self,result):
        self.assertEqual(result.returncode,0,result.stderr)
        problems=[line for line in result.stderr.splitlines() if 'qrc:/' in line or 'ReferenceError' in line or 'TypeError' in line]
        self.assertEqual(problems,[])
    def test_default_is_the_previous_interface(self):
        self.assert_clean(self.run_app(None))
    def bundled(self):
        out=subprocess.run([BINARY,'--surfaces'],stdout=subprocess.PIPE,text=True,timeout=15)
        self.assertEqual(out.returncode,0)
        return out.stdout.split()
    def test_each_bundled_pack_loads_without_fixtures(self):
        packs=self.bundled()
        self.assertLessEqual({'household','legacy','manylights','seasonal','twolamps'},set(packs))      # every other pack of the source: below
        for surface in packs:
            with self.subTest(surface=surface):self.assert_clean(self.run_app(surface))
    def test_packs_register_through_their_manifests(self):
        # Main.qml takes its list from surfaces/packs.js, which the build generates from the
        # bundled manifests; the binary's --surfaces reads the same manifests. A pack folder
        # in the source with a Surface.qml and no manifest.json, or a manifest whose id is not
        # its folder, stops the build (CMakeLists.txt).
        generated=Path(BINARY).resolve().parent/'generated'/'surfaces'/'packs.js'
        text=generated.read_text()
        listed=json.loads(text[text.index('var bundled = ')+len('var bundled = '):].strip())
        self.assertEqual(listed,sorted(self.bundled()))
        here=Path(__file__).resolve().parent.parent/'surfaces'
        manifests=sorted(p.parent.name for p in here.glob('*/manifest.json'))
        self.assertEqual(listed,manifests)
        for name in manifests:
            self.assertEqual(json.loads((here/name/'manifest.json').read_text())['id'],name)
        main=(Path(__file__).resolve().parent.parent/'Main.qml').read_text()
        self.assertIn('import "surfaces/packs.js" as Packs',main)
        self.assertIn('readonly property var bundled: Packs.bundled',main)
        for name in manifests:self.assertNotIn(f'"{name}"',main.split('readonly property var bundled')[1].split('\n')[0])
    def test_each_pack_reports_its_manifests_orientation(self):
        # The unit manifest carries this (runtime/appliance/unit.py) and the session holds the
        # panel there. A pack that names none is portrait, the panel's own way up.
        out=subprocess.run([BINARY,'--orientations'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=15)
        self.assertEqual(out.returncode,0,out.stderr)
        listed=dict(line.split(' ') for line in out.stdout.splitlines())
        packs=subprocess.run([BINARY,'--surfaces'],stdout=subprocess.PIPE,text=True,timeout=15).stdout.split()
        self.assertEqual(sorted(listed),sorted(packs))
        here=Path(__file__).resolve().parent.parent/'surfaces'
        for name,orientation in listed.items():
            manifest=here/name/'manifest.json'
            expected=json.loads(manifest.read_text()).get('orientation','portrait') if manifest.exists() else 'portrait'
            self.assertEqual(orientation,expected,name)
            self.assertIn(orientation,('portrait','landscape','portrait-flipped','landscape-flipped'))
    def test_unknown_assignment_falls_back(self):
        for surface in ('home','../legacy','bedroom/../legacy',''):
            with self.subTest(surface=surface):self.assert_clean(self.run_app(surface))
if __name__=='__main__':unittest.main()
