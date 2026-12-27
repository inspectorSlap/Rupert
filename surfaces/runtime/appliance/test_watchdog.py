import unittest,json,tempfile
from pathlib import Path
from unittest.mock import patch
import watchdog
from watchdog import healthy
class WatchdogTests(unittest.TestCase):
    def test_event_loop_stall_and_future_timestamp_rejected(self):
        for stamp in (60000,101000):
            self.assertFalse(healthy(dict(version=1,pid=5,monotonic_ms=stamp,frames=2,exposed=True),100,99,(5,2))[0])
    def test_frozen_render_rejected_while_gui_heartbeat_advances(self):
        r=dict(version=1,pid=5,monotonic_ms=100000,frames=2,exposed=True)
        self.assertFalse(healthy(r,100,60,(5,2))[0])
        r['frames']=3
        self.assertTrue(healthy(r,100,60,(5,2))[0])
    def test_unexpected_unexposed_stall_is_not_exempt(self):
        r=dict(version=1,pid=5,monotonic_ms=100000,frames=2,exposed=False)
        self.assertFalse(healthy(r,100,60,(5,2))[0])
    def test_recovery_budget_survives_supervisor_restart_and_expires(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(watchdog,'HISTORY',Path(tmp)/'history.json'):
                self.assertEqual(watchdog.record_recovery(1000),1)
                self.assertEqual(watchdog.record_recovery(1100),2)
                self.assertEqual(watchdog.record_recovery(1200),3)
                self.assertEqual(watchdog.record_recovery(1801),1)
                self.assertEqual(watchdog.HISTORY.stat().st_mode & 0o777,0o600)
    def test_boolean_schema_version_is_rejected(self):
        r=dict(version=True,pid=5,monotonic_ms=100000,frames=2,exposed=True)
        self.assertFalse(healthy(r,100,99,None)[0])
    def test_invalid_record_rejected(self):
        for record in (None,{},dict(version=1,pid='5',monotonic_ms=100000,frames=2,exposed=True)):
            self.assertFalse(healthy(record,100,99,None)[0])
if __name__=='__main__':unittest.main()
