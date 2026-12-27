"""The runtime reads the unit manifest itself (--unit FILE) by the rules unit.py's `session` read
uses, and falls back to its flags when the file is refused. Runs the real executable."""
import json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
BINARY=sys.argv.pop(1)
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'appliance'))
import unit as unitpy
ENV={**os.environ,'QT_QPA_PLATFORM':'offscreen','QT_QUICK_BACKEND':'software','QT_QUICK_CONTROLS_STYLE':'Basic'}
def manifest(features,surface='kitchen',render='software',**extra):
    m={'version':1,'render':render,'features':features,**extra}
    if surface is not None:m['surface']=surface
    return json.dumps(m).encode()
# Valid, valid with something left out, and refused: every case unit.py's tests name, and more.
CASES=[manifest(['tv','room-lights','doorbell','doorbell-call']),manifest(['doorbell','room-lights','tv','doorbell-call']),
       manifest([],surface=None,render='opengl'),manifest(['light-groups'],surface='bedroom'),manifest(['tv'],surface=None),
       manifest(['tv','garage-door','room-lights']),manifest(['doorbell-call']),manifest(['doorbell-call','tv']),
       manifest(['tv','tv-text']),manifest(['tv-text','light-groups','tv'],surface='bedroom'),manifest(['tv-text']),
       manifest(['tv-text','doorbell','room-lights','tv','doorbell-call']),
       manifest(['tv','tv-titles']),manifest(['tv-titles','tv-text','light-groups','tv'],surface='bedroom'),manifest(['tv-titles']),
       manifest(['tv-titles','light-groups']),
       manifest(['tv'],orientation='landscape'),manifest(['tv'],orientation='sideways'),manifest(['tv'],orientation=270),
       manifest(['tv'],gateway={'host':'gateway.local','port':9445,'server_name':'gateway.local'}),
       b'{"version":1,"surface":null,"render":"software","features":["tv"]}',
       # refused
       b'',b'{',b'[]',b'{"version":1}',manifest(['tv'],version=2),manifest(['tv'],render='vulkan'),
       manifest(['tv'],surface='Kitchen'),manifest(['tv'],surface='kitchen; reboot'),manifest(['tv'],surface='a'*33),manifest(['tv','tv']),
       manifest(['--tv']),manifest(['tv; reboot']),manifest(['Tv']),manifest('tv'),manifest([7]),manifest(['tv'],extra=1),manifest(['a'*33]),
       manifest(['f%d'%i for i in range(33)]),
       b'{"version":1,"version":1,"render":"software","features":[]}',b'{"version":1,"render":"software","features":[],"\\u0072ender":"opengl"}',
       b'{"version":true,"render":"software","features":[]}',b'{"version":"1","render":"software","features":[]}',
       manifest(['tv'],gateway={'host':'gateway.local','port':9445}),manifest(['tv'],gateway={'host':'-bad','port':9445,'server_name':'g'}),
       manifest(['tv'],gateway={'host':'g','port':0,'server_name':'g'}),manifest(['tv'],gateway={'host':'g','port':'9445','server_name':'g'}),
       manifest(['tv'],gateway={'host':'g','port':9445,'server_name':'g','token':'x'}),manifest(['tv'],gateway=None),
       manifest(['tv'])+b' '*4096,b'{"version":1,"render":"software","features":["tv"]} x']
