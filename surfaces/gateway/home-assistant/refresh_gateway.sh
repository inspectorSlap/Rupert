#!/bin/sh
# Guarded refresh of gateway code that is already installed. Nothing is switched on or off.
#
#   sh refresh_gateway.sh STAGE LABEL
#
# For a gateway that already runs and needs newer builds of its own modules. STAGE holds
# reviewed files with their SHA256SUMS. Of protocol_validators.py, server.py, room.py,
# light_groups.py, room_lights.py, doorbell.py, doorbell_call.py, tv.py, tv_text.py, the TV
# titles' modules (tv_launch.py, catalogue.py, a catalogue_NAME.py beside it, tv_helper_endpoint.py, tv_titles.py and the
# reviewed launch table tv-titles/launch-table.json), light_actions.py, light_trace.py, lighting.py,
# rupertlife.py, network.py, display_cache.py and the
# capability registry capabilities/*.py (one module per capability, staged as
# capabilities/NAME.py) it replaces those that are staged, already installed and different. protocol_validators.py (the validators generated from
# protocol/schemas, which server.py and the modules that read files import), room.py (the room
# description, room-v1), room_lights.py (room-lights-v1), doorbell.py (doorbell-v1),
# doorbell_call.py (doorbell-call-v1), tv_text.py (the keyboard path to a TV, tv-text-v1), the TV
# titles' modules and launch table (tv-titles-v1) and the capabilities/ modules are the only ones
# it also adds when staged and not installed yet (the capabilities/ and tv-titles/ directories,
# root 755, with them); it adds no other module,
# touches no drop-in and no private file, and the command any gateway runs is unchanged. A
# staged server.py that imports protocol_validators, room or capabilities is refused unless the
# module is staged with it or already installed, and code that cannot read the room file of a
# gateway started with --room is refused too.
#
# Every gateway that runs this code is checked and watched: the existing
# gateway (rupert-gateway) and each room instance install_room_instance.sh made (the units
# rupert-gateway-ROOM.service whose first line is its marker; they are PartOf the existing
# gateway, so its restart restarts them). Once the existing gateway was adopted as a room
# instance (install_room_instance.sh --adopt-existing) its unit is only their anchor: it must
# stay active, and runs no code to check. It refuses a staged server.py that does not know an
# option any of them runs with, and code that would leave a gateway running --doorbell without
# doorbell_call.py (server.py imports it there).
#
# LABEL names this refresh (lower-case letters, digits and hyphens, for example the short
# revision). Replaced files are backed up in /opt/rupert-gateway/before-refresh-LABEL and a
# 300-second rollback is armed before anything changes. The gateway restarts once. Then every
# gateway that was active before is watched: active at every look, the same command, no restart
# by systemd, listening on its port at the end, "gateway_listening" in its log, no 401 or 403
# from Home Assistant, a lamp read for a lamp gateway and the doorbell's subscription for a
# doorbell gateway. Only if all of them pass is the rollback stopped (KEPT). Otherwise it says
# NOT KEPT, which gateway failed and why, and restores the previous files at once (ROLLED
# BACK); the armed rollback stays as a second chance if that restore cannot run. A room
# instance that was not active before the refresh is named and not watched.
set -eu
stage=${1:?reviewed staging directory required}
label=${2:?a label for this refresh is required}
wait_seconds=${RUPERT_WAIT:-30}
case "$label" in ''|-*|*-|*[!abcdefghijklmnopqrstuvwxyz0123456789-]*) echo 'label must be lower-case letters, digits and hyphens' >&2; exit 2 ;; esac
test "${#label}" -le 24
case "$wait_seconds" in ''|*[!0-9]*) echo 'RUPERT_WAIT must be whole seconds' >&2; exit 2 ;; esac
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
# The checks import the code; they must leave nothing behind in /opt/rupert-gateway.
export PYTHONDONTWRITEBYTECODE=1
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root; id "$account" >/dev/null
systemctl is-active --quiet rupert-gateway
(cd "$stage" && sha256sum -c SHA256SUMS)
command_of() {  # $1 = a unit: the command it runs now, as systemd resolved it from every drop-in
 systemctl show "$1" -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p'
}
# Every gateway that runs this code: the existing one and the room instances. Once the existing
# gateway was adopted as a room instance (install_room_instance.sh --adopt-existing), its unit is
# the anchor: it runs nothing, stays active, and its restart restarts the instances.
units=rupert-gateway
anchor=/etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf
if [ "$(command_of rupert-gateway)" = /bin/true ] && [ -f "$anchor" ] && [ ! -L "$anchor" ]; then units=; fi
for file in /etc/systemd/system/rupert-gateway-*.service; do
 [ -f "$file" ] && [ ! -L "$file" ] || continue
 room=${file##*/rupert-gateway-}; room=${room%.service}
 case "$room" in ''|*[!abcdefghijklmnopqrstuvwxyz]*) continue ;; esac
 [ "$(sed -n 1p "$file")" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $room" ] || continue
 units="$units rupert-gateway-$room"
done
# What each runs now and how often systemd restarted it, a file each, in a private scratch directory.
scratch=$(mktemp -d); chmod 700 "$scratch"; trap 'rm -rf "$scratch"' EXIT
commands=; watched=; unwatched=
for unit in $units; do
 running=$(command_of "$unit")
 printf '%s\n' "$running" > "$scratch/$unit.command"
 case "$running" in
  '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*) ;;
  *) echo "the command $unit runs is not the Rupert gateway" >&2; exit 1 ;;
 esac
 commands="$commands$running
