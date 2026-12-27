#!/bin/sh
# rupert-provision: first-start
# Phase 4, run as root on a new SM-T380 over the USB link. Read-only: it changes nothing.
# Arguments: EXPECTED_HOST, then one "PATH SHA256 MODE" argument per fleet fix.
# Prints KEY=VALUE lines only; no serial, address or MAC is printed (the serial's hash is
# compared on the Mac and kept out of the console).
set -u
host=${1:?expected host}; shift
echo "model=$(tr -d '\000' </proc/device-tree/model)"
echo "compatible=$(tr '\000' ' ' </proc/device-tree/compatible | awk '{print $1}')"
echo "soc_id=$(cat /sys/devices/soc0/soc_id 2>/dev/null || echo unreadable)"
echo "kernel=$(uname -r)"
echo "hostname=$(cat /etc/hostname)"
[ "$(cat /etc/hostname)" = "$host" ] && echo "hostname_expected=yes" || echo "hostname_expected=no"
s=$(tr ' ' '\n' </proc/cmdline | sed -n 's/^androidboot.serialno=//p' | head -n1)
if [ -n "$s" ]; then echo "serialno_sha256=$(printf %s "$s" | sha256sum | cut -c1-64)"; else echo "serialno_sha256=absent"; fi
# charge guard
mod=$(modinfo -F filename sm5703_charger 2>/dev/null)
echo "guard_srcversion=$(modinfo -F srcversion sm5703_charger 2>/dev/null || echo none)"
echo "guard_profile_in_tree=$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile 2>/dev/null || echo none)"
echo "guard_line=$(cat /sys/bus/i2c/devices/7-0049/protection 2>/dev/null | tr '\n' ' ' || echo none)"
echo "guard_module_file=$([ -n "$mod" ] && [ -f "$mod" ] && echo present || echo absent)"
echo "guard_kernel_complaints=$(journalctl -b -k --no-pager 2>/dev/null | grep -c -E 'Unknown symbol|CFI failure|disagrees about version|failed to validate module|charge protection prerequisites missing')"
# storage: the one-time growth ran
echo "root_size_kb=$(df -k / | awk 'NR==2{print $2}')"
echo "root_free_kb=$(df -k / | awk 'NR==2{print $4}')"
echo "grow_root_done=$([ -e /var/lib/rupert-grow-root.done ] && echo yes || echo no)"
# the speaker start level: a one-time unit after the greeter starts; wait for it (up to 4 min)
i=0
while [ ! -e /var/lib/rupert-speaker-level.done ] && [ $i -lt 48 ]; do
  systemctl is-failed --quiet rupert-speaker-level.service && break
  i=$((i+1)); sleep 5
done
echo "speaker_level_done=$([ -e /var/lib/rupert-speaker-level.done ] && echo yes || echo no)"
echo "greeter=$(loginctl list-sessions --no-legend 2>/dev/null | grep -q ' greetd ' && echo yes || echo no)"
echo "speaker_level_unit=$(systemctl show -p Result --value rupert-speaker-level.service 2>/dev/null)"
# every fleet fix is installed with the reviewed bytes and mode
n=0; bad=0
for fix in "$@"; do
  set -- $fix
  n=$((n+1))
  if [ -f "$1" ] && [ "$(sha256sum "$1" | cut -c1-64)" = "$2" ] && [ "$(stat -c %a "$1")" = "$3" ]; then
    echo "fix.$n=present"
  else
    echo "fix.$n=MISSING"; bad=$((bad+1))
  fi
done
echo "fixes_checked=$n"
echo "fixes_missing=$bad"
# the staged surface verifies; nothing is active yet
echo "stage_verifies=$( (cd /var/lib/rupert-surface-stage 2>/dev/null && sha256sum -c SHA256SUMS >/dev/null 2>&1) && echo yes || echo no)"
echo "surface_active=$([ -e /opt/rupert-surface ] && echo yes || echo no)"
# display, touch, battery, services
echo "display=$(cat /sys/class/drm/card*-DSI-1/status 2>/dev/null | head -n1)"
echo "touch_controller=$(grep -c 'Name="stmfts"' /proc/bus/input/devices)"
echo "battery_capacity=$(cat /sys/class/power_supply/sm5703-battery/capacity 2>/dev/null || echo na)"
echo "battery_temp_decic=$(cat /sys/class/power_supply/sm5703-battery/temp 2>/dev/null || echo na)"
echo "system_state=$(systemctl is-system-running 2>/dev/null)"
echo "failed_names=$(systemctl --failed --no-legend --plain 2>/dev/null | awk '{print $1}' | tr '\n' ' ')"
echo "failed_units=$(systemctl --failed --no-legend 2>/dev/null | grep -c .)"
echo "first_start_checks=done"
