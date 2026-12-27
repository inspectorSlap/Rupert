import ast,unittest
from pathlib import Path
ns={};tree=ast.parse(Path(__file__).with_name('sense.py').read_text());tree.body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='safe_to_enable'];exec(compile(tree,'sense.py','exec'),ns);safe=ns['safe_to_enable']
def good():return dict(pack_candidate_c=25,gauge_c=32,capacity=100,heartbeat_age_s=1,dcp=True,registers={'0x6b':32,'0x8':0,'0x12':250,'0xf':38,'0x10':23,'0xc':85,'0xd':28})
class RecoveryTests(unittest.TestCase):
 def test_reference(self):self.assertTrue(safe(good()))
 def test_temperature_and_health(self):
  for key,value in [('pack_candidate_c',36),('pack_candidate_c',9),('gauge_c',36),('capacity',29),('heartbeat_age_s',10),('dcp',False)]:
   s=good();s[key]=value;self.assertFalse(safe(s))
 def test_config_and_fault_changes(self):
  for reg,value in [('0x6b',96),('0x6b',160),('0x8',1),('0x12',122),('0xf',39),('0x10',24),('0xc',84),('0xd',34)]:
   s=good();s['registers'][reg]=value;self.assertFalse(safe(s))
 def test_nan(self):
  for key in ['pack_candidate_c','gauge_c','heartbeat_age_s']:
   s=good();s[key]=float('nan');self.assertFalse(safe(s))
if __name__=='__main__':unittest.main()