"
 if systemctl is-active --quiet "$unit"; then watched="$watched $unit"; else unwatched="$unwatched $unit"; fi
done
# What to replace: staged, named in the checksums, already installed, and different. What to
# add: protocol_validators.py, room.py, room_lights.py, doorbell.py, doorbell_call.py, tv_text.py,
# a TV titles module or its launch table, or a capabilities/ module, staged and named, where
# none is installed.
files=; replaced=; added=
known="protocol_validators.py network.py display_cache.py rupertlife.py light_trace.py light_actions.py lighting.py light_groups.py room_lights.py doorbell.py doorbell_call.py tv.py tv_text.py tv_power.py tv-titles/launch-table.json tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py room.py capabilities/__init__.py capabilities/transport.py capabilities/lights.py capabilities/light_groups.py capabilities/room_lights.py capabilities/tv.py capabilities/rupertlife.py capabilities/doorbell.py capabilities/tv_text.py capabilities/tv_titles.py comms_client.py capabilities/comms.py home_data_topics.py home_data.py capabilities/home_data.py groceries_house.py groceries.py capabilities/groceries.py house.py capabilities/house.py saved_scenes.py capabilities/scene_save.py capabilities/recipes.py server.py"
# Another source of titles (catalogue_NAME.py beside catalogue.py), when one is staged: right after it, because it imports it.
for extra in "$stage"/catalogue_*.py; do
 [ -f "$extra" ] || continue
 extra=${extra##*/}; case "${extra%.py}" in *[!a-z0-9_]*) echo "not a name for a source of titles: $extra" >&2; exit 1 ;; esac
 known=$(printf '%s' "$known" | sed "s/ catalogue\.py / catalogue.py $extra /")
done
for file in $known; do
 [ -f "$stage/$file" ] && [ ! -L "$stage/$file" ] || continue
 grep -q "  $file\$" "$stage/SHA256SUMS"
 if [ ! -f "/opt/rupert-gateway/$file" ]; then
  case "$file" in protocol_validators.py|room.py|room_lights.py|doorbell.py|doorbell_call.py|tv_text.py|tv_power.py|tv-titles/launch-table.json|tv_launch.py|catalogue.py|catalogue_[a-z]*.py|tv_helper_endpoint.py|tv_titles.py|capabilities/__init__.py|capabilities/transport.py|capabilities/lights.py|capabilities/light_groups.py|capabilities/room_lights.py|capabilities/tv.py|capabilities/rupertlife.py|capabilities/doorbell.py|capabilities/tv_text.py|capabilities/tv_titles.py|comms_client.py|capabilities/comms.py|home_data_topics.py|home_data.py|capabilities/home_data.py|groceries_house.py|groceries.py|capabilities/groceries.py|house.py|capabilities/house.py|saved_scenes.py|capabilities/scene_save.py|capabilities/recipes.py) ;; *) continue ;; esac
  files="$files $file"; added="$added $file"; continue
 fi
 cmp -s "$stage/$file" "/opt/rupert-gateway/$file" || { files="$files $file"; replaced="$replaced $file"; }
done
# A staged file this list does not know is refused, never skipped: lighting.py and rupertlife.py
# stayed a revision behind for two days that way (found 2026-12-12).
for file in $(sed 's/^[0-9a-f]*  //' "$stage/SHA256SUMS"); do
 case " $known " in *" $file "*) ;; *) echo "this installer does not know $file: nothing changed" >&2; exit 1 ;; esac
