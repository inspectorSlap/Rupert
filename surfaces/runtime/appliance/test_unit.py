"""unit.py, the unit manifest helper: strict checks for installers, tolerant reading for the
session, the meaning of the old one-word files, and a running runtime's own arguments."""
import contextlib,io,json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import unit
def run(*args):
    return subprocess.run([sys.executable,str(HERE/'unit.py'),*map(str,args)],capture_output=True,text=True,timeout=10)
def manifest(features,surface='kitchen',render='software',**extra):
    m={'version':1,'render':render,'features':features,**extra}
    if surface is not None:m['surface']=surface
    return json.dumps(m).encode()
class UnitTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def write(self,name,data):
        p=self.root/name;p.write_bytes(data);return p
    def test_the_feature_table_is_the_runtimes(self):
        # runtime/unit_manifest.h lists the same names in the same order; --features prints them.
        source=(HERE.parent/'unit_manifest.h').read_text()
        self.assertEqual([n for n in unit.FEATURES if f'{{"{n}",' in source],list(unit.FEATURES))
        order=[source.index(f'{{"{n}",') for n in unit.FEATURES]
        self.assertEqual(order,sorted(order))
        self.assertEqual(run('features').stdout.split(),list(unit.FEATURES))
    def test_strict_check_names_what_is_wrong(self):
        good=self.write('good.json',manifest(['doorbell-call','tv','doorbell']))
        out=run('check',good)
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(out.stdout.strip(),'surface=kitchen render=software gateway-port=(not named) features=tv,doorbell,doorbell-call orientation=portrait')
        out=run('check',self.write('text.json',manifest(['tv-text','tv','light-groups'],surface='bedroom')))
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(out.stdout.strip(),'surface=bedroom render=software gateway-port=(not named) features=tv,light-groups,tv-text orientation=portrait')
        out=run('check',self.write('titles.json',manifest(['tv-titles','tv-text','tv','light-groups'],surface='bedroom')))
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(out.stdout.strip(),'surface=bedroom render=software gateway-port=(not named) features=tv,light-groups,tv-text,tv-titles orientation=portrait')
        for bad,why in ((manifest(['garage']),'unknown feature'),(manifest(['doorbell-call']),'needs doorbell'),(manifest(['tv-text']),'needs tv'),
                        (manifest(['tv-titles']),'needs tv'),(manifest(['tv-titles','light-groups']),'needs tv'),
                        (manifest(['tv','tv']),'twice'),(manifest(['tv'],version=2),'version'),(b'{"version":1,"version":1,"render":"software","features":[]}','twice'),
                        (manifest([],render='vulkan'),'render'),(manifest([],surface='Kitchen'),'surface'),(manifest([],surface=''),'surface'),
                        (manifest([],surface='a'*33),'surface'),(manifest([],x=1),'unknown key'),(b'{"version":1.0,"render":"software","features":[]}','version'),
                        (b'{"version":1,"render":"software","features":[NaN]}','JSON'),(manifest(['tv'])+b' '*4096,'larger'),(b'\xff','JSON')):
            with self.subTest(bad=bad):
                out=run('check',self.write('bad.json',bad))
                self.assertEqual(out.returncode,1);self.assertIn(why,out.stderr);self.assertEqual(out.stdout,'')
    def test_check_against_what_the_binary_supports(self):
        p=self.write('m.json',manifest(['tv','room-lights']))
        self.assertEqual(run('check',p,'--supported','tv,room-lights,doorbell').returncode,0)
        out=run('check',p,'--supported','tv,light-groups')
        self.assertEqual(out.returncode,1);self.assertIn('does not know: room-lights',out.stderr)
        self.assertEqual(run('check',p,'--supported','').returncode,1)
    def test_session_reading_is_tolerant_of_features_only_and_requires_root_ownership(self):
        p=self.write('m.json',manifest(['garage','doorbell-call','tv']));p.chmod(0o644)
        old=unit.OWNER
        try:
            unit.OWNER=os.getuid()
            warnings=[]
            self.assertEqual(unit.parse(p.read_bytes(),strict=False,warn=warnings.append),{'surface':'kitchen','render':'software','orientation':'portrait','gateway':None,'features':['tv']})
            self.assertEqual(len(warnings),2)
            self.assertEqual(unit.read_owned(p),p.read_bytes())
            p.chmod(0o664)
            with self.assertRaises(unit.Invalid):unit.read_owned(p)
            p.chmod(0o644);link=self.root/'link.json';link.symlink_to(p)
            with self.assertRaises(OSError):unit.read_owned(link)
            with self.assertRaises(unit.Invalid):unit.read_owned(self.root)
        finally:unit.OWNER=old
        if os.getuid()!=0:
            out=run('session',p)  # the real OWNER: root
            self.assertEqual(out.returncode,1);self.assertIn('not owned by root',out.stderr)
    def test_from_words_reads_as_session_sh_does(self):
        words={'surface':b'kitchen\n','render':b'software\n','tv':b'enabled\n','roomlights':b'enabled','doorbell':b'call\n','lightgroups':b'enabled \n'}
        for k,v in words.items():self.write(k,v)
        out=run('from-words',self.root)
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(json.loads(out.stdout),{'version':1,'surface':'kitchen','render':'software','features':['tv','room-lights','doorbell','doorbell-call']})
        self.assertEqual(run('check',self.write('m.json',out.stdout.encode())).returncode,0)
        # No words at all: the default surface on OpenGL, nothing advertised, as session.sh does.
        empty=self.root/'empty';empty.mkdir()
        self.assertEqual(json.loads(run('from-words',empty).stdout),{'version':1,'render':'opengl','features':[]})
        for bad in (b'',b'\n',b'kitchen\nx\n',b'kitchen\r\n',b'Kitchen\n',b'kitchen\x00\n',b'a'*33+b'\n'):
            self.write('surface',bad)
            self.assertNotIn('surface',json.loads(run('from-words',self.root).stdout),bad)
        self.write('surface',b'a'*32+b'\n')
        self.assertEqual(json.loads(run('from-words',self.root).stdout)['surface'],'a'*32)
    def test_live_reads_a_running_runtimes_arguments(self):
        cmd=self.write('cmdline',b'\0'.join([b'/opt/rupert-surface/rupert-surface',b'--interface',b'/etc/rupert-surface/startup.json',b'--surface',b'familyroom',b'--tv',b'--light-groups'])+b'\0')
        env=self.write('environ',b'QT_QPA_PLATFORM=wayland\0QT_QUICK_BACKEND=software\0')
        out=run('live',cmd,env)
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(json.loads(out.stdout),{'version':1,'surface':'familyroom','render':'software','features':['tv','light-groups']})
        self.write('environ',b'QT_QPA_PLATFORM=wayland\0')
        self.assertEqual(json.loads(run('live',cmd,env).stdout)['render'],'opengl')
        self.write('cmdline',b'/usr/bin/phoc\0-E\0x\0')
        self.assertEqual(run('live',cmd,env).returncode,1)
        self.write('cmdline',b'/opt/rupert-surface/rupert-surface\0--surface\0bad;word\0')
        self.assertEqual(run('live',cmd,env).returncode,1)
    def test_same_compares_meaning_not_spelling(self):
        a=self.write('a.json',b'{"version":1,"surface":"kitchen","render":"software","features":["doorbell","tv"]}')
        b=self.write('b.json',manifest(['tv','doorbell']))
        c=self.write('c.json',manifest(['tv']))
        self.assertEqual(run('same',a,b).returncode,0)
        self.assertEqual(run('same',a,c).returncode,1)
    def test_edit_prints_a_checked_manifest(self):
        p=self.write('m.json',manifest(['tv','light-groups'],surface='bedroom'))
        out=run('edit',p,'--surface','kitchen','--remove','light-groups','--add','room-lights')
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(json.loads(out.stdout),{'version':1,'surface':'kitchen','render':'software','features':['tv','room-lights']})
        for bad in (('--add','garage'),('--add','doorbell-call'),('--surface','Kitchen'),('--colour','red'),('--add',)):
            with self.subTest(bad=bad):
                out=run('edit',p,*bad);self.assertNotEqual(out.returncode,0);self.assertEqual(out.stdout,'')
    def test_usage(self):
        for args in ((),('nonsense',),('check',),('session',),('check','x','--colour','red')):
            self.assertEqual(run(*args).returncode,2,args)
    # ---- room identity: the gateway instance, and the credential that goes with it
    GATEWAY={'host':'gateway.example','port':9444,'server_name':'gateway.example'}
    def credential(self,name='client.json',**change):
        c={'ca_file':'/etc/rupert-surface/ca.pem','device_id':'test-unit','host':'gateway.example','port':9444,'server_name':'gateway.example','token':'not-a-real-token',**change}
        return self.write(name,json.dumps({k:v for k,v in c.items() if v is not None}).encode())
    def test_a_room_manifest_names_its_gateway(self):
        room=self.write('familyroom.json',manifest(['tv','light-groups'],surface='familyroom',gateway=self.GATEWAY))
        out=run('check',room,'--room','familyroom','--surfaces','bedroom\nfamilyroom\nkitchen','--supported','tv,light-groups')
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(out.stdout.strip(),'surface=familyroom render=software gateway-port=9444 features=tv,light-groups orientation=portrait')
        self.assertIn('another room',run('check',room,'--room','kitchen').stderr.replace('not for that room','another room'))
        self.assertIn('does not bundle',run('check',room,'--surfaces','bedroom,kitchen').stderr)
        self.assertIn('must name its gateway',run('check',self.write('n.json',manifest([],surface='familyroom')),'--room','familyroom').stderr)
        for bad in ({'host':'gateway.example','port':9444},{**self.GATEWAY,'port':0},{**self.GATEWAY,'port':'9444'},{**self.GATEWAY,'port':True},
                    {**self.GATEWAY,'host':'gate way'},{**self.GATEWAY,'host':'-x'},{**self.GATEWAY,'server_name':''},{**self.GATEWAY,'extra':1},'gateway.example'):
            with self.subTest(bad=bad):
                self.assertEqual(run('check',self.write('b.json',manifest([],gateway=bad))).returncode,1)
    def test_the_credential_must_be_complete_and_for_that_gateway_and_is_never_printed(self):
        room=self.write('room.json',manifest(['tv'],surface='familyroom',gateway=self.GATEWAY))
        out=run('client-matches',self.credential(),room)
        self.assertEqual((out.returncode,out.stdout),(0,''),out.stderr)
        for change in ({'port':9445},{'host':'other.example'},{'server_name':'other.example'},{'token':None},{'token':''},{'device_id':None},
                       {'ca_file':'/tmp/ca.pem'}):
            with self.subTest(change=change):
                out=run('client-matches',self.credential('c.json',**change),room)
                self.assertEqual(out.returncode,1);self.assertNotIn('not-a-real-token',out.stdout+out.stderr)
        self.assertEqual(run('client-matches',self.credential(),self.write('n.json',manifest(['tv']))).returncode,1)
    def test_from_words_can_name_the_gateway_from_the_credential(self):
        self.write('surface',b'familyroom\n');self.write('render',b'software\n');self.write('tv',b'enabled\n')
        out=run('from-words',self.root,self.credential())
        self.assertEqual(out.returncode,0,out.stderr)
        self.assertEqual(json.loads(out.stdout),{'version':1,'surface':'familyroom','render':'software','gateway':self.GATEWAY,'features':['tv']})
        self.assertNotIn('token',out.stdout)
        self.assertEqual(run('from-words',self.root,self.credential('c.json',token=None)).returncode,1)
    def test_the_example_room_manifests_pass_the_room_check(self):
        rooms=sorted((HERE.parent/'examples'/'rooms').glob('*.json'))
        self.assertEqual([r.stem for r in rooms],['bedroom','familyroom','kitchen'])
        for r in rooms:
            out=run('check',r,'--room',r.stem,'--supported',','.join(unit.FEATURES),'--surfaces','bedroom,familyroom,kitchen')
            self.assertEqual(out.returncode,0,(r,out.stderr))
    def test_same_ignores_the_gateway(self):
        a=self.write('a.json',manifest(['tv'],gateway=self.GATEWAY));b=self.write('b.json',manifest(['tv']))
        self.assertEqual(run('same',a,b).returncode,0)
    # ---- which way up the screen is
    def test_orientation_is_optional_portrait_and_only_the_four_known(self):
        self.assertEqual(unit.parse(manifest([]))['orientation'],'portrait')
        for o in unit.ORIENTATIONS:
            self.assertEqual(run('check',self.write('o.json',manifest([],orientation=o))).returncode,0,o)
            self.assertEqual(run('get',self.write('o.json',manifest([],orientation=o)),'transform').stdout.strip(),unit.ORIENTATIONS[o])
        self.assertEqual(unit.ORIENTATIONS['portrait'],'normal')
        for bad in ('sideways','Portrait','',270,None,['portrait']):
            with self.subTest(bad=bad):
                out=run('check',self.write('b.json',manifest([],orientation=bad)))
                self.assertEqual(out.returncode,1);self.assertIn('orientation',out.stderr)
                # The session is tolerant: it warns and keeps the panel portrait.
                warnings=[]
                self.assertEqual(unit.parse(manifest([],orientation=bad),strict=False,warn=warnings.append)['orientation'],'portrait')
                self.assertEqual(len(warnings),1)
    def test_session_gives_the_transform_as_its_fourth_line(self):
        old=unit.OWNER
        try:
            unit.OWNER=os.getuid()
            for o,t in (('landscape','90'),(None,'normal')):
                extra={} if o is None else {'orientation':o}
                p=self.write('m.json',manifest(['tv'],**extra));p.chmod(0o644)
                out=io.StringIO()
                with contextlib.redirect_stdout(out):self.assertEqual(unit.main(['session',str(p)]),0)
                self.assertEqual(out.getvalue(),f'kitchen\nsoftware\ntv\n{t}\n')
        finally:unit.OWNER=old
        if os.getuid()!=0:
            self.assertEqual(run('session',p).returncode,1)  # still refused when not root's
    def test_dump_leaves_the_default_out_so_old_manifests_are_unchanged(self):
        m=unit.parse(manifest(['tv']))
        self.assertNotIn('orientation',json.loads(unit.dump(m)))
        m['orientation']='landscape'
        self.assertEqual(json.loads(unit.dump(m))['orientation'],'landscape')
        p=self.write('m.json',manifest(['tv']))
        out=run('edit',p,'--orientation','portrait-flipped')
        self.assertEqual(json.loads(out.stdout)['orientation'],'portrait-flipped')
        self.assertNotEqual(run('edit',p,'--orientation','up').returncode,0)
        self.assertEqual(run('same',p,self.write('n.json',out.stdout.encode())).returncode,0,'orientation is not in the runtime\'s arguments')
    def test_the_orientation_must_be_its_packs(self):
        listing='bedroom portrait\nfamilyroom portrait\nkitchen landscape\nlegacy portrait'
        self.assertEqual(run('check',self.write('k.json',manifest([],orientation='landscape')),'--orientations',listing).returncode,0)
        out=run('check',self.write('k.json',manifest([])),'--orientations',listing)
        self.assertEqual(out.returncode,1);self.assertIn("not its pack's (landscape)",out.stderr)
        # A pack the list does not name, or no surface: nothing to compare.
        self.assertEqual(run('check',self.write('g.json',manifest([],surface='garage')),'--orientations',listing).returncode,0)
        for bad in ('','kitchen','kitchen up','kitchen portrait\nkitchen portrait','{"event":"runtime_loaded"}'):
            with self.subTest(bad=bad):
                self.assertEqual(run('check',self.write('k.json',manifest([])),'--orientations',bad).returncode,1)
    def test_orientation_of_reads_the_binarys_list(self):
        def of(pack,text):
            return subprocess.run([sys.executable,str(HERE/'unit.py'),'orientation-of',pack],input=text,capture_output=True,text=True,timeout=10)
        self.assertEqual(of('kitchen','bedroom portrait\nkitchen landscape\n').stdout,'landscape\n')
        self.assertEqual(of('garage','bedroom portrait\n').returncode,1)
        self.assertEqual(of('kitchen','Unknown option\n').returncode,1)
    def test_every_pack_manifest_and_example_room_names_a_known_orientation(self):
        packs=HERE.parent/'surfaces'
        for m in sorted(packs.glob('*/manifest.json')):
            self.assertIn(json.loads(m.read_text()).get('orientation','portrait'),unit.ORIENTATIONS,m)
        for r in sorted((HERE.parent/'examples'/'rooms').glob('*.json')):
            pack=json.loads((packs/r.stem/'manifest.json').read_text()).get('orientation','portrait')
            self.assertEqual(unit.parse(r.read_bytes())['orientation'],pack,r)
if __name__=='__main__':unittest.main()
