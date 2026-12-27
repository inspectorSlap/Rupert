#!/usr/bin/env python3
"""Require exact config, release and module layout before a device trial."""
import argparse,hashlib,re,subprocess
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('config',type=Path);p.add_argument('original',type=Path);p.add_argument('candidate',type=Path);a=p.parse_args()
expected='1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7'
if hashlib.sha256(a.config.read_bytes()).hexdigest()!=expected:raise SystemExit('Running-kernel configuration mismatch')
def section(path):
 s=subprocess.check_output(['llvm-readelf','-SW',str(path)],text=True)
 m=re.search(r'\.gnu\.linkonce\.this_module\s+PROGBITS\s+\S+\s+\S+\s+(\S+)',s)
 if not m:raise SystemExit('Missing module structure section')
 return int(m.group(1),16),s
old,_=section(a.original);new,sections=section(a.candidate)
if old!=new or new!=0x500:raise SystemExit('Module structure mismatch')
for name in ('.BTF ',):
 if name not in sections:raise SystemExit('Missing required '+name)
s=subprocess.check_output(['llvm-readelf','-p','.modinfo',str(a.candidate)],text=True)
if 'vermagic=7.1.3-msm89x7 SMP preempt mod_unload aarch64' not in s:raise SystemExit('Wrong vermagic')
print('Exact configuration (including CFI), module structure, BTF and vermagic verified')
