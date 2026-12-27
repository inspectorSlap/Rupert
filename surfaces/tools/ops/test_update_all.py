import importlib.util, os, tempfile, unittest
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location('update_all', Path(__file__).with_name('update-all.py'))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

WIFI = tool.hashlib.sha256(tool.WIFI_FILE.read_bytes()).hexdigest()
NEW = dict({f: format(i + 1, '064x') for i, f in enumerate(tool.FILES)}, **{tool.WIFI: WIFI})
OLD = dict({f: format(i + 99, '064x') for i, f in enumerate(tool.FILES)}, **{tool.WIFI: WIFI})


class House:
    """A Pi and tablets; `broken` is what goes wrong, `calls` what was done."""
    def __init__(self, files, pi=True, offline=(), broken=None):
        self.files, self.pi, self.offline, self.broken, self.calls = dict(files), pi, set(offline), broken, []
        self.comms = self.recipes = pi

    def run(self, args, stdin=None, timeout=0):
        a = [str(x) for x in args]
        if a[-1] == '--list':
            return 0, ''.join('%s\tSM\troom\tfile\n%s-usb\tSM\troom\tfixed\n' % (u, u) for u in self.files)
        if 'refresh-pi-gateway.sh' in a[1]:
            if a[-1] == '--check':
                return (0, 'the Pi runs it') if self.pi else (1, 'different from REV: lighting.py')
            self.calls.append('pi')
            if self.broken == 'pi':
                return 1, 'NOT KEPT. it did not stay up'
            self.pi = True
            return 0, 'KEPT. Every watched gateway stayed up'
        if 'refresh-pi-comms.sh' in a[1]:
            if a[-1] == '--check':
                return (0, 'the Pi runs it') if self.comms else (1, 'different from REV: the messages service')
            self.calls.append('comms')
            self.comms = True
            return 0, 'KEPT. running'
        if 'refresh-pi-recipes.sh' in a[1]:
            if a[-1] == '--check':
                return (0, 'the Pi runs it') if self.recipes else (1, 'different from REV: the recipe service')
            self.calls.append('recipes')
            self.recipes = True
            return 0, 'KEPT. running'
        if 'make-stdin-installer.py' in a[1]:
            return 0, 'INSTALL'
        unit = a[-1]
        if stdin == b'INSTALL':
            self.calls.append(unit)
            if self.broken == unit:
                return 1, 'upgrade=failed'
            self.files[unit] = NEW
            return 0, 'upgrade=ok\naccepted: rollback disarmed'
        if stdin == tool.WIFI_SCRIPT.read_bytes():
            self.calls.append(unit + ' wifi')
            self.files[unit] = dict(self.files[unit], **{tool.WIFI: WIFI})
            return 0, 'file=written'
        phase = 'offline' if unit in self.offline else 'synchronized'
        return 0, ''.join('%s  %s\n' % (h, f) for f, h in self.files[unit].items()) + '{"event":"connection_phase","phase":"%s"}\n' % phase


class UpdateAll(unittest.TestCase):
    def fleet(self, house):
        d = Path(tempfile.mkdtemp()) / 'bundle-abc1234'
        (d / 'tablet').mkdir(parents=True)
        (d / 'tablet/SHA256SUMS').write_text(''.join('%s  %s\n' % (h, f) for f, h in NEW.items()))
        self.said = []
        return tool.Fleet(d, run=house.run, sleep=lambda s: None, say=self.said.append)

    def test_everything_goes_the_pi_first_and_each_tablet_once(self):
        house = House({'a': OLD, 'b': OLD, 'c': NEW}, pi=False)
        self.assertEqual(self.fleet(house).update(), 0)
        self.assertEqual(house.calls, [name.split()[-1] for name, _ in tool.PI] + ['a', 'b'])
        self.assertIn('everything is on abc1234, together', self.said)

    def test_a_house_without_the_messages_is_not_given_them(self):
        house = House({'a': NEW}, pi=False)
        with mock.patch.dict(os.environ, RUPERT_PI_RUNS='gateway recipes'):
            self.assertEqual(self.fleet(house).update(), 0)
        self.assertEqual(house.calls, ['pi', 'recipes'])
        for wrong in ('recipes', 'gateway doors') + (() if any(n == 'pi comms' for n, _ in tool.PI) else ('gateway comms',)):
            with mock.patch.dict(os.environ, RUPERT_PI_RUNS=wrong), self.assertRaises(SystemExit):
                self.fleet(house)

    def test_the_check_names_what_drifted_and_changes_nothing(self):
        house = House({'a': NEW, 'b': dict(NEW, **{'power.py': OLD['power.py']})}, pi=False, offline={'a'})
        self.assertEqual(self.fleet(house).check(), 1)
        self.assertEqual(house.calls, [])
        said = '\n'.join(self.said)
        self.assertIn('lighting.py', said); self.assertIn('b          DIFFERENT: power.py', said)
        self.assertIn('a          DIFFERENT: not connected', said); self.assertEqual(self.said[-1], 'NOT together')
        self.assertEqual(self.fleet(House({'a': NEW, 'b': NEW})).check(), 0)

    def test_the_wifi_setting_goes_to_every_tablet_too(self):
        without = {f: h for f, h in NEW.items() if f != tool.WIFI}
        house = House({'a': without, 'b': NEW})
        self.assertEqual(self.fleet(house).check(), 1); self.assertIn('a          DIFFERENT: without the Wi-Fi setting', self.said)
        self.assertEqual(self.fleet(house).update(), 0); self.assertEqual(house.calls, ['a wifi'])
        house = House({'a': {f: h for f, h in OLD.items() if f != tool.WIFI}})
        house.files['a'] = dict(house.files['a'])
        self.assertEqual(self.fleet(house).update(), 0); self.assertEqual(house.calls, ['a wifi', 'a'])

    def test_it_stops_at_the_first_thing_that_does_not_work(self):
        house = House({'a': OLD, 'b': OLD}, pi=False, broken='pi')
        self.assertEqual(self.fleet(house).update(), 1); self.assertEqual(house.calls, ['pi'])
        house = House({'a': OLD, 'b': OLD}, broken='a')
        self.assertEqual(self.fleet(house).update(), 1); self.assertEqual(house.calls, ['a'])
        # Installed, but it does not find its gateway again: the next tablet is not touched.
        house = House({'a': OLD, 'b': OLD}, offline={'a'})
        self.assertEqual(self.fleet(house).update(), 1); self.assertEqual(house.calls, ['a'])
        self.assertIn('not connected', self.said[-1])


if __name__ == '__main__':
    unittest.main()
