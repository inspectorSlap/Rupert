#!/usr/bin/env python3
"""Local session watchdog. No network, display content or credential handling."""
import json,os,socket,stat,subprocess,time
from pathlib import Path
OVERRIDE=Path('/etc/systemd/system/greetd.service.d/zz-rupert-surface.conf')
HEARTBEAT=Path('/run/rupert-surface/heartbeat.json')
HISTORY=Path('/var/lib/rupert-supervisor/recoveries.json')

def healthy(record,now,last_frame,previous,display_off=False):
    if not isinstance(record,dict) or set(record)!={'version','pid','monotonic_ms','frames','exposed'}:
        return False,last_frame,previous
    if type(record['version']) is not int or record['version']!=1 or any(type(record[k]) is not int for k in ('pid','monotonic_ms','frames')) or type(record['exposed']) is not bool:
        return False,last_frame,previous
    stamp=record['monotonic_ms']/1000
    if not 0<=now-stamp<=30 or record['pid']<=0 or record['frames']<0:return False,last_frame,previous
    current=(record['pid'],record['frames'])
    if current!=previous or display_off:last_frame=now
    return now-last_frame<=30,last_frame,current

def notify():
    address=os.environ.get('NOTIFY_SOCKET')
    if address:
        with socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM) as s:
            s.sendto(b'WATCHDOG=1',('\0'+address[1:]) if address.startswith('@') else address)

def run(args):
    subprocess.run(args,check=True,timeout=55)

def restart_session():
    # Session processes can be in a logind scope rather than greetd's cgroup.
    # Only this dedicated greeter account is terminated; SSH uses another account.
    subprocess.run(['pkill','-CONT','-u','greetd'],check=False)
    power_active=subprocess.run(['systemctl','is-active','--quiet','rupert-surface-power']).returncode==0
    if power_active:run(['systemctl','stop','rupert-surface-power'])
    run(['systemctl','stop','greetd'])
    subprocess.run(['loginctl','terminate-user','greetd'],check=False,timeout=30)
    HEARTBEAT.unlink(missing_ok=True)
    run(['systemctl','start','greetd'])
    if power_active and OVERRIDE.exists():run(['systemctl','start','rupert-surface-power'])

def restore():
    OVERRIDE.unlink(missing_ok=True)
    run(['systemctl','daemon-reload'])
    restart_session()
    print(json.dumps({'event':'appliance_fallback_to_login'}),flush=True)

def record_recovery(now):
    try: history=json.loads(HISTORY.read_text())
    except (OSError,ValueError):history=[]
    history=[x for x in history if isinstance(x,(int,float)) and 0<=now-x<600]
    history.append(now)
    temp=HISTORY.with_suffix('.tmp');temp.write_text(json.dumps(history));os.chmod(temp,0o600);os.replace(temp,HISTORY)
    return len(history)

def read_heartbeat():
    fd=os.open(HEARTBEAT,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd) as f:
        st=os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_size>2048:raise ValueError('heartbeat file')
        return json.loads(f.read(2049))

def display_off(now):
    try:
        path=Path('/run/rupert-power/state.json')
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd) as f:
            st=os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or stat.S_IMODE(st.st_mode)&0o077 or st.st_size>2048:return False
            r=json.loads(f.read(2049))
        return (r['version']==1 and r['phase']=='off' and 0<=now-r['monotonic_ms']/1000<10
                and Path('/sys/class/backlight/1a94000.dsi.0/bl_power').read_text().strip()=='4')
    except (OSError,ValueError,TypeError,KeyError):return False

def main():
    deadline=time.monotonic()+60;last_frame=time.monotonic();previous=None
    offset=time.clock_gettime(time.CLOCK_BOOTTIME)-time.monotonic()
    was_off=False
    while OVERRIDE.exists():
        notify();now=time.monotonic()
        new_offset=time.clock_gettime(time.CLOCK_BOOTTIME)-now
        off=display_off(now)
        if new_offset-offset>1 or (was_off and not off):
            deadline=now+60;last_frame=now
        offset=new_offset;was_off=off
        old_process=previous[0] if previous else None
        try:
            record=read_heartbeat()
            ok,last_frame,previous=healthy(record,now,last_frame,previous,off)
            if ok and old_process is not None and record['pid']!=old_process:
                count=record_recovery(time.time())
                print(json.dumps({'event':'appliance_process_restart','attempt':count}),flush=True)
                if count>=3:
                    restore();return
        except (OSError,ValueError,TypeError):ok=False
        if not ok and now>=deadline:
            count=record_recovery(time.time())
            print(json.dumps({'event':'appliance_watchdog_recovery','attempt':count}),flush=True)
            if count>=3:
                restore();return
            restart_session();deadline=time.monotonic()+60;last_frame=time.monotonic();previous=None
        time.sleep(5)

if __name__=='__main__':main()
