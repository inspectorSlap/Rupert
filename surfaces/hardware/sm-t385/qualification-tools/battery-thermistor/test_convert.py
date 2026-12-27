import unittest
from convert import candidate_temperature_dc as convert,TABLE
class CalibrationTests(unittest.TestCase):
 def test_knots(self):
  for x,y in zip(TABLE['raw_adc'],TABLE['temperature_decic']):self.assertEqual(convert(x),y)
 def test_full_range_monotonic(self):
  v=[convert(x) for x in range(TABLE['raw_adc'][0],TABLE['raw_adc'][-1]+1)]
  self.assertTrue(all(a>=b for a,b in zip(v,v[1:])))
 def test_faults_not_clamped(self):
  for x in [0,65535,TABLE['raw_adc'][0]-1,TABLE['raw_adc'][-1]+1,True,None,33000.0]:
   with self.assertRaises(ValueError):convert(x)
if __name__=='__main__':unittest.main()
