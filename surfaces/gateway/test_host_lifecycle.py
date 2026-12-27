import asyncio
import grp
import os
from pathlib import Path
import ssl
import subprocess
import tempfile
import unittest
from network import interface_ipv4, watch_interface
from renew_certificate import renew


class CertificateTests(unittest.TestCase):
    def test_renewal_keeps_trust_and_rejects_wrong_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'pki';group=grp.getgrgid(os.getgid()).gr_name
            self.assertTrue(renew(root,'gateway.test',group,initialize=True))
            ca=(root/'ca.pem').read_bytes();first=(root/'current').readlink()
            self.assertFalse(renew(root,'gateway.test',group))
            self.assertEqual((root/'current').readlink(),first)
            self.assertTrue(renew(root,'gateway.test',group,force=True))
            self.assertEqual(ca,(root/'ca.pem').read_bytes())
            self.assertNotEqual(first,(root/'current').readlink())
            result=subprocess.run(['openssl','verify','-CAfile',str(root/'ca.pem'),'-verify_hostname','wrong.test',str(root/'current/server.pem')],capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertEqual((root/'signer/ca.key').stat().st_mode & 0o777,0o600)
            self.assertEqual((root/'current/server.key').stat().st_mode & 0o777,0o640)
            for _ in range(2):renew(root,'gateway.test',group,force=True)
            self.assertEqual(len(list(root.glob('leaf-*'))),2)
    def test_failed_issuance_preserves_working_generation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)/'pki';group=grp.getgrgid(os.getgid()).gr_name
            renew(root,'gateway.test',group,initialize=True)
            first=(root/'current').readlink()
            cert=(root/'current/server.pem').read_bytes()
            (root/'signer/ca.key').write_text('invalid signing key')
            with self.assertRaises(subprocess.CalledProcessError):
                renew(root,'gateway.test',group,force=True)
            self.assertEqual((root/'current').readlink(),first)
            self.assertEqual((root/'current/server.pem').read_bytes(),cert)
            self.assertEqual(len(list(root.glob('leaf-*'))),1)

    def test_missing_ca_never_silently_replaces_trust(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):renew(Path(tmp)/'pki','gateway.test',grp.getgrgid(os.getgid()).gr_name)
    def test_invalid_name_and_untrusted_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):renew(tmp,'gateway\nDNS:bad',grp.getgrgid(os.getgid()).gr_name,True)
            Path(tmp).chmod(0o777)
            with self.assertRaises(ValueError):renew(tmp,'gateway.test',grp.getgrgid(os.getgid()).gr_name,True)


class NetworkTests(unittest.IsolatedAsyncioTestCase):
    async def test_change_requests_restart(self):
        with self.assertRaises(RuntimeError):
            await watch_interface('wlan0','192.0.2.1',interval=.001,resolver=lambda _: '192.0.2.2')
    async def test_missing_address_does_not_fall_back(self):
        def missing(_): raise OSError('no address')
        with self.assertRaises(OSError):
            await watch_interface('wlan0','192.0.2.1',interval=.001,resolver=missing)
    async def test_unchanged_address_keeps_monitor_running(self):
        task=asyncio.create_task(watch_interface('wlan0','192.0.2.1',interval=.001,resolver=lambda _: '192.0.2.1'))
        await asyncio.sleep(.01);self.assertFalse(task.done());task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
    async def test_invalid_interface(self):
        with self.assertRaises(ValueError):interface_ipv4('invalid interface')


if __name__=='__main__':unittest.main()
