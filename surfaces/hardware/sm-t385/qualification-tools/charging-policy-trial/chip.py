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

def write_input(ma):
 if ma not in (100,1500,1800):raise ValueError('unsupported trial current')
 old=read(0x0d);value=(old&0xc0)|((ma-100)//50)
 data=(c.c_uint8*2)(0x0d,value);msgs=(Msg*1)(Msg(0x49,0,2,data));arg=Rdwr(msgs,1)
 if lib.ioctl(fd,0x0707,c.byref(arg))!=1:raise OSError(c.get_errno(),'I2C write failed')
 if read(0x0d)!=value:raise RuntimeError('input readback mismatch')

def dedicated():
 state=Path('/sys/class/extcon/extcon0/state').read_text().splitlines()
 return 'DCP=1' in state and 'SDP=1' not in state and 'USB-HOST=1' not in state

def restore_input():
 if not Path("/var/lib/rupert-input-policy-trial/write-armed").exists():return
 # Do not restore an elevated current onto a changed/unknown connection.
 write_input(1500 if dedicated() and (read(0x6b)&0xe0)==0x20 and not(read(0x08)&1) else 100)
