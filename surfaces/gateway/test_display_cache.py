import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from display_cache import DisplayCache, MAX_CACHE_BYTES
from rupertlife import RupertLife
from test_rupertlife import FEED, NOTES

class DurableCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.config=self.root/'config.json';self.path=self.root/'cache'/'display.json'
        self.config.write_text(json.dumps({'base_url':'https://us-central1-example-life.cloudfunctions.net','token':'x'*43}));self.config.chmod(0o600)
    def tearDown(self):self.tmp.cleanup()
    def adapter(self):return RupertLife(self.config,cache_path=self.path)
    def seed(self):
        a=self.adapter();a.get=lambda name:FEED if name=='getBrainInsights' else NOTES
        ui,ok=a.refresh();self.assertTrue(ok);return a,ui
    def test_restart_offline_preserves_fetch_time_and_marks_stale(self):
        _,ui=self.seed();a=self.adapter()
        self.assertIn('STALE',a.cached_interface()['controls'][0]['label'])
        self.assertEqual(a.cached_interface()['controls'][1],ui['controls'][1])
        a.get=lambda _:(_ for _ in ()).throw(OSError('offline'))
        cached,ok=a.refresh();self.assertFalse(ok);self.assertIn('STALE',cached['controls'][0]['label'])
        self.assertEqual(cached['controls'][2:],ui['controls'][2:])
    def test_cache_contains_only_display_and_not_credential_or_unused_entries(self):
        a=self.adapter()
        feed={**FEED,'insights':FEED['insights']*3+[{'title':'UNUSED_FEED','message':'NEVER_PERSIST'}]}
        a.get=lambda name:feed if name=='getBrainInsights' else NOTES
        a.refresh();raw=self.path.read_text()
        self.assertNotIn('NEVER_PERSIST',raw);self.assertNotIn('x'*43,raw)
        self.assertEqual(self.path.stat().st_mode&0o777,0o600)
        self.assertEqual(self.path.parent.stat().st_mode&0o777,0o700)
    def test_atomic_replace_failure_preserves_previous_display(self):
        a,_=self.seed();before=self.path.read_bytes()
        with patch('display_cache.os.replace',side_effect=OSError('disk error')):
            a.get=lambda name:({**FEED,'insights':[{'title':'Fresh','message':'New'}]} if name=='getBrainInsights' else NOTES)
            ui,ok=a.refresh();self.assertTrue(ok);self.assertNotIn('STALE',ui['controls'][0]['label'])
        self.assertEqual(self.path.read_bytes(),before);self.assertEqual(list(self.path.parent.glob('.display-*')),[])
    def test_corruption_or_oversize_does_not_become_display(self):
        self.seed()
        for raw in ('{broken','x'*(MAX_CACHE_BYTES+1)):
            self.path.write_text(raw);self.assertIsNone(self.adapter().cached_interface())
    def test_changed_credential_cannot_reuse_previous_scope(self):
        self.seed();cfg=json.loads(self.config.read_text());cfg['token']='z'*43;self.config.write_text(json.dumps(cfg))
        self.assertIsNone(self.adapter().cached_interface())
    def test_unsafe_permissions_and_symlink_are_rejected(self):
        self.seed();self.path.chmod(0o644);self.assertIsNone(self.adapter().cached_interface())
        self.path.chmod(0o600);target=self.root/'saved.json';self.path.rename(target);self.path.symlink_to(target)
        self.assertIsNone(self.adapter().cached_interface())
    def test_non_regular_cache_is_rejected_without_blocking(self):
        self.seed();self.path.unlink();os.mkfifo(self.path,0o600)
        self.assertIsNone(self.adapter().cached_interface())
    def test_actions_and_mismatched_fetch_time_are_rejected(self):
        self.seed();original=json.loads(self.path.read_text())
        for change in ('action','timestamp','utf16'):
            record=json.loads(json.dumps(original))
            if change=='action':record['interface']['controls'][0]['type']='button'
            elif change=='timestamp':record['fetched_at']='2000-01-01T00:00:00+00:00'
            else:record['interface']['controls'][0]['label']='😀'*160
            self.path.write_text(json.dumps(record));self.assertIsNone(self.adapter().cached_interface())
    def test_insecure_cache_directory_is_not_written(self):
        self.path.parent.mkdir(mode=0o755);a=self.adapter()
        a.get=lambda name:FEED if name=='getBrainInsights' else NOTES
        _,ok=a.refresh();self.assertTrue(ok);self.assertFalse(self.path.exists())

if __name__=='__main__':unittest.main()
