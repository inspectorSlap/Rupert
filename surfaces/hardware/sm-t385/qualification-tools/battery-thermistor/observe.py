#!/usr/bin/env python3
"""Read-only observation of the diagnostic ADC channel. Never controls charging."""
import json,time
from pathlib import Path
from convert import candidate_temperature_dc
MODEL=b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
if Path('/proc/device-tree/model').read_bytes().rstrip(b'\0')!=MODEL:raise RuntimeError('wrong model')
channels=[p for p in Path('/sys/bus/iio/devices').glob('iio:device*/in_voltage19_label') if p.read_text().strip()=='battery-thermistor-candidate']
if len(channels)!=1:raise RuntimeError('candidate channel absent or ambiguous')
rawfile=channels[0].with_name('in_voltage19_raw');battery=Path('/sys/class/power_supply/sm5703-battery');start=time.monotonic()
for i in range(7):
    values=[]
    for _ in range(5):values.append(int(rawfile.read_text()));time.sleep(.05)
    # Stock ADC path uses repeated reads with extremes removed; diagnostic only.
    mean=sum(sorted(values)[1:-1])//3
    try:temp=candidate_temperature_dc(mean);state='candidate-in-table'
    except ValueError:temp=None;state='invalid-out-of-table'
    print(json.dumps({'elapsed_s':round(time.monotonic()-start,3),'raw_samples':values,'trimmed_mean_raw':mean,'candidate_decic':temp,'state':state,'gauge_decic':int((battery/'temp').read_text()),'current_ua':int((battery/'current_now').read_text()),'capacity':int((battery/'capacity').read_text())}),flush=True)
    if i<6:time.sleep(max(0,start+(i+1)*10-time.monotonic()))