done
if [ -z "$files" ]; then echo 'the installed gateway code is already this' >&2; exit 1; fi
# The registry's directory is root's own, never a link: modules are put into it by name.
[ ! -L /opt/rupert-gateway/capabilities ] || { echo 'the capabilities directory is a link' >&2; exit 1; }
if [ -e /opt/rupert-gateway/capabilities ]; then [ "$(stat -c '%u %a' /opt/rupert-gateway/capabilities)" = '0 755' ] || { echo 'the capabilities directory is not root 755' >&2; exit 1; }; fi
# The launch table's directory likewise.
[ ! -L /opt/rupert-gateway/tv-titles ] || { echo 'the tv-titles directory is a link' >&2; exit 1; }
if [ -e /opt/rupert-gateway/tv-titles ]; then [ "$(stat -c '%u %a' /opt/rupert-gateway/tv-titles)" = '0 755' ] || { echo 'the tv-titles directory is not root 755' >&2; exit 1; }; fi
for file in server.py lighting.py light_actions.py light_trace.py; do test -f "/opt/rupert-gateway/$file"; done
case "$commands" in *--tv-config*) test -f /opt/rupert-gateway/tv.py ;; esac
# A gateway given the keyboard path (--tv-text) keeps its module: staged or installed.
case "$commands" in *--tv-text*) [ -f /opt/rupert-gateway/tv_text.py ] || [ -f "$stage/tv_text.py" ] || { echo 'a gateway runs with --tv-text and tv_text.py is neither installed nor staged' >&2; exit 1; } ;; esac
# A gateway given TV titles (--tv-titles) keeps every piece of them: staged or installed.
case "$commands" in *--tv-titles*) for piece in tv-titles/launch-table.json tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py capabilities/tv_titles.py; do
  [ -f "/opt/rupert-gateway/$piece" ] || [ -f "$stage/$piece" ] || { echo "a gateway runs with --tv-titles and $piece is neither installed nor staged" >&2; exit 1; }
 done ;; esac
case "$commands" in *--light-group*) test -f /opt/rupert-gateway/light_groups.py ;; esac
# The code as it will be (staged files over the installed ones) must import on this Python,
# and its server.py must know every option any gateway already runs with.
python3 - "$stage" "$commands" $files <<'PY'
import sys
stage,commands,files=sys.argv[1],sys.argv[2],sys.argv[3:]
sys.path[:0]=[stage,'/opt/rupert-gateway']
import server,inspect
source=inspect.getsource(server)
# The four required options are added in a loop by bare name; the rest are spelled out.
assert "for name in ('credentials','interface','cert','key')" in source
for running in commands.split('\n'):
    for word in running.split():
        if word.startswith('--') and word[2:] not in ('credentials','interface','cert','key'):
            assert "'"+word+"'" in source,'server.py does not know '+word
if '--home-assistant-config' in commands:import lighting,light_actions
if '--tv-config' in commands:import tv
if 'tv_text.py' in files or '--tv-text' in commands:import tv_text
def titles():
    """The TV titles' modules import, and the launch table as it will be is one they take."""
    import os,tv_launch,catalogue,tv_helper_endpoint,tv_titles
    table='tv-titles/launch-table.json'
    tv_launch.load(os.path.join(stage if table in files else '/opt/rupert-gateway',table))
if any(name in files for name in ('tv-titles/launch-table.json','tv_launch.py','catalogue.py','tv_helper_endpoint.py','tv_titles.py')) or '--tv-titles' in commands:titles()
if 'room_lights.py' in files or '--room-lights' in commands:import room_lights
# A gateway started from its room file: the code as it will be reads that file, and every file
# it names, as the gateway will when it restarts (room.describe; nothing private is printed).
import argparse
for running in commands.split('\n'):
    words=running.split()
    if '--room' in words[:-1]:
        import room
        try:description=room.describe(argparse.Namespace(room=words[words.index('--room')+1]))
        except ValueError as error:raise AssertionError('a gateway\'s room file is not one this code takes') from None
        # The modules its capabilities need, as the options above import them.
        if description['lights'] is not None:import lighting,light_actions
        if description['light-groups'] is not None:import light_groups
        if description['room-lights'] is not None:import room_lights
        if description['tv'] is not None:import tv
        if description.get('tv-text') is not None:import tv_text
        if description.get('tv-titles') is not None:titles()
        if description['doorbell'] is not None:import doorbell,doorbell_call
        if description.get('comms') is not None or description.get('recipes') is not None:import comms_client
        if description.get('home-data') is not None:import home_data
        if description.get('groceries') is not None:import groceries
        if description.get('house') is not None:import house
