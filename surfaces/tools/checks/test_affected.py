import contextlib, io, pathlib, subprocess, sys, tarfile, tempfile, unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import affected
import side_by_side

ROOM, REFRESH = 'shell:gateway/test_install_room_instance.sh', 'shell:gateway/home-assistant/test_refresh_gateway.sh'
TABLET, NEW = 'shell:runtime/appliance/test_set_unit.sh', 'shell:pi/bootstrap/test_new.sh'
SUITES = ['python:gateway', 'ctest', 'ctest:screens', 'ha', ROOM, REFRESH, TABLET]


class AffectedTest(unittest.TestCase):
    def runs(self, *paths, suites=SUITES):
        out = affected.leave_out(list(paths), suites)
        return [s for s in suites if s not in out]

    def test_what_a_change_runs(self):
        for paths, run in (
            (['docs/deployment.md', 'sensors/presence/case/case.py', 'report.html', 'AGENTS.md', 'gateway/README.md'], []),
            (['tools/ops/check.py', 'pi/bootstrap/setup.sh', 'tools/checks/private-data-allow.json', 'tools/look.sh'], []),
            (['runtime/surfaces/kitchen/Surface.qml'], ['ctest', 'ctest:screens']),
            (['runtime/transport.cpp', 'runtime/tests/tst_kitchen.qml'], ['ctest', 'ctest:screens']),
            (['runtime/appliance/set-unit.sh'], [TABLET]),
            (['runtime/appliance/unit.py'], ['ctest', 'ctest:screens', TABLET]),
            (['gateway/tv.py'], ['python:gateway', 'ctest', 'ha', ROOM, REFRESH]),
            (['gateway/test_tv.py', 'gateway/test-fixtures/a.json'], ['python:gateway', 'ctest', 'ha']),
            (['gateway/install_room_instance.sh'], ['python:gateway', 'ctest', 'ha', ROOM, REFRESH]),
            (['gateway/home-assistant/refresh_gateway.sh'], ['python:gateway', 'ctest', 'ha', REFRESH]),
            (['comms/hub.py'], ['python:gateway', 'ctest', 'ha']),
            (['tools/codegen/generate.py'], ['ctest']),
            (['protocol/schemas/constants.json'], [s for s in SUITES if s != TABLET]),
        ):
            self.assertEqual(self.runs(*paths), run, paths)

    def test_two_changes_run_what_either_would(self):
        self.assertEqual(self.runs('runtime/appliance/set-unit.sh', 'runtime/Main.qml', 'docs/a.md'), ['ctest', 'ctest:screens', TABLET])

    def test_a_path_nobody_named_runs_everything(self):
        for path in ('.github/workflows/test.yml', 'tools/test-all.sh', 'tools/docker/test-all.Dockerfile', 'tools/checks/affected.py', 'Makefile',
                     'sensors.py', 'docs', 'new-place/a.py', 'tools/new.py', '.gitignore'):
            self.assertEqual(self.runs('docs/deployment.md', path), SUITES, path)

    def test_not_knowing_runs_everything(self):
        self.assertEqual(affected.leave_out(None, SUITES), [])
        self.assertEqual(affected.leave_out([], SUITES), [])

    def test_a_sandbox_with_no_rule_always_runs(self):
        self.assertEqual(self.runs('docs/deployment.md', suites=[NEW]), [NEW])

    def test_the_jobs_outputs(self):
        self.assertEqual(affected.outputs(['runtime/Main.qml'], SUITES),
                         ['leave_out=' + ' '.join(['python:gateway', 'ha', ROOM, REFRESH, TABLET]), 'shell=no', 'ctest=yes', 'ha=no'])
        self.assertEqual(affected.outputs(None, SUITES), ['leave_out=', 'shell=yes', 'ctest=yes', 'ha=yes'])

    def test_every_link_in_the_gateway_leads_where_its_rules_look(self):
        repo = HERE.parents[1]
        for line in subprocess.run(['git', 'ls-files', '-s'], cwd=repo, check=True, capture_output=True, text=True).stdout.splitlines():
            mode, path = line.split()[0], line.split('\t')[1]
            if mode != '120000':
                continue
            target = str((repo / path).resolve().relative_to(repo.resolve()))
            for suite in affected.slow_suites(repo):
                if affected.reads(suite, path):
                    self.assertTrue(affected.reads(suite, target), '%s reads %s, a link to %s' % (suite, path, target))

    def test_a_file_moved_out_of_the_runtime_counts(self):
        with tempfile.TemporaryDirectory() as d:
            def git(*a):
                return subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', *a], cwd=d, check=True, capture_output=True, text=True).stdout.strip()
            git('init', '-q')
            for place in ('runtime', 'docs'):
                (pathlib.Path(d) / place).mkdir()
            (pathlib.Path(d) / 'runtime/a.txt').write_text('a long enough line to be found again\n' * 20)
            (pathlib.Path(d) / 'docs/b.txt').write_text('b\n')
            git('add', '-A'); git('commit', '-qm', 'one'); base = git('rev-parse', 'HEAD')
            git('mv', 'runtime/a.txt', 'docs/a.txt'); git('commit', '-qm', 'two')
            self.assertEqual(sorted(affected.changed(base, d)), ['docs/a.txt', 'runtime/a.txt'])
            self.assertIsNone(affected.changed('0' * 40, d))

    def test_a_container_is_given_only_what_its_rule_names(self):
        with tempfile.TemporaryDirectory() as d:
            d = pathlib.Path(d)
            with tarfile.open(d / 'all.tar', 'w') as tar:
                for name in ('gateway/server.py', 'gateway/test_tv.py', 'gateway/README.md', 'gateway/home-assistant/refresh_gateway.sh',
                             'runtime/Main.qml', 'runtime/appliance/set-unit.sh', 'pi/a.sh'):
                    member = tarfile.TarInfo(name); member.size = len(name); member.mode = 0o640
                    tar.addfile(member, io.BytesIO(name.encode()))
                link = tarfile.TarInfo('gateway/link.py'); link.type = tarfile.SYMTYPE; link.linkname = '../protocol/x.py'; tar.addfile(link)

            def given(suite):
                affected.cut(suite, d / 'all.tar', d / 'part.tar')
                with tarfile.open(d / 'part.tar') as tar:
                    self.assertTrue(all(m.issym() or tar.extractfile(m).read().decode() == m.name and m.mode == 0o640 for m in tar))
                    return sorted(tar.getnames())
            self.assertEqual(given(TABLET), ['runtime/appliance/set-unit.sh'])
            self.assertEqual(given(ROOM), ['gateway/link.py', 'gateway/server.py'])
            self.assertEqual(given(REFRESH), ['gateway/home-assistant/refresh_gateway.sh', 'gateway/link.py', 'gateway/server.py'])
            self.assertEqual(len(given(NEW)), 8)


