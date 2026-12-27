"""Each gateway instance configuration still writes exactly the frames recorded in instance-frames/.

The recordings were made on the gateway as it was before the room description and the
capability registry (revision 4a0085e); see instance_frames.py for what is recorded and how.
Re-recorded 2026-12-10 when tv-text-v1 was wired: the sweep then also carries the tv-text-v1
frames (2104 to 2317 frames); with those left out (--without tv-text-v1) every configuration's
recording was identical to the one before, and bedroomtext (the keyboard path on) was added.
Re-recorded 2026-12-10 again when tv-titles-v1 was wired (2317 to 2830 swept frames): with its
frames left out (--without tv-titles-v1) every configuration's recording was identical to the
one before, started from the options and from the room file; with them in, each of the four
scripts is still identical and the only new frames a gateway without titles takes are capability
lists that do not name tv-titles-v1. bedroomtitles (titles on, a fake TV and helper) was added.
Re-recorded 2026-12-13 when comms-v1 was wired: with its frames left out (--without comms-v1) every
configuration was identical to the one before, from the options and from the room file.
Re-recorded the same day when home-data-v1 was wired, with the same check (--without home-data-v1).
Every gateway takes a capability list that names home-data-v1: no weather never costs a session.
Re-recorded the same day when groceries-v1 and house-v1 were wired, with the same check (--without both).
Re-recorded 2026-12-14 when groceries-shops-v1 was wired, with the same check (--without groceries-shops-v1).
Re-recorded 2026-12-20 when groceries-cart-v1 was wired, with the same check (--without groceries-cart-v1).
Re-recorded 2026-12-12, bedroomtitles only: every result is the same; a title opened in an app
now sets On TV (tv_apps `front`), and HOME and power off clear it. Again the same day, for the
hbo-video row on trial: the HBO Max series offer (a /video/watch/ address) is linked and its open
goes through the helper with type=video, where it opened the app only.
Re-recorded 2026-12-20 when scene-save-v1 was wired, with the same check (--without scene-save-v1), from the options
and from the room file: no configuration of these has saved scenes, so the only new frames taken are capability lists
that name scene-save-v1.
Re-recorded 2026-12-22 when recipes-v1 was wired, with the same check (--without recipes-v1), both ways: every gateway takes a
capability list that names recipes-v1, whether it has recipes or not.
Run: python3 -m unittest discover -s tools/codegen/tests -p test_instance_frames.py -v
"""
import json, sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import instance_frames  # noqa: E402


def difference(got, want, where=''):
    """Where two recordings first differ, in a few words."""
    if type(got) is not type(want):
        return '%s: %s, recorded %s' % (where or 'top', json.dumps(got)[:200], json.dumps(want)[:200])
    if isinstance(got, dict):
        for key in sorted(set(got) | set(want)):
            if got.get(key) != want.get(key):
                return difference(got.get(key), want.get(key), '%s/%s' % (where, key))
    if isinstance(got, list):
        for index, (a, b) in enumerate(zip(got, want)):
            if a != b:
                return difference(a, b, '%s/%d' % (where, index))
        if len(got) != len(want):
            return '%s: %d items, recorded %d' % (where, len(got), len(want))
    return '%s: %s, recorded %s' % (where, json.dumps(got)[:200], json.dumps(want)[:200])


