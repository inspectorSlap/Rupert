#!/bin/sh
# rupert-provision: surface-install
# Phase 7, run as root. Switches the surface on from the stage surface-stage.sh made:
# install-unit.sh (it arms its own 10-minute rescue that restores the normal login), then
# accept-unit.sh, which disarms the rescue only when the surface is seen running (tried up to
# three times; a failed try changes nothing). Then: the runtime holds a connection to its
# room's gateway port, and the staged copy of the credential is removed (the installed copy
# is /etc/rupert-surface/client.json). Arguments: ROOM PORT.
# Undo: /opt/rupert-surface/restore-login.sh (and the enrolment's undo on the gateway host).
set -u
room=${1:?room}; port=${2:?port}
case "$room" in ''|*[!a-z]*) echo "install=bad-room"; exit 2 ;; esac
stage=/var/lib/rupert-provision/stage-$room
if [ -e /opt/rupert-surface/rupert-surface ] && ! systemctl is-active --quiet rupert-surface-install-rescue.timer; then
  echo "install=already-installed-and-accepted"
else
  if [ ! -e /opt/rupert-surface ]; then
    sh "$stage/install-unit.sh" "$stage" 2>&1 | tail -n 3 | sed 's/^/install-unit: /'
    [ -e /opt/rupert-surface/rupert-surface ] || { echo "install=install-unit-refused"; exit 1; }
  fi
  kept=no
  for try in 1 2 3; do
    sleep 15
    if sh /var/lib/rupert-provision/stage-$room/accept-unit.sh > /run/rupert-accept.out 2>&1; then
      kept=yes; tail -n 2 /run/rupert-accept.out | sed 's/^/accept-unit: /'; break
    fi
    echo "accept_try_$try=not-yet: $(tail -n 1 /run/rupert-accept.out)"
  done
  rm -f /run/rupert-accept.out
  [ "$kept" = yes ] || { echo "install=NOT-KEPT (the rescue restores the normal login within 10 minutes)"; exit 1; }
  echo "install=kept"
fi
n=0; i=0
while [ $i -lt 10 ]; do
  pid=$(pgrep -u greetd -x rupert-surface | head -n1)
  [ -n "$pid" ] && n=$(ss -tnpH state established "( dport = :$port )" 2>/dev/null | grep -c "pid=$pid,") || n=0
  [ "$n" -gt 0 ] && break
  i=$((i+1)); sleep 3
done
echo "gateway_connections=$n"
echo "unit_summary=$(/usr/bin/python3 /opt/rupert-surface/unit.py summary /etc/rupert-surface/unit.json 2>/dev/null || echo none)"
if [ -f "$stage/client.json" ] && [ -f /etc/rupert-surface/client.json ] && cmp -s "$stage/client.json" /etc/rupert-surface/client.json; then
  rm -f "$stage/client.json"
fi
echo "staged_credential_removed=$([ -e "$stage/client.json" ] && echo no || echo yes)"
