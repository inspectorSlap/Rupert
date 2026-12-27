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
