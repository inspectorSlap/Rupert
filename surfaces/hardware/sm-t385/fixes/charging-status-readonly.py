#!/usr/bin/env python3
"""Read only selected non-latching SM5703 status/configuration registers on the development model."""
import ctypes as c,os,json,time
from pathlib import Path
assert Path('/proc/device-tree/model').read_bytes().rstrip(b'\0')==b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
assert Path('/sys/bus/i2c/devices/7-0049/driver').resolve().name=='sm5703-charger'
class Msg(c.Structure):_fields_=[('addr',c.c_uint16),('flags',c.c_uint16),('len',c.c_uint16),('buf',c.POINTER(c.c_uint8))]
class Rdwr(c.Structure):_fields_=[('msgs',c.POINTER(Msg)),('nmsgs',c.c_uint32)]
lib=c.CDLL(None,use_errno=True);fd=os.open('/dev/i2c-7',os.O_RDWR)
# Only documented non-destructive status/configuration reads. Never read IRQ latches.
regs=[0x08,0x0a,0x0c,0x0d,0x0f,0x10,0x12,0x1e,0x6b]
def read(reg):
 index=(c.c_uint8*1)(reg);data=(c.c_uint8*1)();msgs=(Msg*2)(Msg(0x49,0,1,index),Msg(0x49,1,1,data));arg=Rdwr(msgs,2)
 if lib.ioctl(fd,0x0707,c.byref(arg))!=2:raise OSError(c.get_errno(),'I2C read failed')
 return data[0]
try:
 for _ in range(3):
  r={reg:read(reg) for reg in regs}
  print(json.dumps({'raw':{hex(k):hex(v) for k,v in r.items()},'aicl_active':bool(r[0x08]&1),'aicl_enabled':bool(r[0x12]&128),'aicl_threshold_mv':4300+100*(r[0x12]&7),'mode':r[0x0c]&7,'autoset':bool(r[0x0c]&16),'input_limit_ma':100+50*(r[0x0d]&63),'charge_setting_ma':100+50*(r[0x0f]&63),'vbus_uvlo':bool(r[0x6b]&64),'vbus_ovp':bool(r[0x6b]&128),'vbus_ok':bool(r[0x6b]&32),'battery_current_ua':int(Path('/sys/class/power_supply/sm5703-battery/current_now').read_text())}));time.sleep(.2)
finally:os.close(fd)