if 'doorbell.py' in files or '--doorbell' in commands:import doorbell
# The call's module: stdlib only at import (aiortc only in a call's own worker process).
if 'doorbell_call.py' in files or '--doorbell' in commands:import doorbell_call
if '--light-group' in commands:
    import light_groups
    if '--light-group-entity' in commands:assert light_groups.valid_request('power',True)
for name in files:
    # A capabilities/ module by its package name (capabilities/__init__.py is the package).
    module=sys.modules.get(name[:-3].replace('/','.').removesuffix('.__init__'))
    assert module is None or module.__file__.startswith(stage+'/'),name+' was not taken from the staging directory'
# The generated validators, where the code imports them: staged or installed, never from elsewhere.
module=sys.modules.get('protocol_validators')
assert module is None or module.__file__.startswith((stage+'/','/opt/rupert-gateway/')),'protocol_validators.py is neither staged nor installed'
PY
backup=/opt/rupert-gateway/before-refresh-$label
test ! -e "$backup"
install -d -o root -g root -m700 "$backup"
for file in $replaced; do
 case "$file" in */*) install -d -o root -g root -m700 "$backup/${file%/*}" ;; esac
 cp -p "/opt/rupert-gateway/$file" "$backup/$file"
done
# One name a line: the files put back by the restore, and the ones it removes again.
for file in $replaced; do echo "$file"; done > "$backup/files"
for file in $added; do echo "$file"; done > "$backup/added"
# The capabilities/ directory, when this refresh makes it: the restore removes it again once empty.
case "$added" in *capabilities/*) [ -e /opt/rupert-gateway/capabilities ] || : > "$backup/added-directory" ;; esac
case "$added" in *tv-titles/*) [ -e /opt/rupert-gateway/tv-titles ] || : > "$backup/added-titles-directory" ;; esac
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in /opt/rupert-gateway/before-refresh-*) ;; *) echo 'not a refresh backup directory' >&2; exit 1 ;; esac
# A gateway that runs with an option the previous server.py does not know would not start on
# it: a room moved to its room file (--room) since this refresh. Its --update is undone first.
if grep -qx server.py "$backup/files"; then
 for unit in rupert-gateway $(for f in /etc/systemd/system/rupert-gateway-*.service; do r=${f##*/rupert-gateway-}; r=${r%.service}; [ "$(sed -n 1p "$f" 2>/dev/null)" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $r" ] && echo "rupert-gateway-$r"; done); do
  for word in $(systemctl show "$unit" -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p'); do
   case "$word" in --credentials|--interface|--cert|--key) ;; --*) grep -qF "'$word'" "$backup/server.py" || { echo "refusing: $unit runs with $word, which the previous server.py does not know; undo the change that gave it $word first (for --room: that room's --update restore.sh)" >&2; exit 1; } ;; esac
  done
 done
