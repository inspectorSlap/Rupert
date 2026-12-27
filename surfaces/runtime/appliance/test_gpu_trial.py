import json, os, tempfile, unittest
from pathlib import Path
from types import SimpleNamespace
from gpu_trial import Watch, current_phase, finish, is_gpu_fault, parse_kmsg, read_json, safe_restore, save

SHOWN = {'version': 1, 'pid': 5, 'monotonic_ms': 1, 'frames': 10, 'exposed': True}
HIDDEN = {**SHOWN, 'exposed': False}


class PatternTests(unittest.TestCase):
    def test_the_drivers_own_fault_messages_are_recognized(self):
        for line in (
            'msm 1a00000.mdss: [drm:hangcheck_handler] *ERROR* A308: hangcheck detected gpu lockup rb 0!',
            'msm 1a00000.mdss: [drm:hangcheck_handler] *ERROR* A308:     completed fence: 5121; hangcheck',
            'msm 1a00000.mdss: [drm:recover_worker] *ERROR* A308: hangcheck recover!',
            'msm 1a00000.mdss: [drm:recover_worker] *ERROR* A308: offending task: rupert-surface (/opt/rupert-surface/rupert-surface)',
            'adreno 1c00000.gpu: [drm:adreno_idle] *ERROR* A308: timeout waiting to drain ringbuffer 0 rptr/wptr = 0/20',
            'adreno 1c00000.gpu: [drm:msm_gpu_hw_init] *ERROR* gpu hw init failed: -22',
            'adreno 1c00000.gpu: gpu fault ring 0 fence 12 status 00800005',
        ):
            self.assertTrue(is_gpu_fault(line), line)

    def test_ordinary_kernel_lines_are_not(self):
        for line in (
            'adreno 1c00000.gpu: supply vdd not found, using dummy regulator',
            'msm 1a00000.mdss: bound 1c00000.gpu (ops a3xx_ops)',
            'platform 1c00000.gpu: Adreno 308 probed',
            'adreno 1c00000.gpu: loaded GPU firmware a300_pm4.fw',
            'wcn36xx: ERROR Timeout waiting for a response',
            'panel-samsung: panel recover requested',
            'mmc0: Timeout waiting for hardware interrupt.',
            'sm5703-charger: fault cleared',
            'PM: suspend exit',
            '',
        ):
            self.assertFalse(is_gpu_fault(line), line)

    def test_kmsg_records(self):
        self.assertEqual(parse_kmsg('3,812,5590471,-;adreno: gpu hw init failed: -22\n SUBSYSTEM=platform\n'), 'adreno: gpu hw init failed: -22')
        self.assertEqual(len(parse_kmsg('6,1,2,-;' + 'x' * 5000)), 300)
        for bad in ('', 'no separator', '6,1;short head', ';empty head'):
            self.assertIsNone(parse_kmsg(bad))


class WatchTests(unittest.TestCase):
    def test_a_kernel_fault_ends_the_watch_at_once_with_its_context(self):
        watch = Watch()
        self.assertIsNone(watch.step(1, ['PM: suspend entry', 'wlan0: associated'], SHOWN, 'awake'))
        fault = watch.step(2, ['msm: hangcheck detected gpu lockup rb 0!'], SHOWN, 'awake')
        self.assertEqual((fault['kind'], fault['at_s']), ('kernel', 2))
        self.assertEqual(watch.summary()['kernel_context'][-1], 'msm: hangcheck detected gpu lockup rb 0!')
        self.assertIn('PM: suspend entry', watch.summary()['kernel_context'])

    def test_context_is_bounded(self):
        watch = Watch()
        watch.step(1, ['line %d' % n for n in range(500)], SHOWN, 'awake')
        self.assertEqual(len(watch.summary()['kernel_context']), 40)

    def test_awake_and_not_shown_is_a_fault_only_after_it_persists(self):
        watch = Watch(unexposed_seconds=20)
        self.assertIsNone(watch.step(0, [], HIDDEN, 'awake'))
        self.assertIsNone(watch.step(19, [], HIDDEN, 'awake'))
        fault = watch.step(20, [], HIDDEN, 'awake')
        self.assertEqual((fault['kind'], fault['for_s']), ('unexposed', 20))

    def test_a_dark_panel_that_is_meant_to_be_dark_is_not_a_fault(self):
        watch = Watch(unexposed_seconds=20)
        for second in range(0, 600, 5):
            self.assertIsNone(watch.step(second, [], HIDDEN, 'off'))
            self.assertIsNone(watch.step(second, [], HIDDEN, 'dim'))

    def test_waking_gets_the_full_grace_and_being_shown_resets_it(self):
        watch = Watch(unexposed_seconds=20)
        watch.step(0, [], HIDDEN, 'off')
        self.assertIsNone(watch.step(100, [], HIDDEN, 'awake'))      # the clock starts at the wake
        self.assertIsNone(watch.step(115, [], HIDDEN, 'awake'))
        self.assertIsNone(watch.step(116, [], SHOWN, 'awake'))       # shown again
        self.assertIsNone(watch.step(130, [], HIDDEN, 'awake'))      # a new interval
        self.assertIsNone(watch.step(149, [], HIDDEN, 'awake'))
        self.assertIsNotNone(watch.step(150, [], HIDDEN, 'awake'))

    def test_missing_or_unknown_inputs_prove_nothing(self):
        watch = Watch(unexposed_seconds=5)
        for second in range(0, 100, 5):
            self.assertIsNone(watch.step(second, [], None, 'awake'))        # no heartbeat
            self.assertIsNone(watch.step(second, [], HIDDEN, None))         # phase unknown
            self.assertIsNone(watch.step(second, [], {'exposed': 'no'}, 'awake'))
            self.assertIsNone(watch.step(second, [], [1, 2], 'awake'))

    def test_cycles_and_frames_are_counted_for_the_report(self):
        watch = Watch()
        script = [('awake', 10), ('dim', 12), ('off', 12), ('awake', 30), ('dim', 31), ('awake', 40), ('off', 40), ('awake', 55)]
        for second, (phase, frames) in enumerate(script):
            watch.step(second, [], {**SHOWN, 'frames': frames}, phase)
        summary = watch.summary()
        self.assertEqual(summary['cycles'], 2)             # dim alone is not a cycle
        self.assertEqual(summary['frames_advanced'], 45)
        self.assertEqual([phase for _, phase in summary['transitions']], [p for p, _ in script])

    def test_phase_needs_a_fresh_valid_state_file(self):
        self.assertEqual(current_phase({'version': 1, 'phase': 'off', 'monotonic_ms': 5000}, 9000), 'off')
        for state, now in (({'version': 1, 'phase': 'off', 'monotonic_ms': 5000}, 20000),     # stale
                           ({'version': 1, 'phase': 'off', 'monotonic_ms': 9000}, 5000),      # from the future
                           ({'version': 2, 'phase': 'off', 'monotonic_ms': 5000}, 5000),
                           ({'version': 1, 'phase': 'sleeping', 'monotonic_ms': 5000}, 5000),
                           ({'version': 1, 'phase': 'off', 'monotonic_ms': '5000'}, 5000),
                           (None, 5000), ({}, 5000)):
            self.assertIsNone(current_phase(state, now), state)


