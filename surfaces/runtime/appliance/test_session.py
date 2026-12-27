"""The session script's local configuration. Runs the real script with /etc/rupert-surface
pointed at a temporary directory and systemd-cat replaced by a recorder."""
import itertools,json,os,stat,subprocess,sys,tempfile,unittest
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import unit as unitpy
class SessionTests(unittest.TestCase):
    # An accepted manifest is handed to the runtime too, ahead of the flags made from it.
    UNIT=' --unit=/etc/rupert-surface/unit.json'
    BASE='/opt/rupert-surface/rupert-surface --interface /etc/rupert-surface/startup.json --prefer-cache --cache /var/lib/rupert-surface/interface.json --transport-config /etc/rupert-surface/client.json --heartbeat /run/rupert-surface/heartbeat.json'
    def run_session(self,surface=None,render=None,tv=None,lightgroups=None,roomlights=None,doorbell=None,unit=None,owned=True,writable=('run','tmp')):
        """Returns (the command handed to the compositor, the Qt Quick backend in its environment).
        unit is the bytes of unit.json; owned makes unit.py treat this test's user as root.
        The compositor configuration the session wrote is left in self.ini (path, text);
        writable names the directories it may write it to: 'run' (/run/rupert-surface) and
        'tmp' (TMPDIR)."""
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for d in ('run','tmp'):
                # Not writable: a plain file where the directory would be, so nothing can be made
                # inside it even when the tests run as root (the bundle's build container).
                if d in writable:(root/d).mkdir()
                else:(root/d).write_bytes(b'')
            for name,content in (('surface',surface),('render',render),('tv',tv),('lightgroups',lightgroups),('roomlights',roomlights),('doorbell',doorbell),('unit.json',unit)):
                if content is not None:(root/name).write_bytes(content)
            if unit is not None:(root/'unit.json').chmod(0o644)
            script=(HERE/'session.sh').read_text()
            for name in ('surface','render','tv','lightgroups','roomlights','doorbell'):
                self.assertEqual(script.count(f'/etc/rupert-surface/{name})'),1)
                script=script.replace(f'/etc/rupert-surface/{name})',f'{root}/{name})')
            self.assertEqual(script.count('/etc/rupert-surface/unit.json'),4)
            self.assertEqual(script.count('/opt/rupert-surface/unit.py'),1)
            script=script.replace('/etc/rupert-surface/unit.json',f'{root}/unit.json').replace('/opt/rupert-surface/unit.py',f'{root}/unit.py')
            self.assertEqual(script.count('\nini=/run/rupert-surface/phoc.ini\n'),1)
            script=script.replace('\nini=/run/rupert-surface/phoc.ini\n',f'\nini={root}/run/phoc.ini\n')
            helper=(HERE/'unit.py').read_text()
            self.assertEqual(helper.count('\nOWNER = 0 '),1)
            # Owned: this test's user stands for root. Not owned: someone else does, so the case
            # holds when the tests themselves run as root (the bundle's build container).
            helper=helper.replace('\nOWNER = 0 ',f'\nOWNER = {os.getuid() if owned else os.getuid()+1} ')
            (root/'unit.py').write_text(helper)
            (root/'session.sh').write_text(script)
            recorder=root/'systemd-cat'
            recorder.write_text('#!/bin/sh\nprintf "backend=%s rhi=%s platform=%s\\n" "${QT_QUICK_BACKEND-}" "${QSG_RHI_BACKEND-}" "${QT_QPA_PLATFORM-}"\nfor a in "$@"; do printf "%s\\n" "$a"; done\n')
            recorder.chmod(recorder.stat().st_mode|stat.S_IXUSR)
            out=subprocess.run(['/bin/sh',str(root/'session.sh')],env={'PATH':f'{root}:/usr/bin:/bin','TMPDIR':str(root/'tmp')},capture_output=True,text=True,timeout=10)
            self.assertEqual(out.returncode,0,out.stderr)
            lines=out.stdout.splitlines()
            env,args=lines[0],lines[1:]
            self.assertEqual(args[:7],['-t','rupert-surface-session','dbus-run-session','--','phoc','--no-xwayland','-C'])
            ini=args[7]
            self.ini=(ini,Path(ini).read_text() if ini.startswith(str(root)) else None)
            self.stderr=out.stderr
            if ini.startswith(str(root)):
                self.assertEqual(sorted(p.name for p in Path(ini).parent.iterdir()),[Path(ini).name],'only the file, no .next left')
                self.assertEqual(Path(ini).stat().st_mode&0o777,0o600)
            self.assertEqual(args[8],'-E');self.assertEqual(len(args),10)
            self.assertTrue(env.endswith(' rhi=opengl platform=wayland'),env)
            # The manifest handed to the runtime is shown at its path on a tablet.
            return args[9].replace(f' --unit={root}/unit.json ',' --unit=/etc/rupert-surface/unit.json ').replace(f' --unit={root}/unit.json',' --unit=/etc/rupert-surface/unit.json'),env.split()[0].split('=',1)[1]
    def test_no_configuration_is_the_command_and_environment_that_shipped_before(self):
        self.assertEqual(self.run_session(),(self.BASE,''))
    # ---- the screen's orientation: a fixed transform for the panel at every start
    def portrait(self,transform='normal'):
        return ('# Written by /opt/rupert-surface/session.sh at every start: the panel is held at one\n'
                "# orientation, the unit manifest's (portrait unless its pack says otherwise).\n"
                f'[output:DSI-1]\nrotate = {transform}\ndrm-panel-orientation = false\n')
    def test_every_start_holds_the_panel_portrait_whatever_else_is_configured(self):
        for case in ({},{'surface':b'kitchen\n'},{'unit':self.manifest(['tv'])},{'unit':self.manifest(['tv'],orientation='portrait')},
                     {'unit':b'{'},{'unit':self.manifest(['tv'],orientation='sideways')},{'unit':self.manifest(['tv'],orientation=270)}):
            with self.subTest(case=case):
                self.run_session(**case)
                self.assertTrue(self.ini[0].endswith('/run/phoc.ini'),self.ini)
                self.assertEqual(self.ini[1],self.portrait())
    def test_a_packs_other_orientation_is_its_fixed_transform(self):
        for orientation,transform in (('landscape','90'),('portrait-flipped','180'),('landscape-flipped','270')):
            with self.subTest(orientation=orientation):
                self.assertEqual(self.run_session(unit=self.manifest(['tv'],orientation=orientation)),(self.BASE+self.UNIT+' --surface kitchen --tv','software'))
                self.assertEqual(self.ini[1],self.portrait(transform))
        # Not owned by root: refused, the words are read, and the panel is portrait.
        self.run_session(unit=self.manifest([],orientation='landscape'),owned=False)
        self.assertEqual(self.ini[1],self.portrait())
    def test_a_previous_files_are_replaced_not_followed(self):
        # Each start writes afresh; the file a previous start (or anything else) left is not read.
        self.run_session(unit=self.manifest([],orientation='landscape'))
        self.assertIn('rotate = 90\n',self.ini[1])
        self.run_session(unit=self.manifest([]))
        self.assertIn('rotate = normal\n',self.ini[1])
    def test_without_the_run_directory_the_file_goes_to_tmpdir_and_without_either_to_the_stock_file(self):
        self.run_session(unit=self.manifest([],orientation='landscape'),writable=('tmp',))
        self.assertIn('/tmp/rupert-surface-phoc.',self.ini[0]);self.assertEqual(self.ini[1],self.portrait('90'))
        self.assertEqual(self.run_session(b'bedroom\n',writable=()),(self.BASE+' --surface bedroom',''))
        self.assertEqual(self.ini[0],'/usr/share/phosh/phoc.ini')
        self.assertIn('cannot write the output configuration',self.stderr)
    def test_a_plain_name_is_passed_through(self):
        self.assertEqual(self.run_session(b'bedroom\n')[0],self.BASE+' --surface bedroom')
        self.assertEqual(self.run_session(b'kitchen')[0],self.BASE+' --surface kitchen')
    def test_anything_else_is_ignored_not_passed_to_the_shell(self):
        for bad in (b'',b'\n',b'bed room\n',b'bedroom; reboot\n',b'$(reboot)\n',b'`id`\n',b'bedroom --windowed\n',b'../x\n',
                    b'Bedroom\n',b'bedroom2\n',b'bed-room\n',b'a'*33+b'\n',b'a'*400,b'bedroom\x00x\n',b'--surface\n',b"x' y\n",
                    b'bedroom\nkitchen\n',b'bedroom\n\n',b'\nbedroom\n',b'bedroom\r\n',b'bedroom '):
            self.assertEqual(self.run_session(bad)[0],self.BASE,bad)
        self.assertEqual(self.run_session(b'a'*32+b'\n')[0],self.BASE+' --surface '+'a'*32)
    def test_only_the_exact_word_selects_the_software_renderer(self):
        self.assertEqual(self.run_session(b'bedroom\n',b'software\n'),(self.BASE+' --surface bedroom','software'))
        self.assertEqual(self.run_session(None,b'software'),(self.BASE,'software'))
        for other in (b'opengl\n',b'Software\n',b'software \n',b'software\nx\n',b'softwarex\n',b'vulkan\n',b'',b'software; reboot\n',b'$(reboot)\n'):
            self.assertEqual(self.run_session(b'bedroom\n',other),(self.BASE+' --surface bedroom',''),other)
    def test_only_the_exact_word_advertises_tv(self):
        self.assertEqual(self.run_session(b'bedroom\n',b'software\n',b'enabled\n'),(self.BASE+' --surface bedroom --tv','software'))
        self.assertEqual(self.run_session(None,None,b'enabled')[0],self.BASE+' --tv')
        for other in (b'',b'yes\n',b'Enabled\n',b'enabled \n',b'enabled\nx\n',b'enabledx\n',b'disabled\n',b'enabled; reboot\n',b'--tv\n',b'$(reboot)\n'):
            self.assertEqual(self.run_session(b'bedroom\n',b'software\n',other),(self.BASE+' --surface bedroom','software'),other)
    def test_only_the_exact_word_advertises_room_controls(self):
        self.assertEqual(self.run_session(b'bedroom\n',b'software\n',b'enabled\n',b'enabled\n')[0],self.BASE+' --surface bedroom --tv --light-groups')
        self.assertEqual(self.run_session(None,None,None,b'enabled')[0],self.BASE+' --light-groups')
        for other in (b'',b'yes\n',b'enabled \n',b'enabled\nx\n',b'Enabled\n',b'--light-groups\n',b'enabled; reboot\n'):
            self.assertEqual(self.run_session(b'bedroom\n',None,None,other)[0],self.BASE+' --surface bedroom',other)
    def test_only_the_exact_word_advertises_the_doorbell_and_it_comes_last(self):
        self.assertEqual(self.run_session(b'kitchen\n',None,b'enabled\n',None,b'enabled\n',b'enabled\n')[0],self.BASE+' --surface kitchen --tv --room-lights --doorbell')
        self.assertEqual(self.run_session(None,None,None,None,None,b'enabled')[0],self.BASE+' --doorbell')
        for other in (b'',b'yes\n',b'enabled \n',b'enabled\nx\n',b'Enabled\n',b'--doorbell\n',b'enabled; reboot\n',b'$(reboot)\n'):
            self.assertEqual(self.run_session(b'kitchen\n',None,None,None,b'enabled\n',other)[0],self.BASE+' --surface kitchen --room-lights',other)
    def test_the_word_call_adds_the_doorbell_call_after_the_doorbell(self):
        self.assertEqual(self.run_session(b'kitchen\n',None,b'enabled\n',None,b'enabled\n',b'call\n')[0],self.BASE+' --surface kitchen --tv --room-lights --doorbell --doorbell-call')
        self.assertEqual(self.run_session(None,None,None,None,None,b'call')[0],self.BASE+' --doorbell --doorbell-call')
        for other in (b'calls\n',b'call \n',b'Call\n',b'enabled call\n',b'call\nenabled\n',b'--doorbell-call\n'):
            self.assertEqual(self.run_session(None,None,None,None,None,other)[0],self.BASE,other)
    # ---- the unit manifest
    def manifest(self,features,surface='kitchen',render='software',**extra):
        m={'version':1,'render':render,'features':features,**extra}
        if surface is not None:m['surface']=surface
        return json.dumps(m).encode()
    def test_the_manifest_alone_decides_when_it_is_valid(self):
        # The words say something else; the manifest wins.
        self.assertEqual(self.run_session(b'bedroom\n',None,b'enabled\n',b'enabled\n',None,None,unit=self.manifest(['doorbell','room-lights','tv','doorbell-call'])),
                         (self.BASE+self.UNIT+' --surface kitchen --tv --room-lights --doorbell --doorbell-call','software'))
        self.assertEqual(self.run_session(unit=self.manifest([],surface=None,render='opengl')),(self.BASE+self.UNIT,''))
        self.assertEqual(self.run_session(unit=self.manifest(['light-groups'],surface='bedroom')),(self.BASE+self.UNIT+' --surface bedroom --light-groups','software'))
    def test_an_unknown_feature_is_left_out_and_the_rest_kept(self):
        self.assertEqual(self.run_session(unit=self.manifest(['tv','garage-door','room-lights'])),(self.BASE+self.UNIT+' --surface kitchen --tv --room-lights','software'))
        # The call means nothing without the doorbell.
        self.assertEqual(self.run_session(unit=self.manifest(['doorbell-call'])),(self.BASE+self.UNIT+' --surface kitchen','software'))
        # Typing into the TV means nothing without the TV; with it, its flag comes last.
        self.assertEqual(self.run_session(unit=self.manifest(['tv-text'])),(self.BASE+self.UNIT+' --surface kitchen','software'))
        self.assertEqual(self.run_session(unit=self.manifest(['tv-text','doorbell','tv','doorbell-call'])),
                         (self.BASE+self.UNIT+' --surface kitchen --tv --doorbell --doorbell-call --tv-text','software'))
    def test_a_refused_manifest_falls_back_to_the_words(self):
        words=(b'bedroom\n',b'software\n',b'enabled\n',b'enabled\n',None,None)
        expected=(self.BASE+' --surface bedroom --tv --light-groups','software')
        for bad in (b'',b'{',b'[]',b'{"version":1}',self.manifest(['tv'],version=2),self.manifest(['tv'],render='vulkan'),
                    self.manifest(['tv'],surface='Kitchen'),self.manifest(['tv'],surface='kitchen; reboot'),self.manifest(['tv','tv']),
                    self.manifest(['--tv']),self.manifest(['tv; reboot']),self.manifest('tv'),self.manifest(['tv'],extra=1),
                    b'{"version":1,"version":1,"render":"software","features":[]}',b'{"version":true,"render":"software","features":[]}',
                    self.manifest(['tv'])+b' '*4096):
            self.assertEqual(self.run_session(*words,unit=bad),expected,bad)
        # Not owned by root (this test's user is not root): refused, words read.
        self.assertEqual(self.run_session(*words,unit=self.manifest(['room-lights']),owned=False),expected)
    def test_every_live_unit_is_the_same_from_its_manifest_as_from_its_words(self):
        """The migration guarantee: unit.py from-words gives a manifest that session.sh turns into
        exactly the command and environment the words gave. The live tablets first, then a
        spread of other combinations, malformed words included."""
        live=[(b'bedroom\n',b'software\n',b'enabled\n',b'enabled\n',None,None),      # bedroom, T380 unit A
              (b'familyroom\n',b'software\n',b'enabled\n',b'enabled\n',None,None),   # family room, T380 unit B
              (b'familyroom\n',b'software\n',b'enabled\n',None,None,None),           # (if it has no lightgroups word)
              (b'kitchen\n',b'software\n',b'enabled\n',None,b'enabled\n',b'call\n')]  # kitchen, SM-T385
        choices=[(None,b'bedroom\n',b'kitchen',b'Bedroom\n'),(None,b'software\n',b'opengl\n',b'software \n'),(None,b'enabled\n',b'yes\n'),
                 (None,b'enabled\n',b'enabled\nx\n'),(None,b'enabled\n'),(None,b'enabled\n',b'call\n',b'calls\n')]
        spread=list(itertools.product(*choices))[::41]
        for words in live+spread:
            with self.subTest(words=words):
                with tempfile.TemporaryDirectory() as tmp:
                    for name,content in zip(('surface','render','tv','lightgroups','roomlights','doorbell'),words):
                        if content is not None:(Path(tmp)/name).write_bytes(content)
                    manifest=unitpy.dump(unitpy.from_words(tmp)).encode()
                from_words=self.run_session(*words)
                # The same, with the manifest handed to the runtime as well: the flags made from
                # it are exactly the words' (an older runtime uses only them).
                with_unit=(from_words[0].replace(self.BASE,self.BASE+self.UNIT,1),from_words[1])
                self.assertEqual(self.run_session(*words,unit=manifest),with_unit)
                # And with the words gone, the manifest alone still gives the same.
                self.assertEqual(self.run_session(unit=manifest),with_unit)
    def test_a_refused_manifest_is_not_handed_to_the_runtime(self):
        for bad in (b'{',self.manifest(['tv'],version=2)):
            self.assertNotIn('--unit',self.run_session(b'bedroom\n',unit=bad)[0])
        self.assertNotIn('--unit',self.run_session(b'bedroom\n',unit=self.manifest(['tv']),owned=False)[0])
        self.assertNotIn('--unit',self.run_session(b'bedroom\n')[0])
    def test_the_manifest_is_one_argument_an_older_runtime_drops_whole(self):
        command=self.run_session(unit=self.manifest(['tv']))[0]
        self.assertIn(' --unit=/etc/rupert-surface/unit.json ',command)
        self.assertNotIn(' --unit /etc',command)
if __name__=='__main__':unittest.main()
