from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import start_on_boot as boot

DIGEST = 'ghcr.io/home-assistant/home-assistant@sha256:' + 'a' * 64


def record(running=True):
    return {'Name': '/rupert-home-assistant', 'Config': {'Image': DIGEST},
            'HostConfig': {'Memory': 603979776, 'MemorySwap': 805306368,
                           'NanoCpus': 1500000000, 'PidsLimit': 512, 'Privileged': False,
                           'RestartPolicy': {'Name': 'on-failure', 'MaximumRetryCount': 3},
                           'NetworkMode': 'default',
                           'PortBindings': {'8123/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '8123'}]}},
            'Mounts': [{'Type': 'bind', 'Source': '/var/lib/rupert-home-assistant', 'Destination': '/config'}],
            'State': {'Running': running, 'Status': 'running' if running else 'exited',
                      'Pid': 42 if running else 0, 'Paused': False, 'Dead': False}}


class BootStartTests(unittest.TestCase):
    def test_running_container_is_only_checked(self):
        with patch.object(boot, 'inspect', return_value=record()), patch.object(boot, 'docker') as docker, patch.object(boot, 'enforced_limits', return_value={}), patch.object(boot.subprocess, 'run') as run:
            self.assertFalse(boot.ensure_running(DIGEST, check_only=True)['started_container'])
            docker.assert_not_called(); run.assert_not_called()

    def test_stopped_container_starts_once_and_is_verified(self):
        with patch.object(boot, 'inspect', side_effect=[record(False), record()]), patch.object(boot, 'docker') as docker, patch.object(boot, 'enforced_limits', return_value={}), patch.object(boot.subprocess, 'run') as run:
            self.assertTrue(boot.ensure_running(DIGEST)['started_container'])
            docker.assert_called_once_with('start', boot.CONTAINER); run.assert_not_called()

    def test_check_only_never_starts_stopped_container(self):
        with patch.object(boot, 'inspect', return_value=record(False)), patch.object(boot, 'docker') as docker, patch.object(boot.subprocess, 'run') as run:
            with self.assertRaises(ValueError):boot.ensure_running(DIGEST, check_only=True)
            docker.assert_not_called(); run.assert_not_called()

    def test_profile_mismatches_do_not_start_or_stop_container(self):
        candidates=[]
        for key,value in [('Memory',0),('MemorySwap',-1),('NanoCpus',0),('PidsLimit',-1),('Privileged',True),('NetworkMode','host'),('RestartPolicy',{'Name':'always','MaximumRetryCount':0}),('PortBindings',{'8123/tcp':[{'HostIp':'0.0.0.0','HostPort':'8123'}]})]:
            r=record(False);r['HostConfig'][key]=value;candidates.append(r)
        r=record(False);r['Config']['Image']='unexpected';candidates.append(r)
        r=record(False);r['State']['Status']='restarting';candidates.append(r)
        for r in candidates:
            with self.subTest(profile=r), patch.object(boot,'inspect',return_value=r),patch.object(boot,'docker') as docker,patch.object(boot.subprocess,'run') as run:
                with self.assertRaises(ValueError):boot.ensure_running(DIGEST)
                docker.assert_not_called();run.assert_not_called()

    def test_bad_effective_limits_after_start_stop_only_started_container(self):
        with patch.object(boot,'inspect',side_effect=[record(False),record()]),patch.object(boot,'docker'),patch.object(boot,'enforced_limits',side_effect=ValueError('limits')),patch.object(boot.subprocess,'run') as stop:
            with self.assertRaises(ValueError):boot.ensure_running(DIGEST)
            self.assertEqual(stop.call_args.args[0],['docker','stop','--time','30',boot.CONTAINER])

    def test_start_timeout_still_attempts_cleanup(self):
        with patch.object(boot,'inspect',return_value=record(False)),patch.object(boot,'docker',side_effect=subprocess.TimeoutExpired('docker',45)),patch.object(boot.subprocess,'run') as stop:
            with self.assertRaises(subprocess.TimeoutExpired):boot.ensure_running(DIGEST)
            self.assertEqual(stop.call_args.args[0][-1],boot.CONTAINER)

    def test_existing_running_bad_limits_are_reported_without_mutation(self):
        with patch.object(boot,'inspect',return_value=record()),patch.object(boot,'docker') as docker,patch.object(boot,'enforced_limits',side_effect=ValueError('limits')),patch.object(boot.subprocess,'run') as run:
            with self.assertRaises(ValueError):boot.ensure_running(DIGEST,check_only=True)
            docker.assert_not_called();run.assert_not_called()

    def test_actual_cgroup_limits_and_escape_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);proc=root/'proc';cg=root/'cgroup';(proc/'42').mkdir(parents=True);(cg/'container').mkdir(parents=True)
            membership=proc/'42'/'cgroup';membership.write_text('0::/container\n')
            for name,value in [('memory.max','603979776'),('memory.swap.max','201326592'),('pids.max','512'),('cpu.max','150000 100000')]:
                (cg/'container'/name).write_text(value)
            self.assertEqual(boot.enforced_limits(record(),proc,cg)['cpu_limit'],1.5)
            (cg/'container'/'memory.max').write_text('max')
            with self.assertRaises(ValueError):boot.enforced_limits(record(),proc,cg)
            membership.write_text('0::/../escape\n')
            with self.assertRaises(ValueError):boot.enforced_limits(record(),proc,cg)


    def test_the_port_must_be_published_exactly_as_configured(self):
        def lan(r):r['HostConfig']['PortBindings']={'8123/tcp':[{'HostIp':'0.0.0.0','HostPort':'8123'}]};return r
        with tempfile.TemporaryDirectory() as tmp:
            marker=Path(tmp)/'publish'
            with patch.object(boot,'PUBLISH',marker),patch.object(boot,'docker') as docker,patch.object(boot,'enforced_limits',return_value={}),patch.object(boot.subprocess,'run'):
                # No setting: loopback only, and a container published wider is refused.
                with patch.object(boot,'inspect',return_value=record()):
                    self.assertEqual(boot.ensure_running(DIGEST,check_only=True)['published'],'loopback')
                with patch.object(boot,'inspect',return_value=lan(record())):
                    with self.assertRaises(ValueError):boot.ensure_running(DIGEST,check_only=True)
                # Set to the home network: that binding and no other.
                marker.write_text('lan\n')
                with patch.object(boot,'inspect',return_value=lan(record())):
                    self.assertEqual(boot.ensure_running(DIGEST,check_only=True)['published'],'lan')
                with patch.object(boot,'inspect',return_value=record()):
                    with self.assertRaises(ValueError):boot.ensure_running(DIGEST,check_only=True)
                # An empty host address would also publish on IPv6; it is not the setting.
                wide=record();wide['HostConfig']['PortBindings']={'8123/tcp':[{'HostIp':'','HostPort':'8123'}]}
                with patch.object(boot,'inspect',return_value=wide):
                    with self.assertRaises(ValueError):boot.ensure_running(DIGEST,check_only=True)
                # Anything else in the file is not guessed at.
                for word in ('lan','LAN\n','all\n',''):
                    marker.write_text(word)
                    with patch.object(boot,'inspect',return_value=lan(record())):
                        with self.assertRaises(ValueError):boot.ensure_running(DIGEST,check_only=True)
                docker.assert_not_called()


if __name__ == '__main__':unittest.main()