class SideBySideTest(unittest.TestCase):
    def run_files(self, **files):
        with tempfile.TemporaryDirectory() as d:
            for name, body in files.items():
                (pathlib.Path(d) / (name + '.py')).write_text('import unittest\nclass T(unittest.TestCase):\n' + body)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = side_by_side.main([d])
        return code, out.getvalue()

    def test_it_counts_every_files_tests_as_one_run(self):
        code, said = self.run_files(test_a='    def test_1(self): pass\n    def test_2(self): self.skipTest("no")\n', test_b='    def test_3(self): pass\n')
        self.assertEqual(code, 0)
        self.assertRegex(said, r'\nRan 3 tests in [0-9.]+s\n\nOK \(skipped=1\)\n$')

    def test_one_bad_file_fails_the_run_and_is_named(self):
        good = '    def test_1(self): pass\n'
        for bad in ('    def test_2(self): self.fail()\n', '    pass\nraise SystemExit(0)\n', '    pass\n', '    def broken(\n'):
            code, said = self.run_files(test_a=good, test_b=bad)
            self.assertEqual(code, 1, bad)
            self.assertIn('failed files: test_b\n', said)
            self.assertRegex(said, r'\nFAILED \([a-z]+=1[^)]*\)\n$|\nFAILED\n$')

    def test_no_files_is_not_a_pass(self):
        with self.assertRaises(SystemExit) as stop:
            self.run_files()
        self.assertTrue(stop.exception.code)


if __name__ == '__main__':
    unittest.main()
