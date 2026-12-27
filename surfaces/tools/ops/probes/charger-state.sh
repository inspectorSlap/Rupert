#!/bin/sh
# Read-only: charger and battery state on a tablet (the charger's registers through debugfs,
# every power-supply property, the charge guard and the profile in the device tree, the charger
# module and its hash, thermal zones, load and backlight). Reads only; changes nothing. As root:
#   tools/ops/tablet-ssh UNIT < tools/ops/probes/charger-state.sh
# Moved from the scratchpad chg.sh.
tr -d '\000' </proc/device-tree/model; echo
R=/sys/kernel/debug/regmap/7-0049/registers; [ -r $R ] && { printf 'charger regs: '; awk '{a=$1; sub(":","",a); n=strtonum("0x" a)} n>=0x0c && n<=0x17 {printf "%s=%s ", a, $2}' $R 2>/dev/null || grep -E '^(0c|0d|0e|0f|1[0-7]):' $R | tr '\n' ' '; echo; } || echo "no charger regmap"
grep -E '^(0c|0d|0e|0f|10|11|12|13|14|15|16|17):' $R 2>/dev/null | tr '\n' ' '; echo
for p in /sys/class/power_supply/*; do printf '%s:' "$(basename $p)"; for f in status health online present capacity voltage_now current_now temp charge_type input_current_limit constant_charge_current constant_charge_voltage charge_full_design voltage_max_design technology; do [ -r $p/$f ] && printf ' %s=%s' $f "$(cat $p/$f 2>/dev/null)"; done; echo; done
echo "guard: $(cat /sys/bus/i2c/devices/7-0049/protection 2>/dev/null | tr '\n' ' ' || echo none)"; [ -e /sys/bus/i2c/devices/7-0049/protection ] || echo "guard node absent"
echo "charge profile in tree: $(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile 2>/dev/null || echo none)"
modinfo sm5703_charger 2>/dev/null | grep -E '^(filename|srcversion|vermagic)' | awk '{print $1, $2}' | tr '\n' ' '; echo; sha256sum $(modinfo -F filename sm5703_charger 2>/dev/null) 2>/dev/null | cut -c1-16
for z in /sys/class/thermal/thermal_zone*; do printf '%s=%s ' "$(cat $z/type)" "$(cat $z/temp)"; done; echo
echo "uptime $(cut -d' ' -f1 /proc/uptime) load $(cut -d' ' -f1-3 /proc/loadavg) backlight $(cat /sys/class/backlight/*/brightness)"
