import runpy,unittest
from pathlib import Path
clean=runpy.run_path(str(Path(__file__).parent/'home-assistant'/'capture_light_states.py'))['clean_state']
class CaptureStateTests(unittest.TestCase):
    def test_filters_attributes_and_invalid_timestamps(self):
        self.assertEqual(clean({'state':'off','last_updated':'2026-12-06T17:00:00+00:00','last_changed':'private token','attributes':{'secret':'private token'},'entity_id':'light.private'}),{'state':'off','last_updated':'2026-12-06T17:00:00+00:00'})
    def test_missing_and_unavailable_are_not_off(self):
        self.assertEqual(clean(None),{'state':None})
        self.assertEqual(clean({'state':'unavailable'}),{'state':'unavailable'})
        self.assertEqual(clean({'state':'private text'}),{'state':None})