fi
while IFS= read -r file; do
 case "$file" in catalogue_*/*) echo 'unexpected file name in the backup' >&2; exit 1 ;; protocol_validators.py|server.py|room.py|light_groups.py|room_lights.py|doorbell.py|doorbell_call.py|tv.py|tv_text.py|tv_power.py|tv-titles/launch-table.json|tv_launch.py|catalogue.py|catalogue_[a-z]*.py|tv_helper_endpoint.py|tv_titles.py|light_actions.py|light_trace.py|lighting.py|rupertlife.py|network.py|display_cache.py|capabilities/__init__.py|capabilities/transport.py|capabilities/lights.py|capabilities/light_groups.py|capabilities/room_lights.py|capabilities/tv.py|capabilities/rupertlife.py|capabilities/doorbell.py|capabilities/tv_text.py|capabilities/tv_titles.py|comms_client.py|capabilities/comms.py|home_data_topics.py|home_data.py|capabilities/home_data.py|groceries_house.py|groceries.py|capabilities/groceries.py|house.py|capabilities/house.py|saved_scenes.py|capabilities/scene_save.py|capabilities/recipes.py) ;; *) echo 'unexpected file name in the backup' >&2; exit 1 ;; esac
 install -o root -g root -m644 "$backup/$file" "/opt/rupert-gateway/$file.restore"
 mv "/opt/rupert-gateway/$file.restore" "/opt/rupert-gateway/$file"
done < "$backup/files"
# A module the refresh added is removed again; only protocol_validators.py, room.py,
# room_lights.py, doorbell.py, doorbell_call.py, tv_text.py, the TV titles' modules and launch table,
# comms_client.py, home_data.py, home_data_topics.py, groceries.py, groceries_house.py, house.py
# and the capabilities/ modules are ever added, and the capabilities/ and tv-titles/ directories
# with them when the refresh made them.
if [ -f "$backup/added" ]; then
 while IFS= read -r file; do
  case "$file" in catalogue_*/*) echo 'unexpected file name in the backup' >&2; exit 1 ;; protocol_validators.py|room.py|room_lights.py|doorbell.py|doorbell_call.py|tv_text.py|tv_power.py|tv-titles/launch-table.json|tv_launch.py|catalogue.py|catalogue_[a-z]*.py|tv_helper_endpoint.py|tv_titles.py|capabilities/__init__.py|capabilities/transport.py|capabilities/lights.py|capabilities/light_groups.py|capabilities/room_lights.py|capabilities/tv.py|capabilities/rupertlife.py|capabilities/doorbell.py|capabilities/tv_text.py|capabilities/tv_titles.py|comms_client.py|capabilities/comms.py|home_data_topics.py|home_data.py|capabilities/home_data.py|groceries_house.py|groceries.py|capabilities/groceries.py|house.py|capabilities/house.py|saved_scenes.py|capabilities/scene_save.py|capabilities/recipes.py) ;; *) echo 'unexpected file name in the backup' >&2; exit 1 ;; esac
  rm -f "/opt/rupert-gateway/$file"
 done < "$backup/added"