class UnitReadTests(unittest.TestCase):
    def file(self,tmp,data,mode=0o644):
        path=Path(tmp)/'unit.json';path.write_bytes(data);path.chmod(mode);return path
    def by_unitpy(self,data):
        """unit.py's session read, this test's user standing for root; None when it refuses."""
        with tempfile.TemporaryDirectory() as tmp:
            path=self.file(tmp,data)
            saved=unitpy.OWNER;unitpy.OWNER=os.getuid()
            try:
                unit=unitpy.parse(unitpy.read_owned(str(path)),strict=False)
            except (unitpy.Invalid,OSError,ValueError):
                return None
            finally:
                unitpy.OWNER=saved
            return [unit['surface'] or '',unit['render'],' '.join(unit['features'])]
    def by_runtime(self,path):
        out=subprocess.run([BINARY,'--read-unit',str(path)],env={**os.environ,'QT_QPA_PLATFORM':'no-such-platform'},capture_output=True,text=True,timeout=10)
        self.assertIn(out.returncode,(0,1),out.stderr)
        return (out.stdout.split('\n')[:3] if out.returncode==0 else None),out.stderr
    def test_the_runtime_reads_every_manifest_as_unit_py_does(self):
        for data in CASES:
            with self.subTest(data=data[:120]),tempfile.TemporaryDirectory() as tmp:
                got,_=self.by_runtime(self.file(tmp,data))
                self.assertEqual(got,self.by_unitpy(data))
    def test_what_is_left_out_is_a_warning_never_fatal(self):
        with tempfile.TemporaryDirectory() as tmp:
            got,err=self.by_runtime(self.file(tmp,manifest(['tv','garage-door','doorbell-call'])))
            self.assertEqual(got,['kitchen','software','tv'])
            self.assertIn('ignoring unknown feature garage-door',err)
            self.assertIn('ignoring doorbell-call without doorbell',err)
            got,err=self.by_runtime(self.file(tmp,manifest(['tv-text','light-groups'])))
            self.assertEqual(got,['kitchen','software','light-groups'])
            self.assertIn('ignoring tv-text without tv',err)
            got,err=self.by_runtime(self.file(tmp,manifest(['tv-titles','light-groups'],surface='bedroom')))
            self.assertEqual(got,['bedroom','software','light-groups'])
            self.assertIn('ignoring tv-titles without tv',err)
            got,err=self.by_runtime(self.file(tmp,manifest(['tv-titles','tv','light-groups','tv-text'],surface='bedroom')))
            self.assertEqual(got,['bedroom','software','tv light-groups tv-text tv-titles'])
    def test_the_file_must_be_a_plain_file_no_one_else_can_write(self):
        with tempfile.TemporaryDirectory() as tmp:
            for mode in (0o664,0o646,0o666):
                with self.subTest(mode=oct(mode)):
                    got,err=self.by_runtime(self.file(tmp,manifest(['tv']),mode))
                    self.assertIsNone(got);self.assertIn('writable by others',err)
            target=self.file(tmp,manifest(['tv']));link=Path(tmp)/'link.json';link.symlink_to(target)
            got,err=self.by_runtime(link);self.assertIsNone(got)
            got,err=self.by_runtime(Path(tmp));self.assertIsNone(got)
            got,err=self.by_runtime(Path(tmp)/'missing.json');self.assertIsNone(got)
            got,_=self.by_runtime(self.file(tmp,manifest(['tv']),0o600));self.assertEqual(got,['kitchen','software','tv'])
    def start(self,*args):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp)/'startup.json').write_text(json.dumps({'version':1,'title':'t','controls':[{'id':'text','type':'text','label':'t'}]}))
            out=subprocess.run([BINARY,'--interface',str(Path(tmp)/'startup.json'),'--quit-after-ms','80',*[a.replace('TMP',tmp) for a in args]],
                               env=ENV,capture_output=True,text=True,timeout=15)
            self.assertEqual(out.returncode,0,out.stderr)
            self.assertIn('"event":"runtime_loaded"',out.stdout)
            events=[json.loads(line) for line in out.stdout.splitlines() if line.startswith('{"event":"unit"')]
            self.assertEqual(len(events),1,out.stdout)
            return events[0],out.stderr
    def test_the_manifest_governs_when_it_is_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.file(tmp,manifest(['tv','room-lights','garage-door'],surface='kitchen'))
            event,err=self.start('--unit='+tmp+'/unit.json','--surface','bedroom','--tv','--light-groups')
            self.assertEqual(event,{'event':'unit','from':'manifest','surface':'kitchen','features':['tv','room-lights']})
            self.assertIn('the manifest governs',err)
            self.assertIn('ignoring unknown feature garage-door',err)
            # The same with the path as a separate argument, and with flags that agree.
            event,err=self.start('--unit',tmp+'/unit.json','--surface','kitchen','--tv','--room-lights')
            self.assertEqual(event['from'],'manifest');self.assertNotIn('differ',err)
    def test_a_refused_manifest_leaves_the_flags(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.file(tmp,b'{')
            event,err=self.start('--unit='+tmp+'/unit.json','--surface','bedroom','--tv','--light-groups')
            self.assertEqual(event,{'event':'unit','from':'flags-unit-refused','surface':'bedroom','features':['tv','light-groups']})
            self.assertIn('unit.json refused',err)
            event,_=self.start('--unit='+tmp+'/missing.json','--surface','bedroom')
            self.assertEqual(event['from'],'flags-unit-refused')
    def test_without_a_manifest_the_flags_are_used_as_before(self):
        event,_=self.start('--surface','bedroom','--doorbell','--doorbell-call')
        self.assertEqual(event,{'event':'unit','from':'flags','surface':'bedroom','features':['doorbell','doorbell-call']})
if __name__=='__main__':unittest.main()
