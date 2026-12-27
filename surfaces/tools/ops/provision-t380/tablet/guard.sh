#!/bin/sh
# rupert-provision: guard
# --guard, run as root. One reading of the charging guard and the battery. Reads only.
echo "guard_line=$(cat /sys/bus/i2c/devices/7-0049/protection 2>/dev/null | tr '\n' ' ')"
ua=$(cat /sys/class/power_supply/sm5703-battery/current_now 2>/dev/null)
echo "battery_ma=$(( ${ua:-0} / 1000 ))"
echo "battery_capacity=$(cat /sys/class/power_supply/sm5703-battery/capacity 2>/dev/null || echo na)"
