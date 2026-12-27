#!/usr/bin/env python3
"""Read-only memory/pressure sampler. No command lines or device identifiers."""
import pathlib,json,time,sys
P=pathlib.Path
for sample in range(3):
    mem={k:int(v.split()[0]) for k,v in (line.split(':',1) for line in P('/proc/meminfo').read_text().splitlines())}
    procs=[]
    for p in P('/proc').glob('[0-9]*'):
        try:
            status=dict(line.split(':',1) for line in (p/'status').read_text().splitlines() if ':' in line)
            roll=dict(line.split(':',1) for line in (p/'smaps_rollup').read_text().splitlines() if ':' in line)
            procs.append({'name':status['Name'].strip(),'uid':int(status['Uid'].split()[0]),'pss_kib':int(roll['Pss'].split()[0])})
        except (OSError,ValueError,KeyError): pass
    print(json.dumps({'phase':sys.argv[1],'sample':sample,'mem_kib':{k:mem[k] for k in ('MemTotal','MemAvailable','MemFree','Cached','Shmem','SwapTotal','SwapFree')},'total_minus_available_mib':(mem['MemTotal']-mem['MemAvailable'])/1024,'process_pss_mib':sum(p['pss_kib'] for p in procs)/1024,'top_processes':sorted(procs,key=lambda p:p['pss_kib'],reverse=True)[:15],'memory_pressure':P('/proc/pressure/memory').read_text().strip()}),flush=True)
    if sample<2:time.sleep(5)
