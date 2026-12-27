"""Exclusive GPIO129 diagnostic access; prototype only, not a persistent driver."""
import ctypes as c,os
from pathlib import Path
class ChipInfo(c.Structure):_fields_=[('name',c.c_char*32),('label',c.c_char*32),('lines',c.c_uint32)]
class LineInfo(c.Structure):_fields_=[('offset',c.c_uint32),('flags',c.c_uint32),('name',c.c_char*32),('consumer',c.c_char*32)]
class Request(c.Structure):_fields_=[('offsets',c.c_uint32*64),('flags',c.c_uint32),('values',c.c_uint8*64),('consumer',c.c_char*32),('lines',c.c_uint32),('fd',c.c_int)]
class Values(c.Structure):_fields_=[('values',c.c_uint8*64)]
def ioc(direction,n,cls):return (direction<<30)|(c.sizeof(cls)<<16)|(0xb4<<8)|n
lib=c.CDLL(None,use_errno=True)
def ioctl(fd,op,arg):
 if lib.ioctl(fd,op,c.byref(arg))<0:raise OSError(c.get_errno(),'GPIO ioctl failed')
class EnableLine:
 def __init__(self,as_is=False,initial=0):
  if Path('/proc/device-tree/model').read_bytes().rstrip(b'\0')!=b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)':raise RuntimeError('wrong model')
  board=Path('/proc/device-tree/qcom,board-id').read_bytes()
  if board!=bytes.fromhex('0000000800000005'):raise RuntimeError('unqualified board revision')
  self.chip=os.open('/dev/gpiochip0',os.O_RDONLY);self.fd=None
  try:
   info=ChipInfo();ioctl(self.chip,ioc(2,1,ChipInfo),info)
   if info.label!=b'1000000.pinctrl' or info.lines!=134:raise RuntimeError('unexpected GPIO controller')
   line=LineInfo();line.offset=129;ioctl(self.chip,ioc(3,2,LineInfo),line)
   if line.flags&1:raise RuntimeError('charger line already owned')
   if not line.flags&2:raise RuntimeError('charger line is not already output')
   r=Request();r.offsets[0]=129;r.flags=0 if as_is else 2;r.values[0]=initial;r.consumer=b'rupert-charge-test';r.lines=1
   ioctl(self.chip,ioc(3,3,Request),r);self.fd=r.fd
  except Exception:self.close();raise
 def get(self):
  v=Values();ioctl(self.fd,ioc(3,8,Values),v);return v.values[0]
 def set(self,value):
  if value not in (0,1):raise ValueError('invalid output')
  v=Values();v.values[0]=value;ioctl(self.fd,ioc(3,9,Values),v)
  if self.get()!=value:raise RuntimeError('GPIO readback mismatch')
 def close(self):
  if self.fd is not None:os.close(self.fd);self.fd=None
  if self.chip is not None:os.close(self.chip);self.chip=None
