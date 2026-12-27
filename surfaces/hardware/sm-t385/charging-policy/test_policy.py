import unittest
from dataclasses import replace
from policy import Policy,Sample

def good(t=0,**kw):
 d=dict(now=t,sampled_at=t,pack_c=25.,gauge_c=34.,source='dcp',source_generation=1,input_ma=1500,profile_valid=True,vbus_ok=True,protection_config_ok=True);d.update(kw);return Sample(**d)
class PolicyTests(unittest.TestCase):
 def ready(self):
  p=Policy();self.assertFalse(p.step(good()).charge_enabled);self.assertTrue(p.step(good(5)).charge_enabled);return p
 def test_stabilization(self):self.ready()
 def test_hot_hysteresis(self):
  p=self.ready();self.assertEqual(p.step(good(6,pack_c=40)).reason,'hot');self.assertEqual(p.step(good(7,pack_c=39)).reason,'hot');self.assertFalse(p.step(good(8,pack_c=35)).charge_enabled);self.assertTrue(p.step(good(13,pack_c=35)).charge_enabled)
 def test_gauge_hot_is_independent(self):
  p=self.ready();self.assertEqual(p.step(good(6,gauge_c=40)).reason,'hot');self.assertFalse(p.step(good(20,gauge_c=36)).charge_enabled)
 def test_cold_hysteresis(self):
  p=self.ready();self.assertEqual(p.step(good(6,pack_c=5)).reason,'cold');self.assertFalse(p.step(good(7,pack_c=9)).charge_enabled);self.assertFalse(p.step(good(8,pack_c=10)).charge_enabled);self.assertTrue(p.step(good(13,pack_c=10)).charge_enabled)
 def test_sensor_faults(self):
  for kw in [{'pack_c':None},{'pack_c':float('nan')},{'gauge_c':float('inf')},{'pack_c':True},{'pack_c':91},{'sampled_at':0},{'sampled_at':7},{'profile_valid':False},{'protection_config_ok':False},{'suspended':True}]:
   with self.subTest(kw=kw):self.assertFalse(self.ready().step(good(6,**kw)).charge_enabled)
 def test_clock_regression(self):self.assertEqual(self.ready().step(good(4)).reason,'clock-regressed')
 def test_usb_needs_budget(self):
  p=Policy();self.assertFalse(p.step(good(source='sdp')).charge_enabled)
  p=Policy();p.step(good(source='sdp',negotiated_ma=500));d=p.step(good(5,source='sdp',negotiated_ma=500));self.assertTrue(d.charge_enabled);self.assertEqual(d.input_ceiling_ma,500)
 def test_source_loss_never_inherits_limit(self):
  p=self.ready();self.assertEqual(p.step(good(6,source='absent',vbus_ok=False)).input_ceiling_ma,100);self.assertFalse(p.step(good(7)).charge_enabled);self.assertEqual(p.step(good(12)).input_ceiling_ma,100)
 def test_aicl_latches_lower_limit(self):
  p=self.ready();d=p.step(good(6,aicl=True));self.assertFalse(d.charge_enabled);self.assertEqual(d.input_ceiling_ma,1400);p.step(good(7));d=p.step(good(12));self.assertTrue(d.charge_enabled);self.assertEqual(d.input_ceiling_ma,1400)
 def test_no_increase_even_after_replug(self):
  p=self.ready();p.step(good(6,input_ma=500));self.assertEqual(p.step(good(7)).input_ceiling_ma,500);self.assertEqual(p.step(good(8,source_generation=2,input_ma=100)).input_ceiling_ma,100)
 def test_reject_increase_to_1800(self):self.assertFalse(self.ready().step(good(6,input_ma=1800)).charge_enabled)
 def test_input_and_generation_types(self):
  for kw in [{'input_ma':True},{'input_ma':99},{'source_generation':True},{'source_generation':-1}]:self.assertFalse(Policy().step(good(**kw)).charge_enabled)
if __name__=='__main__':unittest.main()
