"""Pure checks of actual guard and register-write functions; never imports device I/O."""
import ast,unittest,ctypes as c
from pathlib import Path
ROOT=Path(__file__).parent

def functions(file,names,env):
 tree=ast.parse((ROOT/file).read_text());tree.body=[x for x in tree.body if isinstance(x,(ast.FunctionDef,ast.ClassDef)) and x.name in names];exec(compile(tree,file,'exec'),env);return env

class TrialTests(unittest.TestCase):
 def test_write_preserves_bits_and_roundtrips(self):
  for high in [0,64,128,192]:
   regs={13:high|28};e={'c':c,'read':lambda r:regs[r],'fd':0}
   functions('chip.py',['Msg','Rdwr','write_input'],e)
   class Lib:
    def ioctl(self,fd,op,arg):
     m=arg._obj.msgs[0];self.assertion=(m.addr,m.len,m.buf[0]);regs[m.buf[0]]=m.buf[1];return 1
   lib=Lib();e['lib']=lib
   for ma in [1800,1500,100]:
    e['write_input'](ma);self.assertEqual(regs[13]&192,high);self.assertEqual(100+50*(regs[13]&63),ma);self.assertEqual(lib.assertion,(73,2,13))
   with self.assertRaises(ValueError):e['write_input'](2100)
 def test_protection_guards(self):
  original={12:0x55,15:0x26,16:0x17,18:0xfa}
  e=functions('observe.py',['guard'],{'initial':{'pid':1},'original':original})
  r={**original,0x6b:0x20,8:0};s={'online':True,'dcp':True,'battery':{'temp':330,'capacity':95},'max_c':40,'heartbeat_age':1,'pid':1,'input_ma':1500}
  e['guard'](s,r,1500)
  cases=[({**s,'online':False},r),({**s,'dcp':False},r),(s,{**r,8:1}),(s,{**r,0x6b:0x60}),(s,{**r,0x6b:0xa0}),({**s,'battery':{'temp':380,'capacity':95}},r),({**s,'max_c':55},r),({**s,'heartbeat_age':10},r),({**s,'pid':2},r),({**s,'input_ma':1800},r),(s,{**r,15:39})]
  for sample,regs in cases:
   with self.subTest(sample=sample,regs=regs),self.assertRaises(RuntimeError):e['guard'](sample,regs,1500)
 def test_restore_never_writes_before_armed(self):
  class P:
   def __init__(self,*a):pass
   def exists(self):return False
  e=functions('chip.py',['restore_input'],{'Path':P,'write_input':lambda ma:self.fail('unexpected write')});e['restore_input']()
 def test_restore_source_or_fault_falls_back(self):
  class P:
   def __init__(self,*a):pass
   def exists(self):return True
  for dcp,status,aicl,want in [(True,32,0,1500),(False,32,0,100),(True,96,0,100),(True,32,1,100)]:
   writes=[];e=functions('chip.py',['restore_input'],{'Path':P,'dedicated':lambda:dcp,'read':lambda r:status if r==0x6b else aicl,'write_input':writes.append});e['restore_input']();self.assertEqual(writes,[want])
if __name__=='__main__':unittest.main()
