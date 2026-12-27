#!/usr/bin/env python3
"""Wayland inactivity policy; no key contents or display data are collected."""
import json,os,pwd,re,selectors,signal,stat,subprocess,time
from pathlib import Path
OVERRIDE=Path('/etc/systemd/system/greetd.service.d/zz-rupert-surface.conf')
STATE=Path('/run/rupert-power/state.json')
SAVED=Path('/var/lib/rupert-supervisor/brightness.json')
CONFIG=Path('/etc/rupert-surface/power.json')
BACKLIGHT=Path('/sys/class/backlight/1a94000.dsi.0')
DEFAULTS={'dim_seconds':120,'off_seconds':300,'battery_suspend_seconds':600,'dim_percent':25}

def config(path=CONFIG):
    d=json.loads(path.read_text()) if path.exists() else DEFAULTS.copy()
    if set(d)!=set(DEFAULTS) or any(type(v) is not int for v in d.values()):raise ValueError('power config fields')
    if not 5<=d['dim_seconds']<d['off_seconds']<=3600:raise ValueError('idle bounds')
    if d['battery_suspend_seconds']!=0 and not d['off_seconds']<d['battery_suspend_seconds']<=7200:raise ValueError('sleep bounds')
    if not 1<=d['dim_percent']<=100:raise ValueError('dim bounds')
    return d

def phase_for(idle_seconds,cfg,on_battery=True):
    # On the charger the screen never goes dark: it dims to the idle screen and stays there, so
    # a tap always wakes it. Dark screen and sleep are for battery only.
    if on_battery and idle_seconds>=cfg['off_seconds']:return 'off'
    if idle_seconds>=cfg['dim_seconds']:return 'dim'
    return 'awake'

def sleep_due(idle_seconds,cfg,on_battery):
    return on_battery and cfg['battery_suspend_seconds']>0 and idle_seconds>=cfg['battery_suspend_seconds']

# While the tablet is the TV's remote it stays in its idle screen, on battery as on the charger:
# never dark, never asleep, so a tap on the screen brings it back (the button is hard to find in
# the dark). The interface asks (runtime/tv_hold.h) and must keep asking; the limit is kept here:
# three hours without a touch, whatever is asked.
HOLD_LEASE=90
HOLD_MOST=3*3600
def holding(idle_seconds,lease_left):
    return lease_left>0 and idle_seconds<HOLD_MOST

def age_after_hold(idle_seconds,cfg,seconds_since_hold):
    # The end of a hold is not two hours of idleness catching up: the screen stays dimmed and goes
    # dark, and then to sleep, as long after the hold as after the dimming of any idle tablet.
    return idle_seconds if seconds_since_hold is None else min(idle_seconds,cfg['dim_seconds']+seconds_since_hold)

def age_off_charger(idle_seconds,cfg,seconds_since_supply_change):
    # Losing the charger is not an idle tablet catching up either: someone has just picked it up,
    # and it must not go dark in their hand. It stays in its idle screen and goes dark as long
    # after as any dimmed tablet. Nothing is lit: a supply that flickers at night leaves a dimmed
    # screen dimmed.
    return min(idle_seconds,cfg['dim_seconds']+seconds_since_supply_change)

def sleep_age(idle_seconds,seconds_since_supply_change):
    # The same for suspend, on its own clock: a tablet left idle on its charger must not suspend
    # the instant it is unplugged, but ten minutes later if nobody touches it.
    return max(0,min(idle_seconds,seconds_since_supply_change))

def atomic(path,data):
    tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(data));os.chmod(tmp,0o600);os.replace(tmp,path)

