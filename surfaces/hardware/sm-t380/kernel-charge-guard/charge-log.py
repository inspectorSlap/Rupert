#!/usr/bin/env python3
"""Read-only charge-rate and heat log for one physical moment on an SM-T380.

    charge-log.py LOG [MINUTES] [FAST_SECONDS]

Reads sysfs and the charger's register dump; writes nothing to the charger and
actuates nothing. One line a second until FAST_SECONDS after the supply first
changes (or from the start when it never does), then one line every ten
seconds, for MINUTES in all. A line starting "# ALERT" is written when the
pack or the gauge reads 45 C or more; the operator is then asked to unplug.
The guard itself stops charging at 40 C; this log only watches.
"""
import glob
import sys
import time

BATTERY = '/sys/class/power_supply/sm5703-battery/'
CHARGER = '/sys/class/power_supply/sm5703-charger/'
GUARD = '/sys/bus/i2c/devices/7-0049/protection'
REGISTERS = '/sys/kernel/debug/regmap/7-0049/registers'
ALERT_DECIC = 450


def read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ''


def number(path, divisor=1):
    text = read(path)
    try:
        return int(text) // divisor
    except ValueError:
        return 'na'


def registers():
    found = {}
    for line in read(REGISTERS).splitlines():
        key, _, value = line.partition(':')
        found[key.strip()] = value.strip()
    return found


def guard():
    return dict(pair.split('=', 1) for pair in read(GUARD).split() if '=' in pair)


def source():
    # The source detector's own words, shortened: USB0 HOST0 SDP0 DCP1.
    out = []
    for path in sorted(glob.glob('/sys/class/extcon/extcon*/state')):
        for line in read(path).splitlines():
            name, _, value = line.partition('=')
            out.append(name.replace('USB-HOST', 'HOST') + value)
    return ','.join(out) or 'na'


def hottest(prefix, zones):
    values = [number(path) for kind, path in zones if kind.startswith(prefix)]
    values = [v for v in values if v != 'na']
    return max(values) if values else 'na'


def line(started, zones):
    g = guard()
    r = registers()
    fields = [
        time.strftime('%H:%M:%S', time.gmtime()),
        't=%d' % (time.monotonic() - started),
        'cap=%s' % number(BATTERY + 'capacity'),
        'mv=%s' % number(BATTERY + 'voltage_now', 1000),
        'ma=%s' % number(BATTERY + 'current_now', 1000),
        'st=%s' % (read(BATTERY + 'status') or 'na'),
        'online=%s' % (read(CHARGER + 'online') or 'na'),
        'src=%s' % source(),
        'reason=%s' % g.get('reason', 'na'),
        'enabled=%s' % g.get('enabled', 'na'),
        'ceiling_ma=%s' % g.get('input_ceiling_ma', 'na'),
        'in_limit_ma=%s' % number(CHARGER + 'current_max', 1000),
        'chg_set_ma=%s' % number(CHARGER + 'constant_charge_current', 1000),
        'r0d=%s' % r.get('0d', 'na'),
        'r0f=%s' % r.get('0f', 'na'),
        'pack_dc=%s' % g.get('pack_candidate_decic', 'na'),
        'gauge_dc=%s' % g.get('gauge_decic', 'na'),
        'cpu_mc=%s' % hottest('cpu', zones),
        'cam_mc=%s' % hottest('camera', zones),
        'pmic_mc=%s' % hottest('pm8937', zones),
    ]
    return ' '.join(fields), g


def main():
    log = sys.argv[1]
    minutes = float(sys.argv[2]) if len(sys.argv) > 2 else 30
    fast = int(sys.argv[3]) if len(sys.argv) > 3 else 120
    zones = [(read(z + '/type'), z + '/temp')
             for z in sorted(glob.glob('/sys/class/thermal/thermal_zone*'))]
    started = time.monotonic()
    first = read(CHARGER + 'online')
    changed = None
    alerted = False
    with open(log, 'a', buffering=1) as out:
        out.write('# start utc=%s minutes=%g fast=%d online=%s\n'
                  % (time.strftime('%FT%TZ', time.gmtime()), minutes, fast, first))
        out.write('# registers ' + ' '.join('%s:%s' % kv for kv in sorted(registers().items())) + '\n')
        while time.monotonic() - started < minutes * 60:
            now = time.monotonic()
            text, g = line(started, zones)
            out.write(text + '\n')
            if changed is None and read(CHARGER + 'online') != first:
                changed = now
                out.write('# supply changed t=%d\n' % (now - started))
            for key in ('pack_candidate_decic', 'gauge_decic'):
                try:
                    hot = int(g.get(key, '')) >= ALERT_DECIC
                except ValueError:
                    hot = False
                if hot and not alerted:
                    alerted = True
                    out.write('# ALERT %s=%s at or above 45 C: ask the operator to unplug\n'
                              % (key, g[key]))
            quick = now - (changed if changed is not None else started) < fast
            time.sleep(max(0.0, (1 if quick else 10) - (time.monotonic() - now)))
        out.write('# registers ' + ' '.join('%s:%s' % kv for kv in sorted(registers().items())) + '\n')
        out.write('# end utc=%s\n' % time.strftime('%FT%TZ', time.gmtime()))


if __name__ == '__main__':
    main()