class InstanceFrames(unittest.TestCase):
    def check(self, how):
        for name in instance_frames.configurations():
            with self.subTest(configuration=name, started_from=how):
                got = instance_frames.record(name, how)
                want = instance_frames.fixture(name)
                self.assertTrue(got == want, '%s from %s: %s' % (name, how, difference(got, want)))

    def test_started_from_the_command_line_each_instance_writes_the_recorded_frames(self):
        self.check('argv')

    def test_started_from_its_room_description_each_instance_writes_the_recorded_frames(self):
        self.check('room')

    def test_the_room_description_and_the_command_line_describe_the_same_gateway(self):
        import tempfile
        import room, server
        for name, config in instance_frames.configurations().items():
            with self.subTest(configuration=name), tempfile.TemporaryDirectory() as tmp:
                home = instance_frames.lay_out(name, config, Path(tmp) / 'argv')
                old = room.describe(server.parser().parse_args(instance_frames.old_argv(config, home)))
                other = instance_frames.lay_out(name, config, Path(tmp) / 'room')
                new = room.describe(server.parser().parse_args(instance_frames.room_argv(name, config, other)))
                # The room entity: on the command line before, in the private lights file now.
                for description, where in ((old, home), (new, other)):
                    lights = json.loads((where / 'lights.json').read_text())
                    if description['light-groups'] is not None:
                        description['light-groups']['entity'] = room.resolve_entity(description, lights)
                self.assertEqual(new.pop('room'), name)
                self.assertIsNone(old.pop('room'))
                text = json.dumps(old, sort_keys=True, default=repr).replace(str(home), 'HOME')
                self.assertEqual(json.dumps(new, sort_keys=True, default=repr).replace(str(other), 'HOME'), text)

    def test_the_family_rooms_app_key_asks_the_tv_itself_once_and_writes_the_recorded_frames(self):
        """2026-12-10: the read made just before
        an app key asks the TV's own local API where the room has one (the family room here).
        The whole gateway, its poll included, asks it once in the scripted session, for the one
        app key, and the frames are the ones recorded before that read existed."""
        import tempfile
        config = instance_frames.configurations()['familyroom']
        with tempfile.TemporaryDirectory() as tmp:
            home = instance_frames.lay_out('familyroom', config, Path(tmp) / 'familyroom')
            recording = instance_frames.Recording('familyroom', config, instance_frames.start_words(config, home, 'argv', 'familyroom'), home)
            script = recording.run(instance_frames.scripted)
        self.assertTrue(script == instance_frames.fixture('familyroom')['script'], difference(script, instance_frames.fixture('familyroom')['script']))
        self.assertEqual(getattr(recording.home_assistant, 'own_reads', 0), 1)

    def test_only_the_keyboard_configuration_writes_to_the_tvs_keyboard_channel(self):
        for name in instance_frames.configurations():
            channel = instance_frames.fixture(name)['script'].get('tv-keyboard-channel')
            if name == 'bedroomtext':
                sent = [what for _, what in channel]
                self.assertIn('SendInputString lanterns adrift', sent)
                self.assertIn('SendInputEnd', sent)
                self.assertNotIn('SendInputString abcd', sent)       # refused: one written, one waiting
                self.assertNotIn('SendInputString after', sent)      # refused: the keyboard was closed
            else:
                self.assertIsNone(channel, name)
                for frame in self.tablet_frames(name):
                    self.assertFalse(frame['type'].startswith('tv_text'), name)

    @staticmethod
    def tablet_frames(name):
        script = instance_frames.fixture(name)['script']
        return [frame for who, tablet in script.items() if who.startswith('tablet-') for _, frame in tablet]

    def test_only_the_titles_configuration_sends_title_frames_or_asks_the_titles_tv_anything(self):
        for name in instance_frames.configurations():
            script = instance_frames.fixture(name)['script']
            if name == 'bedroomtitles':
                continue
            self.assertNotIn('tv-requests', script, name)
            self.assertNotIn('helper-jobs', script, name)
            for frame in self.tablet_frames(name):
                self.assertFalse(frame['type'].startswith('tv_title'), name)

    def test_what_the_titles_configuration_asked_of_its_tv(self):
        script = instance_frames.fixture('bedroomtitles')['script']
        helper = 'POST :8001/api/v2/applications/RupLink001.deeplinkhelper'
        # Since 2026-12-12 every helper launch is preceded by the TV's own close of a helper left
        # from an earlier open, and a row proven from a closed app (Hulu) by the close of that app
        # if it is open; the TV here answers no to both, and nothing waits.
        fresh = ['DELETE :8001/api/v2/applications/RupLink001.deeplinkhelper', helper]
        hulu = ['DELETE :8001/api/v2/applications/3201601007625'] + fresh
        # Every request made of the TV, in order: the helper's launch for Hulu; for Netflix the stop
        # and, three seconds later, the helper; Hulu again from the recent; for the HBO Max series
        # (a /video/watch/ address, one episode: since 2026-12-12 a series opens the app only, as it
        # did before the hbo-video row) HBO Max's own launch; the helper that never collects, then Hulu's own launch in its
        # place (since 2026-12-12); the one that reports an error, twice, Hulu's own
        # launch after each: one open's error holds back nothing (2026-12-12).
        # Nothing while the TV was off, nothing for a ref never issued.
        self.assertEqual([what for _, what in script['tv-requests']],
                         hulu + ['DELETE :8080/ws/apps/Netflix/run'] + fresh + hulu + ['POST :8001/api/v2/applications/3202301029760']
                         + (hulu + ['POST :8001/api/v2/applications/3201601007625']) * 3)
        stop, launch = script['tv-requests'][3][0], script['tv-requests'][5][0]
        self.assertEqual(round(launch - stop, 3), 3.0)
        self.assertFalse(any('GET' in what for _, what in script['tv-requests']))          # the TV is never asked what it shows
        jobs = [job for _, job in script['helper-jobs']]
        self.assertTrue(all(job['signed'] for job in jobs))
        self.assertEqual([(job['row'], job['target'], job['reports']) for job in jobs],
                         [('hulu', 'LBUAQX1exg.Hulu', 'launched'), ('netflix', 'org.tizen.netflix-app', 'launched'),
                          ('hulu', 'LBUAQX1exg.Hulu', 'launched'),
                          ('hulu', 'LBUAQX1exg.Hulu', 'error'), ('hulu', 'LBUAQX1exg.Hulu', 'error')])
        self.assertEqual(jobs[1]['data'], [['action_play_url', 'm=94216190&trackId=15539201&showMovieInfoOnly=false'], ['NETFLIX_SOURCE_TYPE', '4']])
        results = [(f['outcome'], f.get('reason')) for f in self.tablet_frames('bedroomtitles') if f['type'] == 'tv_title_result']
        self.assertEqual(results, [('opened', None), ('refused', 'busy'), ('opened', None), ('opened', None), ('opened-app-only', None),
                                   ('refused', 'ref'), ('refused', 'tv-off'), ('opened-app-only', None), ('opened-app-only', None),
                                   ('refused', 'busy'), ('opened-app-only', None)])

    def test_no_title_frame_carries_an_id_an_app_id_or_an_address(self):
        import re
        text = json.dumps([f for f in self.tablet_frames('bedroomtitles') if f['type'].startswith('tv_title') and f['type'] != 'tv_title_thumb'])
        for hidden in ('97988816', '94216190', 'entity-', 'LBUAQX1exg', 'org.tizen', 'https://', 'invented:', 'amzn1', '"id"', '"row"', '"object"'):
            self.assertNotIn(hidden, text)
        self.assertEqual(set(re.findall(r'"ref": "([^"]*)"', text)) - set(re.findall(r'"(ref-[0-9]{12})"', text)), set())

    def test_the_recordings_exercise_every_message_kind(self):
        sent = set()
        for name in instance_frames.configurations():
            for who, tablet in instance_frames.fixture(name)['script'].items():
                if who.startswith('tablet-'):
                    sent |= {frame['type'] for _, frame in tablet}
        for kind in ('snapshot', 'pong', 'ack', 'lighting', 'action_result', 'light_groups', 'light_set_result', 'room_lights',
                     'room_light_result', 'tv', 'tv_apps', 'tv_result', 'doorbell', 'doorbell_event', 'doorbell_clip',
                     'doorbell_call_ready', 'doorbell_call', 'tv_text_state', 'tv_text_result',
                     'tv_titles', 'tv_title_results', 'tv_title_result', 'tv_title_thumb'):
            self.assertIn(kind, sent)


if __name__ == '__main__':
    unittest.main()