fi
if [ -f "$backup/added-directory" ] && [ -d /opt/rupert-gateway/capabilities ] && [ -z "$(ls -A /opt/rupert-gateway/capabilities)" ]; then rmdir /opt/rupert-gateway/capabilities; fi
if [ -f "$backup/added-titles-directory" ] && [ -d /opt/rupert-gateway/tv-titles ] && [ -z "$(ls -A /opt/rupert-gateway/tv-titles)" ]; then rmdir /opt/rupert-gateway/tv-titles; fi
# The room instances are PartOf this unit: they restart with it.
systemctl restart rupert-gateway
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit="rupert-gateway-refresh-$label-rollback" --on-active=300s /bin/sh "$backup/restore.sh"
# The list is in import order and server.py is last: each file is replaced after the modules it imports.
case "$files" in *capabilities/*) install -d -o root -g root -m755 /opt/rupert-gateway/capabilities ;; esac
case "$files" in *tv-titles/*) install -d -o root -g root -m755 /opt/rupert-gateway/tv-titles ;; esac
for file in $files; do
 install -o root -g root -m644 "$stage/$file" "/opt/rupert-gateway/$file.next"
 mv "/opt/rupert-gateway/$file.next" "/opt/rupert-gateway/$file"
done
since=$(date '+%Y-%m-%d %H:%M:%S')
systemctl restart rupert-gateway
echo "Refreshed:$files. Watching$watched for $wait_seconds seconds before keeping it."
for unit in $unwatched; do echo "Not watched: $unit was not active before the refresh."; done

listening() {  # $1 = a gateway command: does anything answer on its address and port?
 python3 - "$1" <<'PY'
import socket,sys
sys.path[:0]=['/opt/rupert-gateway']
words=sys.argv[1].split()
def option(name,default=None):
    return words[words.index(name)+1] if name in words[:-1] else default
try:
    if option('--bind-interface'):
        from network import interface_ipv4
        host=interface_ipv4(option('--bind-interface'))
    else:host=option('--bind','127.0.0.1')
    with socket.create_connection((host,int(option('--port','9443'))),timeout=3):pass
except Exception:sys.exit(1)
PY
}
not_ready() {  # $1 = a unit, $2 = its command: why its log since the restart does not show a working gateway, or nothing
 log=$(journalctl -u "$1" --since "$since" -o cat --no-pager 2>/dev/null | sed -n '/"event": *"gateway_listening"/,$p')
 [ -n "$log" ] || { echo 'it never logged that it was listening'; return 0; }
 if printf '%s\n' "$log" | grep -Eq '"http_status": *40[13]'; then echo 'Home Assistant refused its token (401 or 403)'; return 0; fi
 # What the gateway has: from its options, or from its room file (lights: lamps read one by
 # one; room lights do not log that read).
 has=$(python3 - "$2" <<'PY'
import json,sys
words=sys.argv[1].split()
if '--room' in words[:-1]:
    caps=json.load(open(words[words.index('--room')+1]))['capabilities']
    print(' '.join([k for k in ('lights','doorbell') if k in caps]+(['tv_text'] if caps.get('tv',{}).get('tv_text') is True else [])+(['tv_titles'] if caps.get('tv',{}).get('titles') is True else [])))
else:
    print(' '.join((['lights'] if '--home-assistant-config' in words and '--room-lights' not in words else [])+(['doorbell'] if '--doorbell' in words else [])+(['tv_text'] if '--tv-text' in words else [])+(['tv_titles'] if '--tv-titles' in words else [])))
PY
)
 case " $has " in
  *' lights '*) printf '%s\n' "$log" | grep -q '"stage": *"ha_state_read"' || { echo 'no lamp read from Home Assistant succeeded'; return 0; } ;;
 esac
 case " $has " in
  *' doorbell '*) printf '%s\n' "$log" | grep '"event": *"doorbell_trace"' | grep '"stage": *"available"' | grep -q '"available": *true' || { echo 'the doorbell did not subscribe to Home Assistant'; return 0; } ;;
 esac
 # A gateway given the keyboard path still takes it (it logs on or off, nothing of the file).
 case " $has " in
  *' tv_text '*) journalctl -u "$1" --since "$since" -o cat --no-pager 2>/dev/null | grep -Eq '"event": *"tv_text", *"state": *"on"' || { echo 'the keyboard path to the TV is off (tvtext.json not taken)'; return 0; } ;;
 esac
 # A gateway given TV titles still has them: its helper listener came up (it says so after it
 # listens; a titles file it does not take, or a port it cannot bind, never gets that far).
 case " $has " in
  *' tv_titles '*) printf '%s\n' "$log" | grep -Eq '"event": *"tv_titles", *"state": *"listening"' || { echo 'the TV titles are off (tvtitles.json not taken, or the helper port not bound)'; return 0; } ;;
 esac
}
# Kept only if every watched gateway is up with the same command at every look, systemd never
# had to restart any of them, and at the end each is listening and its log shows it working.
for unit in $watched; do systemctl show "$unit" -p NRestarts --value > "$scratch/$unit.restarts"; done
elapsed=0; failed=; why=
while :; do
 # The existing gateway's unit stays active, whether it runs the bedroom or is the anchor.
 systemctl is-active --quiet rupert-gateway || { failed=rupert-gateway; why='it did not stay up'; break; }
 for unit in $watched; do
  if ! systemctl is-active --quiet "$unit"; then why='it did not stay up'
  elif [ "$(command_of "$unit")" != "$(cat "$scratch/$unit.command")" ]; then why='it came back with another command'
  elif [ "$(systemctl show "$unit" -p NRestarts --value)" != "$(cat "$scratch/$unit.restarts")" ]; then why='systemd had to restart it'
  fi
  [ -z "$why" ] || { failed=$unit; break; }
 done
 [ -z "$failed" ] || break
 [ "$elapsed" -lt "$wait_seconds" ] || break
 sleep 2; elapsed=$((elapsed + 2))
done
if [ -z "$failed" ]; then
 for unit in $watched; do
  before=$(cat "$scratch/$unit.command")
  if ! listening "$before"; then why='it is not listening on its port'
  else why=$(not_ready "$unit" "$before"); fi
  [ -z "$why" ] || { failed=$unit; break; }
 done
fi
if [ -n "$failed" ]; then
 echo "NOT KEPT. $failed did not work with the refreshed code: $why."
 echo 'Restoring the previous files now.'
 if sh "$backup/restore.sh"; then
  systemctl stop "rupert-gateway-refresh-$label-rollback.timer"
  echo 'ROLLED BACK. The previous files are back and the gateways restarted with them.'
 else
  echo 'The restore did not finish; the armed rollback runs it again within 300 seconds.' >&2
 fi
 exit 1
fi
systemctl stop "rupert-gateway-refresh-$label-rollback.timer"
echo "KEPT. Every watched gateway ($(echo $watched)) stayed up with the refreshed code and the same command."
echo "Manual rollback later: sh $backup/restore.sh"