def wayland(command):
    account=pwd.getpwnam('greetd')
    return subprocess.run(command,user=account.pw_uid,group=account.pw_gid,extra_groups=[],env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','XDG_RUNTIME_DIR':f'/run/user/{account.pw_uid}','WAYLAND_DISPLAY':'wayland-0'},check=True,timeout=8,stdout=subprocess.DEVNULL)

def brightness_value(percent,maximum):
    if type(percent) is not int or not 1<=percent<=100:raise ValueError('brightness range')
    return max(1,(percent*maximum+50)//100)

REQUEST=re.compile(rb'([0-9]{1,3})(?: ([1-9][0-9]{0,8}))?')

def read_serial_request(path=Path('/run/rupert-surface/brightness-request')):
    """One request: b'<percent>' or b'<percent> <serial>'. Returns (percent, serial or None), or None.

    The serial only labels the request so its result can be reported; it selects nothing.
    """
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:return None
    except OSError:
        path.unlink(missing_ok=True);return None
    try:
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=pwd.getpwnam('greetd').pw_uid or st.st_size>13:return None
            match=REQUEST.fullmatch(f.read(14))
            if match is None:return None
            value=int(match.group(1))
            if not 1<=value<=100:return None
            return value,(int(match.group(2)) if match.group(2) else None)
    finally:path.unlink(missing_ok=True)

WAKE_REQUEST=Path('/run/rupert-surface/wake-request')

def read_wake_request(path=WAKE_REQUEST):
    """A doorbell ring asks for the screen (protocol/doorbell-v1.md): exactly b'ring', written by
    the session's user into a regular file. True only for that. The file is always removed.

    It wakes the screen as a tap does and selects nothing else: no level, no phase, no command.
    """
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:return False
    except OSError:
        path.unlink(missing_ok=True);return False
    try:
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=pwd.getpwnam('greetd').pw_uid or st.st_size!=4:return False
            return f.read(5)==b'ring'
    finally:path.unlink(missing_ok=True)

HOLD_REQUEST=Path('/run/rupert-surface/hold-request')

def read_hold_request(path=HOLD_REQUEST):
    """True for b'tv-hold', False for b'tv-done', None for nothing or anything else. Written by
    the session's user into a regular file, as the other mailboxes; always removed."""
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:return None
    except OSError:
        path.unlink(missing_ok=True);return None
    try:
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid!=pwd.getpwnam('greetd').pw_uid or st.st_size!=7:return None
            return {b'tv-hold':True,b'tv-done':False}.get(f.read(8))
    finally:path.unlink(missing_ok=True)

def battery_percent(root=Path('/sys/class/power_supply')):
    """For the hold's own record of what it costs; None where no gauge says."""
    for gauge in sorted(root.glob('*/capacity')):
        try:return int(gauge.read_text())
        except (OSError,ValueError):pass
    return None

def read_request(path=Path('/run/rupert-surface/brightness-request')):
    request=read_serial_request(path)
    return None if request is None else request[0]

def publish_brightness(phase="unknown",cfg=None,handled=(0,'none')):
    """Publish what the interface may read. cfg adds the configured durations, read-only;
    handled is (serial, 'applied' | 'failed' | 'none') for the last labelled request."""
    maximum=int((BACKLIGHT/'max_brightness').read_text())
    path=STATE.parent/'brightness.json'
    data={'version':1,'percent':max(1,(saved_brightness()*100+maximum//2)//maximum),'updated':int(time.time()),'phase':phase,
          'request_serial':handled[0],'request_result':handled[1]}
    if cfg is not None:
        for key in ('dim_seconds','off_seconds','battery_suspend_seconds'):data[key]=cfg[key]
    atomic(path,data)
    os.chmod(path,0o644)

def saved_brightness():
    maximum=int((BACKLIGHT/'max_brightness').read_text())
    try:value=json.loads(SAVED.read_text())['brightness']
    except (OSError,ValueError,KeyError,TypeError):value=int((BACKLIGHT/'brightness').read_text())
    if type(value) is not int:raise ValueError('brightness type')
    return max(1,min(value,maximum))

def restore():
    try:wayland(['wlopm','--on','DSI-1'])
    finally:
        (BACKLIGHT/'brightness').write_text(str(saved_brightness()))
        if STATE.parent.exists():atomic(STATE,{'version':1,'phase':'awake','monotonic_ms':int(time.monotonic()*1000)})

class Controller:
    def __init__(self):
        self.cfg=config();self.handled=(0,'none');self.phase='awake';self.last_activity=time.monotonic();self.idle=False;self.wake=False;self.stop=False;self.last_sleep=-1000;self.on_battery=None;self.supply_changed=time.monotonic()
        self.hold_until=0;self.held=False;self.hold_ended=None;self.hold_noted=0
        self.offset=time.clock_gettime(time.CLOCK_BOOTTIME)-time.monotonic()
    def transition(self,target):
        if target==self.phase:return
        if self.phase=='awake':atomic(SAVED,{'brightness':max(1,int((BACKLIGHT/'brightness').read_text()))})
        if target=='awake':restore()
        elif target=='dim':
            # From dark (plugged in while dark): the panel comes back on, at the dim level.
            if self.phase=='off':wayland(['wlopm','--on','DSI-1'])
            (BACKLIGHT/'brightness').write_text(str(max(1,saved_brightness()*self.cfg['dim_percent']//100)))
        else:
            wayland(['wlopm','--off','DSI-1'])
            if (BACKLIGHT/'bl_power').read_text().strip()!='4':raise RuntimeError('panel power-off not confirmed')
        self.phase=target
        print(json.dumps({'event':'display_power','phase':target}),flush=True)
    def hold(self,now,age):
        """Is the tablet held as the TV's remote; each change, and every ten minutes of it, is
        printed with the battery's level."""
        asked=read_hold_request()
        if asked is not None:self.hold_until=now+HOLD_LEASE if asked else now
        held=holding(age,self.hold_until-now)
        if held!=self.held or (held and now-self.hold_noted>=600):
            if held!=self.held:self.hold_ended=None if held else now
            self.held=held;self.hold_noted=now
            print(json.dumps({'event':'tv_hold','held':held,'idle_seconds':int(age),'battery_percent':battery_percent()}),flush=True)
        if age<self.cfg['dim_seconds']:self.hold_ended=None
        return held
    def run(self):
        deadline=time.monotonic()+30
        while True:
            try:
                h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text())
                if 0<=time.monotonic()-h['monotonic_ms']/1000<10:break
            except (OSError,ValueError,KeyError,TypeError):pass
            if time.monotonic()>deadline:raise RuntimeError('runtime not ready')
            time.sleep(1)
        self.last_activity=time.monotonic()
        account=pwd.getpwnam('greetd')
        child=subprocess.Popen(['swayidle','-w','timeout','1','echo rupert-idle','resume','echo rupert-active'],user=account.pw_uid,group=account.pw_gid,extra_groups=[],env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','XDG_RUNTIME_DIR':f'/run/user/{account.pw_uid}','WAYLAND_DISPLAY':'wayland-0'},stdout=subprocess.PIPE,bufsize=0,start_new_session=True)
        sel=selectors.DefaultSelector();sel.register(child.stdout,selectors.EVENT_READ)
        pending=b''
        signal.signal(signal.SIGTERM,lambda *_:setattr(self,'stop',True));signal.signal(signal.SIGUSR1,lambda *_:setattr(self,'wake',True))
        try:
            restore()
            while not self.stop and OVERRIDE.exists():
                if child.poll() is not None:raise RuntimeError('idle monitor exited')
                for key,_ in sel.select(timeout=1):
                    pending+=os.read(key.fd,4096)
                    while b'\n' in pending:
                        line,pending=pending.split(b'\n',1)
                        if line==b'rupert-active':self.idle=False;self.last_activity=time.monotonic()
                        elif line==b'rupert-idle':self.idle=True
                    if len(pending)>4096:raise RuntimeError('idle monitor output bounds')
                request=read_serial_request()
                if request is not None:
                    requested,serial=request
                    maximum=int((BACKLIGHT/'max_brightness').read_text())
                    self.transition('awake')
                    value=brightness_value(requested,maximum)
                    (BACKLIGHT/'brightness').write_text(str(value))
                    atomic(SAVED,{'brightness':value})
                    self.wake=True
                    # Report this request's result only after reading the driver back.
                    if serial is not None:
                        self.handled=(serial,'applied' if (BACKLIGHT/'brightness').read_text().strip()==str(value) else 'failed')
                if read_wake_request():
                    self.wake=True
                    print(json.dumps({'event':'wake_requested','reason':'doorbell'}),flush=True)
                now=time.monotonic();offset=time.clock_gettime(time.CLOCK_BOOTTIME)-now
                if self.wake or offset-self.offset>1:
                    self.wake=False;self.last_activity=now;self.idle=True;self.transition('awake')
                self.offset=offset
                if not self.idle:self.last_activity=now
                age=now-self.last_activity
                try:battery=Path('/sys/class/power_supply/sm5703-charger/online').read_text().strip()=='0'
                except OSError:battery=False
                if battery!=self.on_battery:
                    if self.on_battery is not None:
                        self.supply_changed=now
                        print(json.dumps({'event':'supply_changed','on_battery':battery,'idle_seconds':int(age)}),flush=True)
                    self.on_battery=battery
                held=self.hold(now,age)
                age=age_after_hold(age,self.cfg,None if self.hold_ended is None else now-self.hold_ended)
                shown=age_off_charger(age,self.cfg,now-self.supply_changed) if battery else age
                self.transition(phase_for(shown,self.cfg,battery and not held))
                atomic(STATE,{'version':1,'phase':self.phase,'monotonic_ms':int(now*1000)})
                publish_brightness(self.phase,self.cfg,self.handled)
                if not held and sleep_due(sleep_age(age,now-self.supply_changed),self.cfg,battery) and now-self.last_sleep>=60:
                    self.last_sleep=now
                    result=subprocess.run(['systemctl','--check-inhibitors=yes','suspend'],capture_output=True,timeout=20)
                    print(json.dumps({'event':'idle_suspend_requested','accepted':result.returncode==0}),flush=True)
        finally:
            sel.close()
            if child.poll() is None:os.killpg(child.pid,signal.SIGTERM)
            child.wait(timeout=10)
            restore()

if __name__=='__main__':
    import sys
    # The two models this policy has been run on. Both use the same panel and backlight path.
    assert Path('/proc/device-tree/model').read_bytes().rstrip(b'\0') in (b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)',b'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)')
    if len(sys.argv)>1 and sys.argv[1]=='--restore':restore()
    else:Controller().run()
