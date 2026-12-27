#!/bin/sh
# rupert-provision: surface-token
# Phase 7, run as root. Writes this unit's new gateway token, and nothing else, to standard
# output. The provisioner only ever runs this as the first half of a pipe whose second half is
# the enrolment command on the gateway host: the Mac never reads, prints or stores it.
# Argument: ROOM.
set -eu
room=${1:?room}
case "$room" in ''|*[!a-z]*) exit 2 ;; esac
exec python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["token"])' \
  "/var/lib/rupert-provision/stage-$room/client.json"