class FileTests(unittest.TestCase):
    def test_reading_never_follows_a_link_or_trusts_a_large_or_odd_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'good').write_text('{"exposed": false}')
            self.assertEqual(read_json(root / 'good'), {'exposed': False})
            (root / 'link').symlink_to(root / 'good')
            self.assertIsNone(read_json(root / 'link'))
            (root / 'big').write_text('{"a": "%s"}' % ('x' * 5000))
            self.assertIsNone(read_json(root / 'big'))
            (root / 'list').write_text('[1]')
            self.assertIsNone(read_json(root / 'list'))
            self.assertIsNone(read_json(root / 'missing'))
            os.mkfifo(root / 'pipe')
            self.assertIsNone(read_json(root / 'pipe'))

    def test_a_result_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'gpu-trial-a.json'
            save(path, {'outcome': 'running'})
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                save(path, {'outcome': 'running'})

    def test_restore_script_must_be_private_and_root_owned(self):
        with tempfile.TemporaryDirectory() as tmp:
            script = Path(tmp) / 'restore.sh'
            script.write_text('true\n')
            script.chmod(0o700)
            self.assertFalse(safe_restore(script))          # not under /var/lib, not root's


class FinishTests(unittest.TestCase):
    def finish(self, fault, restore, reboot, restore_code=0):
        calls = []
        def run(command, timeout):
            calls.append(command)
            return SimpleNamespace(returncode=restore_code)
        saved = []
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'gpu-trial-t.json'
            save(path, {'outcome': 'running'})
            watch = Watch()
            watch.step(1, ['context line'], SHOWN, 'awake')
            result = finish(path, watch, 'fault' if fault else 'completed', fault, restore, reboot,
                            run=run, coredump=lambda target: saved.append(target) or True)
            on_disk = json.loads(path.read_text())
        return calls, result, on_disk, saved

    def test_a_clean_run_records_and_does_nothing_else(self):
        calls, result, on_disk, saved = self.finish(None, '/var/lib/x/restore.sh', True)
        self.assertEqual(calls, [])
        self.assertEqual(saved, [])
        self.assertEqual(on_disk['outcome'], 'completed')
        self.assertIsNone(on_disk['fault'])

    def test_a_kernel_fault_is_recorded_then_restored_then_rebooted_in_that_order(self):
        fault = {'kind': 'kernel', 'at_s': 4, 'line': 'gpu hw init failed: -22'}
        calls, result, on_disk, saved = self.finish(fault, '/var/lib/x/restore.sh', True)
        self.assertEqual(calls, [['/bin/sh', '/var/lib/x/restore.sh'], ['systemctl', 'reboot']])
        self.assertEqual(len(saved), 1)
        self.assertEqual(on_disk['actions'], [{'restore': 0}, {'reboot': 'requested'}])
        self.assertEqual(on_disk['fault'], fault)
        self.assertTrue(on_disk['coredump_saved'])

    def test_a_failed_restore_is_visible_and_the_reboot_still_happens(self):
        fault = {'kind': 'unexposed', 'at_s': 90, 'for_s': 20}
        calls, result, on_disk, saved = self.finish(fault, '/var/lib/x/restore.sh', True, restore_code=3)
        self.assertEqual(on_disk['actions'][0], {'restore': 3})
        self.assertEqual(calls[-1], ['systemctl', 'reboot'])
        self.assertEqual(saved, [])                          # no kernel fault, no crash state to keep

    def test_without_the_options_a_fault_is_only_recorded(self):
        calls, result, on_disk, saved = self.finish({'kind': 'unexposed', 'at_s': 90, 'for_s': 20}, None, False)
        self.assertEqual(calls, [])
        self.assertEqual(on_disk['outcome'], 'fault')


if __name__ == '__main__':
    unittest.main()
