#!/usr/bin/env python3
"""Apply the guard to a prepared, matching project kernel tree. Does not build/install."""
import argparse, hashlib
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('tree',type=Path);a=p.parse_args()
here=Path(__file__).resolve().parent
base=a.tree/'drivers/power/supply'
original=base/'sm5703-charger.c'
expected='c1defda73d268a8bce632a1896e8daf8e8e56cd68b96226977f793c3119d050e'
if hashlib.sha256(original.read_bytes()).hexdigest()!=expected:
 raise SystemExit('Refusing unexpected charger source; use the pinned original overlay first')
k=base/'Kconfig';s=k.read_text();start=s.index('config CHARGER_SM5703\n');end=s.find('\nconfig ',start+1)
if end<0:end=len(s)
section=s[start:end]
if '\tdepends on I2C\n' not in section:raise SystemExit('Unexpected charger Kconfig')
section=section.replace('\tdepends on I2C\n','\tdepends on I2C && IIO && EXTCON && GPIOLIB\n',1)
for source,dest in [('sm5703-charger.c','sm5703-charger.c'),('policy.h','rupert-sm-t385-policy.h'),('thermistor.h','rupert-sm-t385-thermistor.h')]:
 (base/dest).write_bytes((here/source).read_bytes())
k.write_text(s[:start]+section+s[end:])
print('Guard applied; run olddefconfig, full vmlinux build, then the charger module target')
