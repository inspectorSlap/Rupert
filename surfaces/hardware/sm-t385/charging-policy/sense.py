"""Fresh physical readings for the bounded development diagnostics."""
import json,time
from pathlib import Path
from convert import candidate_temperature_dc
import charger_read as chip

def sample():
 b=Path('/sys/class/power_supply/sm5703-battery');p=Path('/sys/bus/iio/devices/iio:device0')
 if (p/'in_voltage19_label').read_text().strip()!='battery-thermistor-candidate':raise RuntimeError('wrong sensor channel')
 raw=int((p/'in_voltage19_raw').read_text());r={x:chip.read(x) for x in chip.regs}
 h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text())
 state=Path('/sys/class/extcon/extcon0/state').read_text().splitlines()
 return {'monotonic_s':time.monotonic(),'raw':raw,'pack_candidate_c':candidate_temperature_dc(raw)/10,'gauge_c':int((b/'temp').read_text())/10,'current_ua':int((b/'current_now').read_text()),'capacity':int((b/'capacity').read_text()),'heartbeat_age_s':time.monotonic()-h['monotonic_ms']/1000,'pid':h['pid'],'dcp':'DCP=1' in state and 'SDP=1' not in state and 'USB-HOST=1' not in state,'registers':{hex(k):v for k,v in r.items()}}

def safe_to_enable(s):
 r=s['registers']
 return (10<=s['pack_candidate_c']<=35 and 0<=s['gauge_c']<=35 and s['capacity']>=30 and s['heartbeat_age_s']<10 and s['dcp'] and r['0x6b']&0xe0==0x20 and not r['0x8']&1 and r['0x12']==0xfa and r['0xf']==0x26 and r['0x10']==0x17 and r['0xc']==0x55 and r['0xd']==0x1c)
