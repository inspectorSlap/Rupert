#!/bin/sh
# Guarded installation of a SECOND gateway instance, for one more room, beside the gateway
# that already runs. The existing gateway, its unit, its drop-ins and /etc/rupert-gateway are
# read and never written.
#
#   sudo sh install_room_instance.sh ROOM PORT STAGE
#   sudo sh install_room_instance.sh --first-device DEVICE ROOM PORT STAGE < token
#   sudo sh install_room_instance.sh --update ROOM STAGE
#   sudo sh install_room_instance.sh --enrol-device DEVICE ROOM < token
#   sudo sh install_room_instance.sh --unenrol-device DEVICE ROOM
#   sudo sh install_room_instance.sh --switch-device DEVICE FROM TO
#   sudo sh install_room_instance.sh --remove ROOM
#   sudo sh install_room_instance.sh --adopt-existing ROOM
#
# ROOM is one lower-case word (letters only, at most 24), for example familyroom. PORT is the
# TCP port the room's tablet connects to: 1024 to 65535, not 9443 (the existing gateway), not
# 8123 (Home Assistant) and not a port anything is listening on or another instance is
# configured for.
#
# STAGE holds, each named in its SHA256SUMS, one of two kinds of description of the room:
#
#   a room file (protocol/room-v1.md), as an instance installed by this installer now has:
#     room.json      the room's capabilities and their settings, not secret: its "room" is ROOM,
#                    its "state" /var/lib/rupert-gateway-ROOM-cache, its lamp group's id ROOM,
#                    its files the fixed names below; it never asks the TV to be polled
#     interface.json the interface a tablet is shown first
#   or the options it had before room.json (still taken, and turned into a room file):
#     room.json      the interface a tablet is shown first
#     instance.env   plain KEY=value lines, none of them secret; see below
#
# and with either:
#   devices.json   the room's own tablet credential              (owner-only, never in Git)
#   lights.json    the room's own lamps and Home Assistant token  (owner-only, never in Git);
#                  with a room file and a lamp group, also its room entity (group_entity)
#   tv.json        the room's own TV and Home Assistant token     (owner-only, never in Git);
#                  not staged for a room file without the tv capability: a room of lights only
#   adapter.json   optional: the read-only RupertLife adapter     (owner-only, never in Git)
#   room-scenes.json  optional: the room's whole-room scenes (not secret; nobody but its
#                  owner may write it). Staged exactly when instance.env has ROOM_SCENES.
#   room-lights.json  optional: the room's independent lights and scenes (room-lights-v1; not
#                  secret; nobody but its owner may write it). Staged exactly when instance.env
#                  has ROOM_LIGHTS. lights.json then binds each of its lights and may name modes.
#   doorbell.json  optional: the doorbell and its Home Assistant token (doorbell-v1; owner-only,
#                  never in Git). Staged exactly when instance.env has DOORBELL.
#   tvtext.json    optional: the keyboard path to the room's TV (tv-text-v1; owner-only, never in
#                  Git, never printed): {"host": the TV's IPv4, "pairing_file": the owner-only
#                  file `tv_text.py pair` writes, in /var/lib/rupert-gateway-ROOM-cache (or the
#                  existing gateway's /var/lib/rupert-gateway-cache)}. Staged exactly when
#                  room.json's tv has "tv_text": true (instance.env: TV_TEXT=tvtext.json).
#   homedata.json, groceries.json, tvtitles.json   optional, with a room file only: RupertHome's
#                  weather, its groceries, and the titles of the room's TV (owner-only, never in Git).
#                  Each staged exactly when room.json names it: "home-data": {"config":
#                  "homedata.json"}, "groceries": {"config": "groceries.json"}, the tv's "titles": true.
#                  An instance that has one by an option of its own keeps it: no update removes one.
#                  The recipes need no file: "recipes": {}.
#
# instance.env is read as text and never run. Blank lines and lines that begin with # are
# skipped; anything else must be one of
#   LIGHT_GROUP_ENTITY=light.name   the one Home Assistant light that is all of the room's
#                                   lamps as a group. With it the instance runs room controls
#                                   (--light-group ROOM --light-group-entity ...), and the
#                                   light is checked in Home Assistant first: on or off right
#                                   now, and either a Cync group or room of exactly as many
#                                   lamps as lights.json binds (as LIGHT_GROUP_MEMBERS names, if
#                                   given), or a Home Assistant light group of exactly those lamps.
#                                   Without it the instance runs the lights one by one and the
#                                   TV, and offers no scene: a scene is one request for the
#                                   whole room or it is nothing.
#   LIGHT_GROUP_MEMBERS=id,id       which lights of lights.json are the lamp group, by control
#                                   id (--light-group-members). Needs LIGHT_GROUP_ENTITY, and is
#                                   required with it when lights.json binds three lights: a
#                                   third light (a wall dimmer) then keeps only its own on/off.
#   LIGHT_SCENES=name=level,...     the room's own scenes (--light-scenes). Needs LIGHT_GROUP_ENTITY.
#   TV_EXTRA_KEYS=name,...          opt-in TV keys (--tv-extra-keys); each also listed in tv.json.
#   ROOM_SCENES=room-scenes.json    whole-room scenes from the staged room-scenes.json, the only
#                                   name taken (--room-scenes, protocol/room-scenes-v1.md). Needs
#                                   LIGHT_GROUP_ENTITY; replaces LIGHT_SCENES, so not with it.
#                                   Installed root-owned, mode 644, beside the private files.
#   TV_RECENTS=yes                 keep the apps seen in front of the TV, and hand-written pins,
#                                   in the instance's cache (--tv-recents, tv-app-v1). Needs an
#                                   app key in TV_EXTRA_KEYS, and tv.json's tv.local_api.host.
#   LIGHT_CEILING_GROUP=id          the room's one light outside the lamp group (lights.json binds
#                                   it; LIGHT_GROUP_MEMBERS names the lamps) as a second group
#                                   row with this id (--light-ceiling-group). Needs ROOM_SCENES.
#   ROOM_LIGHTS=room-lights.json    room lights from the staged room-lights.json, the only name
#                                   taken (--room-lights, protocol/room-lights-v1.md): 1 to 8
#                                   independent lights and scenes that set every one, in place of
#                                   the lights one by one and any lamp group. Not with
#                                   LIGHT_GROUP_ENTITY, LIGHT_GROUP_MEMBERS, LIGHT_SCENES,
#                                   ROOM_SCENES or LIGHT_CEILING_GROUP. Installed root-owned,
#                                   mode 644, beside the private files.
#   TV_TEXT=tvtext.json             the keyboard path to the TV from the staged tvtext.json, the
#                                   only name taken (--tv-text, protocol/tv-text-v1.md). Needs the
#                                   installed gateway code to have tv_text.py (refresh it first).
#   DOORBELL=doorbell.json          the doorbell from the staged doorbell.json, the only name taken
#                                   (--doorbell, protocol/doorbell-v1.md): Home Assistant's Nest
#                                   events for the tablets it allows. Installed owner-only like
#                                   tv.json. Its doorbell device is not looked up here: Home
#                                   Assistant's REST API has no device registry to read.
#
# From instance.env the installer writes the room file the instance runs with: every line is a
# setting of room.json, and LIGHT_GROUP_ENTITY goes into the installed lights.json as its
# group_entity. The instance is started with --room (server.py takes no capability option
# then). An instance installed before room.json, started with the options, keeps running as it
# is until --update gives it its room file; the update's backup puts the options back.
#
# The room's lamp group does not exist until add_cync_group_light_entry.sh has made it, and
# that script reads the room's lamps from /etc/rupert-gateway-ROOM/lights.json, which this
# installer creates. So the order for a new room is: install without LIGHT_GROUP_ENTITY, add
# the group light, then --update with the entity and the scenes.
#
# What it creates, and nothing else:
#   /etc/systemd/system/rupert-gateway-ROOM.service   the same account as the existing gateway
#   /etc/rupert-gateway-ROOM/                         the private files above
#   /var/lib/rupert-gateway-ROOM-cache/               its own ledger and display cache
# The code is the code already in /opt/rupert-gateway and the certificate and key are the ones
# the existing gateway runs with; neither is copied or changed. The unit is PartOf the
# existing gateway's unit, so that whatever restarts that one (a code refresh, a renewed
# certificate) restarts this one too; nothing is propagated the other way.
#
# Everything that can refuse is checked before anything is created, including that the room
# shares no tablet, credential, light, TV or doorbell with the existing gateway or any other
# room instance. Then the instance is started and watched: it must be active, never restarted
# by systemd, and listening on its port at the end of the watch. If not, or if this script is
# interrupted, everything it created is removed again and it says NOT KEPT. Output names files
# and outcomes only: no entity, address, token or file content.
#
# --update ROOM STAGE changes an instance this installer made, on the same port, without ever
# taking it away first. In this order: (1) every check above runs on the
# new stage while the instance keeps running, and every Home Assistant entity the staged files
# name is read with that file's own token; (2) the unit, the private files, the ledger and the
# TV pins and recents are copied to /var/backups/rupert-gateway-ROOM-update-STAMP (root-only),
# with a restore.sh, and a rollback timer is armed; (3) the new files and unit are written
# beside the old ones and each is renamed over its old one; (4) the instance is restarted and
# watched: active at every look, no restart by systemd, listening on its port, "gateway_listening"
# in its log, no 401 or 403 from Home Assistant, a lamp read from Home Assistant for a lamp
# room and the doorbell's subscription for a doorbell room; (5) otherwise it says NOT KEPT, puts
# everything back from the copy and restarts the instance as it was (ROLLED BACK). Its ledger
# and cache are never written by --update. Staged files identical to the installed ones change
# nothing (UNCHANGED).
#
# --switch-device DEVICE FROM TO moves one tablet's credential from the room instance FROM to
# the room instance TO, as two --updates: TO first takes the tablet (its devices.json gains the
# credential, and the allowed_devices of its lights.json, tv.json and doorbell.json the
# tablet), then FROM lets it go. If TO is not kept nothing else happens; if FROM is not kept, TO
# is put back too. The credential is moved, never copied to another tablet: the same id and
# token, and at no point in neither room. If the tablet was FROM's only one, FROM is parked
# instead: its unit stopped and disabled, its devices.json taken out (kept in the backup), the
# rest of its files kept; a later --update or --switch-device into it brings it back. Only room
# instances: the existing gateway is never written by this installer.
#
# --enrol-device DEVICE ROOM adds one new tablet to the room instance ROOM, as one --update: its
# token is read from standard input (the 43 or more characters the tablet made; never an
# argument, never printed), and the tablet is added to devices.json and to the allowed_devices
# of lights.json, tv.json and doorbell.json. Refused if the id or the token is enrolled anywhere
# already (the existing gateway or any room instance). Enrolling into a parked room brings it
# back. --unenrol-device DEVICE ROOM is its undo: one --update without the tablet, or, for the
# room's last tablet, the room parked. Both print a last line ENROLLED/UNENROLLED or NOT ...
#
# --first-device DEVICE ROOM PORT STAGE < token installs a new room with its first tablet in one
# step, for a room whose tablet made its own token (provisioning): STAGE holds everything above
# but devices.json, and the tablet's token is read from standard input (the 43 to 128 characters
# it made; never an argument, never printed). The installer writes devices.json with that one
# tablet into a private copy of the stage and installs from the copy exactly as above, every
# check included (an id or token enrolled anywhere already is refused); the copy is removed on
# every way out. The staged lights.json, tv.json and doorbell.json name DEVICE in their
# allowed_devices, as for any first install.
#
# --remove ROOM stops and removes exactly those three things, including the room's ledger
# and cache, and refuses anything this installer did not create. It copies them to
# /var/backups/rupert-gateway-ROOM-removed-STAMP (root-only) first.
#
# --adopt-existing ROOM makes the gateway this host ran before the room instances (the existing
# gateway: rupert-gateway.service and /etc/rupert-gateway, the bedroom, built by the migration
# installers) a room instance like the others, on the same port, with the same tablet
# credential, certificate and Home Assistant files (target architecture, step 1). Its room file
# is written from the options it runs with by the installed gateway code (room.room_file_of),
# and must describe exactly the gateway it runs now; its private files are copied from
# /etc/rupert-gateway, never printed, the room entity into lights.json as group_entity. In this
# order, as --update: (1) every check of an install runs on that stage while the gateway keeps
# running, every Home Assistant entity it names is read with its file's token; (2) the instance's
# files and unit are written beside the existing gateway, a backup directory
# /var/backups/rupert-gateway-ROOM-adopt-STAMP gets a restore.sh, a rollback timer is armed; (3)
# the existing gateway's unit gets one drop-in, zzzz-room-instance-anchor.conf, that makes it an
# anchor (it runs nothing and stays active, so the room instances, PartOf it, still restart with
# it), the old gateway stops, its ledger and caches are copied into the instance's state
# directory, and the anchor, the new instance and every room instance that was running start;
# (4) all of them are watched as --update watches one; (5) otherwise it says NOT KEPT and the
# restore puts the drop-in, and so the old gateway, back (ROLLED BACK). Nothing of the old
# gateway is removed or written but that one drop-in: its unit, drop-ins, /etc/rupert-gateway and
# /var/lib/rupert-gateway-cache stay as they were, for the restore. While the anchor is in place
# the adopted room is changed with --update like any other, and --remove refuses it.
set -eu
interface=wlan0
# This installer imports the installed gateway code to check the staged files with it. It
# must leave nothing behind in /opt/rupert-gateway, not even a bytecode cache.
export PYTHONDONTWRITEBYTECODE=1
usage() { echo 'usage: install_room_instance.sh ROOM PORT STAGE | --first-device DEVICE ROOM PORT STAGE < token | --update ROOM STAGE | --enrol-device DEVICE ROOM < token | --unenrol-device DEVICE ROOM | --switch-device DEVICE FROM TO | --remove ROOM | --adopt-existing ROOM' >&2; exit 2; }
device=; from=; to=; first=; first_stage=
case "${1:-}" in
 --first-device) [ "$#" = 5 ] || usage; mode=install; first=$2; room=$3; port=$4; stage=$5 ;;
 --remove) [ "$#" = 2 ] || usage; mode=remove; room=$2; port=; stage= ;;
 --adopt-existing) [ "$#" = 2 ] || usage; mode=adopt; room=$2; port=; stage= ;;
 --update) [ "$#" = 3 ] || usage; mode=update; room=$2; port=; stage=$3 ;;
 --switch-device) [ "$#" = 4 ] || usage; mode=switch; device=$2; from=$3; to=$4; room=$3; port=; stage= ;;
 --enrol-device) [ "$#" = 3 ] || usage; mode=enrol; device=$2; to=$3; room=$3; port=; stage= ;;
 --unenrol-device) [ "$#" = 3 ] || usage; mode=unenrol; device=$2; from=$3; room=$3; port=; stage= ;;
 *) [ "$#" = 3 ] || usage; mode=install; room=$1; port=$2; stage=$3 ;;
esac
word() {  # $1 = a room word
 case "$1" in ''|*[!abcdefghijklmnopqrstuvwxyz]*) echo 'the room word is lower-case letters' >&2; exit 2 ;; esac
 [ "${#1}" -le 24 ] || { echo 'the room word is at most 24 letters' >&2; exit 2; }
 # rupert-gateway-renew.service is the certificate renewal of the existing gateway.
 case "$1" in renew|none) echo 'that word is taken by a unit of the existing gateway' >&2; exit 2 ;; esac
}
word "$room"
case "$mode" in switch|enrol|unenrol) devices_mode=1 ;; *) devices_mode= ;; esac
if [ -n "$first" ]; then
 case "$first" in [abcdefghijklmnopqrstuvwxyz]*) ;; *) echo 'the device is a tablet id: a lower-case letter, then letters, digits, _ or -' >&2; exit 2 ;; esac
 case "$first" in *[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) echo 'the device is a tablet id: a lower-case letter, then letters, digits, _ or -' >&2; exit 2 ;; esac
 [ "${#first}" -le 64 ] || { echo 'the device id is at most 64 characters' >&2; exit 2; }
fi
if [ "$mode" = switch ]; then
 word "$to"
 [ "$from" != "$to" ] || { echo 'FROM and TO are the same room' >&2; exit 2; }
fi
if [ -n "$devices_mode" ]; then
 case "$device" in [abcdefghijklmnopqrstuvwxyz]*) ;; *) echo 'the device is a tablet id: a lower-case letter, then letters, digits, _ or -' >&2; exit 2 ;; esac
 case "$device" in *[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) echo 'the device is a tablet id: a lower-case letter, then letters, digits, _ or -' >&2; exit 2 ;; esac
 [ "${#device}" -le 64 ] || { echo 'the device id is at most 64 characters' >&2; exit 2; }
fi
unit=rupert-gateway-$room.service
unit_file=/etc/systemd/system/$unit
config=/etc/rupert-gateway-$room
state=/var/lib/rupert-gateway-$room-cache
marker='# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove '$room
# The one drop-in --adopt-existing gives the existing gateway's unit: it runs nothing from then on.
anchor_file=/etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf
# Every file this installer may put in a room's private directory.
names='devices.json lights.json tv.json room.json interface.json adapter.json room-scenes.json room-lights.json doorbell.json tvtext.json .install_room_instance'
# These can never name the existing gateway: the room word is never empty.
[ "$unit" != rupert-gateway.service ] && [ "$config" != /etc/rupert-gateway ] && [ "$state" != /var/lib/rupert-gateway-cache ]
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac

ours() {  # $1 = a room word: was its unit and private directory made by this installer?
 [ -f "/etc/systemd/system/rupert-gateway-$1.service" ] && [ ! -L "/etc/systemd/system/rupert-gateway-$1.service" ] &&
  [ "$(sed -n 1p "/etc/systemd/system/rupert-gateway-$1.service")" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $1" ] ||
  { echo "refusing: rupert-gateway-$1.service was not created by this installer" >&2; return 1; }
 [ -d "/etc/rupert-gateway-$1" ] && [ ! -L "/etc/rupert-gateway-$1" ] && [ -f "/etc/rupert-gateway-$1/.install_room_instance" ] &&
  [ "$(cat "/etc/rupert-gateway-$1/.install_room_instance")" = "room=$1" ] ||
  { echo "refusing: /etc/rupert-gateway-$1 was not created by this installer" >&2; return 1; }
 [ ! -L "/var/lib/rupert-gateway-$1-cache" ] || { echo "refusing: /var/lib/rupert-gateway-$1-cache is a link" >&2; return 1; }
}

stamp() { echo "$(date -u +%Y%m%dT%H%M%SZ)-$$"; }
save_copy() {  # $1 = a new directory: the unit, the private files, the ledger and the cache, as they are now
 test ! -e "$1"
 install -d -o root -g root -m700 "$1" "$1/config" "$1/state"
 [ ! -f "$unit_file" ] || cp -p "$unit_file" "$1/unit"
 for f in $names homedata.json groceries.json tvtitles.json; do [ ! -f "$config/$f" ] || [ -L "$config/$f" ] || cp -p "$config/$f" "$1/config/$f"; done
 [ -d "$state" ] && [ ! -L "$state" ] || return 0
 for f in tv-recents.json display.json; do [ ! -f "$state/$f" ] || [ -L "$state/$f" ] || cp -p "$state/$f" "$1/state/$f"; done
 [ -f "$state/light-actions.sqlite3" ] && [ ! -L "$state/light-actions.sqlite3" ] || return 0
 # The ledger through SQLite's own backup, so that a command recorded meanwhile is whole or absent.
 python3 - "$state/light-actions.sqlite3" "$1/state/light-actions.sqlite3" <<'PY'
import os,sqlite3,sys
source=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True,timeout=10);copy=sqlite3.connect(sys.argv[2])
source.backup(copy);copy.close();source.close();os.chmod(sys.argv[2],0o600)
PY
}

remove_instance() {  # the three things this installer creates, and nothing else
 systemctl disable --now "$unit" >/dev/null 2>&1 || true
 if systemctl is-active --quiet "$unit"; then echo "refusing to delete under a running $unit" >&2; return 1; fi
 rm -f "$unit_file"
 systemctl daemon-reload
 systemctl reset-failed "$unit" >/dev/null 2>&1 || true
 for path in "$config" "$state"; do
  # A link is removed as a link; what it points at is not this installer's.
  if [ -L "$path" ]; then rm -f "$path"; else rm -rf "$path"; fi
 done
}

if [ "$mode" = remove ]; then
 ours "$room" || exit 1
 if [ -f "$anchor_file" ] && [ "$(sed -n 2p "$anchor_file")" = "# room=$room" ]; then
  echo "refusing: the $room instance is the gateway this host ran before (--adopt-existing); undo that with its restore.sh in /var/backups/rupert-gateway-$room-adopt-*" >&2; exit 1
 fi
 saved=/var/backups/rupert-gateway-$room-removed-$(stamp)
 save_copy "$saved" || { echo "nothing was removed: the copy to $saved failed" >&2; exit 1; }
 remove_instance
 [ ! -e "$unit_file" ] && [ ! -e "$config" ] && [ ! -e "$state" ]
 echo "Removed the $room instance: its service, its private files and its ledger and cache."
 echo "A root-only copy of them is in $saved."
 echo 'The existing gateway was not touched.'
 exit 0
fi

if [ -n "$devices_mode" ]; then
 # A room's tablets change only through --update of this same script: --enrol-device is one
 # (TO takes a new tablet), --unenrol-device one (FROM lets one go, or is parked), and
 # --switch-device two (TO takes it, then FROM lets it go).
 for r in $from $to; do ours "$r" || exit 1; done
 self=$0
 umask 077
 scratch=$(mktemp -d); chmod 700 "$scratch"
 # The new tablet's token, from standard input only: never an argument, never shown.
 [ "$mode" != enrol ] || head -c 256 > "$scratch/token"
 moved=; to_backup=; from_config=/etc/rupert-gateway-$from
 # Is the tablet's credential still in FROM's devices.json?
 in_from() { python3 -c 'import json,sys;sys.exit(0 if sys.argv[2] in json.load(open(sys.argv[1])) else 1)' "$from_config/devices.json" "$device" 2>/dev/null; }
 finish_switch() {
  status=$?
  trap - EXIT HUP INT TERM
  # Interrupted after TO took the tablet and while FROM still has it: TO is put back, so the
  # tablet is never left in two rooms by an interrupted move, and never in neither.
  if [ "$mode" = switch ] && [ -n "$to_backup" ] && [ -z "$moved" ] && in_from; then
   echo "NOT MOVED. Putting $to back as it was."
   sh "$to_backup/restore.sh" || echo "RESTORE INCOMPLETE: run sh $to_backup/restore.sh" >&2
   [ "$status" != 0 ] || status=1
  fi
  rm -rf "$scratch"
  exit "$status"
 }
 trap finish_switch EXIT
 trap 'exit 1' HUP INT TERM
 # The rooms' new files, as stages for --update, from what is installed now. Prints `park`
 # when the tablet was FROM's only one. Says which check refused, never a value.
 plan=$(python3 - "$mode" "$device" "$from" "$to" "$scratch" <<'PY'
import hashlib,json,os,re,sys
from pathlib import Path
mode,device,old,new,scratch=sys.argv[1:6]
step='a room has no unit command this installer wrote'
def command(room):
    lines=[l for l in Path('/etc/systemd/system/rupert-gateway-%s.service'%room).read_text().split('\n') if l.startswith('ExecStart=')]
    assert len(lines)==1
    return lines[0][len('ExecStart='):].split()
# What the installer turns into options, back into instance.env. Anything else refuses.
PLAIN={'--credentials','--interface','--cert','--key','--bind-interface','--port','--rupertlife-config','--rupertlife-cache','--home-assistant-config','--light-ledger','--tv-config'}
KEYS={'--light-group-entity':'LIGHT_GROUP_ENTITY','--light-group-members':'LIGHT_GROUP_MEMBERS','--light-scenes':'LIGHT_SCENES','--light-ceiling-group':'LIGHT_CEILING_GROUP','--tv-extra-keys':'TV_EXTRA_KEYS'}
FILES={'--room-scenes':('ROOM_SCENES','room-scenes.json'),'--room-lights':('ROOM_LIGHTS','room-lights.json'),'--doorbell':('DOORBELL','doorbell.json'),'--tv-text':('TV_TEXT','tvtext.json')}
def environment(room):
    """instance.env for a room started with the options; None for one started from its room file."""
    words=command(room);out=[]
    assert words[:3]==['/usr/bin/python3','-u','/opt/rupert-gateway/server.py'] and len(words)%2==1
    if '--room' in words:
        assert words[words.index('--room')+1]=='/etc/rupert-gateway-%s/room.json'%room
        return None
    for option,value in zip(words[3::2],words[4::2]):
        if option in PLAIN:continue
        if option=='--light-group':assert value==room
        elif option in KEYS:out.append('%s=%s'%(KEYS[option],value))
        elif option in FILES:assert value=='/etc/rupert-gateway-%s/%s'%(room,FILES[option][1]);out.append('%s=%s'%FILES[option])
        elif option=='--tv-recents':assert value=='/var/lib/rupert-gateway-%s-cache/tv-recents.json'%room;out.append('TV_RECENTS=yes')
        else:raise AssertionError
    return ''.join(line+'\n' for line in out)
PRIVATE=('devices.json','lights.json','tv.json','adapter.json','doorbell.json','tvtext.json','homedata.json','groceries.json','tvtitles.json')
def named_by(path):
    """The files only a room file can name (its home-data, groceries and titles)."""
    caps=json.loads(path.read_text()).get('capabilities')
    if not isinstance(caps,dict):return ()
    return [f for f,there in (('homedata.json','home-data' in caps),('groceries.json','groceries' in caps),('tvtitles.json',caps.get('tv',{}).get('titles') is True)) if there]
def stage(room,devices,allowed):
    """A stage of the installed files of the room, its devices and allowed tablets replaced."""
    source=Path('/etc/rupert-gateway-'+room);target=Path(scratch)/room;target.mkdir(mode=0o700)
    names=[]
    for name in ('lights.json','tv.json','room.json','interface.json','adapter.json','room-scenes.json','room-lights.json','doorbell.json','tvtext.json',*named_by(source/'room.json')):
        path=source/name
        if not path.is_file() or path.is_symlink():continue
        data=path.read_bytes()
        if name in ('lights.json','tv.json','doorbell.json'):
            loaded=json.loads(data)
            if isinstance(loaded,dict) and isinstance(loaded.get('allowed_devices'),list):
                loaded['allowed_devices']=allowed(loaded['allowed_devices'])
            data=(json.dumps(loaded,indent=2)+'\n').encode()
        (target/name).write_bytes(data);os.chmod(target/name,0o600 if name in PRIVATE else 0o644);names.append(name)
    (target/'devices.json').write_text(json.dumps(devices,indent=2)+'\n');os.chmod(target/'devices.json',0o600);names.append('devices.json')
    env=environment(room)
    # A room started from its room file is staged with it (room.json, interface.json); one
    # started with the options with its instance.env, which the update turns into a room file.
    if env is not None:(target/'instance.env').write_text(env);os.chmod(target/'instance.env',0o644);names.append('instance.env')
    (target/'SHA256SUMS').write_text(''.join('%s  %s\n'%(hashlib.sha256((target/n).read_bytes()).hexdigest(),n) for n in sorted(names)))
left=None
try:
    if mode=='enrol':
        step='the token on standard input is not a tablet token'
        path=Path(scratch)/'token'
        token=path.read_bytes().decode('ascii').rstrip('\r\n');path.unlink()
        assert re.fullmatch('[A-Za-z0-9_-]{43,128}',token)
    else:
        step='the tablet is not enrolled in FROM'
        mine=json.loads(Path('/etc/rupert-gateway-%s/devices.json'%old).read_text())
        assert isinstance(mine,dict) and isinstance(mine.get(device),str)
        token=mine[device]
    step='a room has a unit command this installer cannot write again'
    for room in (old,new):
        if room:environment(room)
    step='the files of the rooms could not be staged'
    if new:
        step='TO already has the tablet or its credential, or its 32 tablets'
        path=Path('/etc/rupert-gateway-%s/devices.json'%new)
        theirs=json.loads(path.read_text()) if path.exists() else {}     # a parked room has none
        assert isinstance(theirs,dict) and device not in theirs and token not in theirs.values() and len(theirs)<32
        step='the files of the rooms could not be staged'
        gaining={**theirs,device:token}
        stage(new,gaining,lambda allowed:[d for d in allowed if d in gaining and d!=device]+[device])
    if old:
        left={k:v for k,v in mine.items() if k!=device}
        if left:stage(old,left,lambda allowed:[d for d in allowed if d!=device])
except BaseException as error:
    print('refused: %s (%s)'%(step,type(error).__name__),file=sys.stderr);sys.exit(1)
finally:
    try:(Path(scratch)/'token').unlink()
    except OSError:pass
print('update' if left or left is None else 'park')
PY
) || { echo 'nothing was changed' >&2; exit 1; }
 park() {  # $1 = a room whose last tablet leaves: it stops, keeping everything but the credential
  unit=rupert-gateway-$1.service; unit_file=/etc/systemd/system/$unit; config=/etc/rupert-gateway-$1; state=/var/lib/rupert-gateway-$1-cache
  parked=/var/backups/rupert-gateway-$1-parked-$(stamp)
  save_copy "$parked"
  systemctl disable --now "$unit" >/dev/null 2>&1 || true
  if systemctl is-active --quiet "$unit"; then echo "NOT CHANGED. $unit would not stop."; return 1; fi
  rm -f "$config/devices.json"
  echo "Parked the $1 instance: stopped and disabled; its credential file is in $parked, its other files are kept."
 }
 if [ "$mode" = enrol ]; then
  echo "Enrolling $device in $to."
  if sh "$self" --update "$to" "$scratch/$to" > "$scratch/to.log" 2>&1; then ok=1; else ok=; fi
  sed 's/^/  /' "$scratch/to.log"
  [ -n "$ok" ] || { echo "NOT ENROLLED. $to was not changed."; exit 1; }
  echo "Undo with: sudo sh install_room_instance.sh --unenrol-device $device $to"
  echo "ENROLLED. $device is enrolled in $to."
  exit 0
 fi
 if [ "$mode" = unenrol ]; then
  echo "Taking $device out of $from."
  if [ "$plan" = park ]; then park "$from" || exit 1
  else
   if sh "$self" --update "$from" "$scratch/$from" > "$scratch/from.log" 2>&1; then ok=1; else ok=; fi
   sed 's/^/  /' "$scratch/from.log"
   [ -n "$ok" ] || { echo "NOT UNENROLLED. $from was not changed."; exit 1; }
  fi
  echo "UNENROLLED. $device is no longer enrolled in $from."
  exit 0
 fi
 echo "Moving $device from $from to $to: first $to takes it, then $from lets it go."
 if RUPERT_SWITCHING="$device $from" sh "$self" --update "$to" "$scratch/$to" > "$scratch/to.log" 2>&1; then ok=1; else ok=; fi
 sed 's/^/  /' "$scratch/to.log"
 to_backup=$(sed -n 's/^Backup of the previous files: //p' "$scratch/to.log")
 [ -n "$ok" ] || { echo "NOT MOVED. $to did not take the tablet; $from was not changed."; to_backup=; exit 1; }
 [ -n "$to_backup" ] || { echo "NOT MOVED. $to reported no backup; nothing more is changed. Look at $to before going on." >&2; exit 1; }
 if [ "$plan" = park ]; then
  # The tablet was FROM's only one: FROM stops, keeping everything but the credential.
  park "$from" || exit 1
  moved=1
 else
  if sh "$self" --update "$from" "$scratch/$from" > "$scratch/from.log" 2>&1; then ok=1; else ok=; fi
  sed 's/^/  /' "$scratch/from.log"
  [ -n "$ok" ] || exit 1        # FROM put itself back; finish_switch puts TO back
  moved=1
 fi
 echo "MOVED. $device is enrolled in $to and no longer in $from."
 echo "Move it back with: sudo sh install_room_instance.sh --switch-device $device $to $from"
 exit 0
fi

wait_seconds=${RUPERT_WAIT:-30}
case "$wait_seconds" in ''|*[!0-9]*) echo 'RUPERT_WAIT must be whole seconds' >&2; exit 2 ;; esac
if [ "$mode" = update ]; then
 ours "$room" || exit 1
 [ -d "$state" ] || { echo "refusing: $state is not there" >&2; exit 1; }
 # The same port the instance has.
 port=$(sed -n 's/^ExecStart=.* --port \([0-9][0-9]*\)\( .*\)\{0,1\}$/\1/p' "$unit_file")
fi
if [ "$mode" = adopt ]; then
 # The existing gateway's room file and files, as a stage: written by the installed gateway code
 # from the command it runs and its own files, in a private directory that goes on every way
 # out. The first line printed is its port, then each state file to carry over as NAME=PATH.
 [ ! -f "$anchor_file" ] && [ ! -L "$anchor_file" ] || { echo 'refusing: the existing gateway has been adopted already' >&2; exit 1; }
 adopting=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
 first_stage=$(umask 077 && mktemp -d); stage=$first_stage
 trap 'rm -rf "$first_stage"' EXIT
 trap 'exit 1' HUP INT TERM
 carried=$(python3 - "$stage" "$room" "$state" "$interface" "$adopting" <<'PY'
import argparse,contextlib,hashlib,io,json,os,sys
from pathlib import Path
stage,room,state,interface,running=Path(sys.argv[1]),sys.argv[2],sys.argv[3],sys.argv[4],sys.argv[5]
step='the installed gateway code cannot write a room file from options; refresh it first'
try:
    sys.path[:0]=['/opt/rupert-gateway']
    import server,room as room_code
    assert callable(getattr(room_code,'room_file_of',None))
    step='the existing gateway does not run the Rupert gateway on its options, bound to the interface of the instances'
    words=running.split()
    assert words[:3]==['/usr/bin/python3','-u','/opt/rupert-gateway/server.py'] and '--room' not in words
    with contextlib.redirect_stderr(io.StringIO()):args=server.parser().parse_args(words[3:])
    assert args.bind_interface==interface and args.port
    step='the existing gateway has options a room file does not carry (its lamp group under another id than ROOM, or no ledger)'
    description,files,states,entity=room_code.room_file_of(args,room,state)
    step='the files of the existing gateway could not be staged'
    PRIVATE=('devices.json','lights.json','tv.json','adapter.json','doorbell.json','tvtext.json','homedata.json','groceries.json','tvtitles.json')
    def put(name,data,private):
        (stage/name).write_bytes(data);os.chmod(stage/name,0o600 if private else 0o644)
    for name,source in sorted(files.items()):
        data=Path(source).read_bytes()
        if name=='lights.json' and entity is not None:
            lights=json.loads(data);assert isinstance(lights,dict) and lights.get('group_entity',entity)==entity
            lights['group_entity']=entity;data=(json.dumps(lights,indent=2)+'\n').encode()
        put(name,data,name in PRIVATE)
    put('devices.json',Path(args.credentials).read_bytes(),True)
    put('interface.json',Path(args.interface).read_bytes(),False)
    put('room.json',(json.dumps(description,indent=2)+'\n').encode(),False)
    step='the room file does not describe exactly the gateway that runs now'
    # Read as the instance will read it, beside its files, against the options as they are.
    before=room_code.from_options(args)
    after=room_code.describe(argparse.Namespace(room=str(stage/'room.json')))
    if after.get('light-groups') is not None:
        after['light-groups']['entity']=room_code.resolve_entity(after,json.loads((stage/'lights.json').read_text()))
    renamed={str(stage/name):source for name,source in files.items()}
    renamed.update({str(Path(state)/name):source for name,source in states.items()})
    def plain(d):
        text=json.dumps({k:v for k,v in d.items() if k!='room'},sort_keys=True,default=str)
        for new,old in renamed.items():text=text.replace(json.dumps(new),json.dumps(old))
        return json.loads(text)
    assert plain(after)==plain(before)
    names=sorted(n for n in os.listdir(stage) if n!='SHA256SUMS')
    (stage/'SHA256SUMS').write_text(''.join('%s  %s\n'%(hashlib.sha256((stage/n).read_bytes()).hexdigest(),n) for n in names))
    print(args.port)
    for name,source in sorted(states.items()):print('%s=%s'%(name,source))
except BaseException as error:
    print('refused: %s (%s)'%(step,type(error).__name__),file=sys.stderr);sys.exit(1)
PY
) || { echo 'nothing was changed' >&2; exit 1; }
 port=$(printf '%s\n' "$carried" | sed -n 1p)
fi
case "$port" in ''|0*|*[!0-9]*) echo 'the port is a whole number' >&2; exit 2 ;; esac
[ "${#port}" -le 5 ] && [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || { echo 'the port is 1024 to 65535' >&2; exit 2; }
# A new room never takes the existing gateway's port; the adopted one keeps it, and so does
# its --update.
if [ "$mode" = install ]; then
 case "$port" in 9443) echo 'that port belongs to the existing gateway' >&2; exit 2 ;; esac
fi
[ "$port" != 8123 ] || { echo 'that port belongs to the existing gateway or to Home Assistant' >&2; exit 2; }
test -d "$stage"
if [ -n "$first" ]; then
 # The first tablet's credential: its token from standard input, into devices.json in a
 # private copy of the stage. The copy goes on every way out (finish below removes it too).
 [ ! -L "$stage" ] || { echo 'refusing: the staging directory is a link' >&2; exit 1; }
 if [ -e "$stage/devices.json" ] || [ -L "$stage/devices.json" ]; then
  echo 'refusing: with --first-device the stage has no devices.json; the token comes on standard input' >&2; exit 1
 fi
 first_stage=$(umask 077 && mktemp -d)
 trap 'rm -rf "$first_stage"' EXIT
 trap 'exit 1' HUP INT TERM
 for f in "$stage"/* "$stage"/.[!.]*; do
  [ -e "$f" ] || [ -L "$f" ] || continue
  [ -f "$f" ] && [ ! -L "$f" ] || { echo "refusing: ${f##*/} in the stage is not a plain file" >&2; exit 1; }
  cp -p "$f" "$first_stage/"
 done
 (umask 077 && head -c 256 > "$first_stage/token")
 python3 - "$first_stage" "$first" <<'PY' || { echo 'refusing: standard input is not one tablet token (43 to 128 of A-Z a-z 0-9 _ -)' >&2; exit 1; }
import json,os,re,sys
stage,device=sys.argv[1],sys.argv[2]
raw=open(os.path.join(stage,'token'),'rb').read();os.remove(os.path.join(stage,'token'))
token=raw[:-1] if raw.endswith(b'\n') else raw
if not re.fullmatch(rb'[A-Za-z0-9_-]{43,128}',token):sys.exit(1)
fd=os.open(os.path.join(stage,'devices.json'),os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as f:json.dump({device:token.decode()},f)
PY
 (cd "$first_stage" && sha256sum devices.json >> SHA256SUMS)
 stage=$first_stage
fi

# The Pi's network interface: wlan0, unless the anchor a new house was set up with
# (pi/bootstrap, "house": "new") names another, such as eth0.
if [ -f "$anchor_file" ] && [ ! -L "$anchor_file" ]; then
 named_interface=$(sed -n 's/^# interface=\([a-zA-Z0-9][a-zA-Z0-9._-]*\)$/\1/p' "$anchor_file")
 [ -z "$named_interface" ] || interface=$named_interface
fi

# The existing gateway: running, unprivileged, and the Rupert gateway. Read only.
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root
case "$account" in *[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) echo 'unexpected gateway account name' >&2; exit 1 ;; esac
id "$account" >/dev/null
group=$(id -gn "$account")
case "$group" in ''|*[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) echo 'unexpected gateway group name' >&2; exit 1 ;; esac
systemctl is-active --quiet rupert-gateway
running=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
case "$running" in *"
"*|*%*|*\\*|*\$*|*\"*|*\'*) echo 'unexpected character in the running command' >&2; exit 1 ;; esac
anchored=
if [ "$running" = /bin/true ] && [ -f "$anchor_file" ] && [ ! -L "$anchor_file" ]; then
 # The existing gateway was adopted (--adopt-existing): its unit is the anchor of the room
 # instances and runs nothing; the room it was is one of the instances. Its old files stay for
 # that adoption's restore and are nobody's now. Every instance runs the certificate and key
 # the renewal keeps current.
 anchored=$(sed -n 's/^# room=\([abcdefghijklmnopqrstuvwxyz]*\)$/\1/p' "$anchor_file")
 [ -n "$anchored" ] || { echo 'the existing gateway is an anchor that names no room' >&2; exit 1; }
 [ "$mode" != adopt ] || { echo 'refusing: the existing gateway has been adopted already' >&2; exit 1; }
 cert=/var/lib/rupert-gateway/current/server.pem; key=/var/lib/rupert-gateway/current/server.key; theirs=
else
 case "$running" in
  '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*) ;;
  *) echo 'the running gateway command is not the Rupert gateway' >&2; exit 1 ;;
 esac
 # The same certificate and key the existing gateway runs with.
 cert=$(printf '%s\n' "$running" | sed -n 's/^.* --cert \([^ ][^ ]*\) .*$/\1/p')
 key=$(printf '%s\n' "$running" | sed -n 's/^.* --key \([^ ][^ ]*\) .*$/\1/p')
 case "$cert" in /var/lib/rupert-gateway/*) ;; *) echo 'the existing gateway has no certificate under /var/lib/rupert-gateway' >&2; exit 1 ;; esac
 case "$key" in /var/lib/rupert-gateway/*) ;; *) echo 'the existing gateway has no key under /var/lib/rupert-gateway' >&2; exit 1 ;; esac
 # The room entity the existing gateway uses, if any, is never this room's.
 theirs=$(printf '%s\n' "$running " | sed -n 's/^.* --light-group-entity \([^ ][^ ]*\) .*$/\1/p')
fi
test -f "$cert"; test -f "$key"
# The gateway being adopted runs the room this stage describes: it is not another room.
[ "$mode" != adopt ] || [ "$running" = "$adopting" ] || { echo 'refusing: the existing gateway changed while its stage was written' >&2; exit 1; }

if [ "$mode" = adopt ]; then
 # No instance of this room, in any state; the port is the one the existing gateway listens on.
 for path in "$unit_file" "$config" "$state"; do
  if [ -e "$path" ] || [ -L "$path" ]; then echo "refusing: an instance named $room already exists ($path)" >&2; exit 1; fi
 done
 [ "$(systemctl show "$unit" -p LoadState --value)" = not-found ] || { echo "refusing: systemd already knows $unit" >&2; exit 1; }
 for other in /etc/systemd/system/rupert-gateway-*.service; do
  [ -f "$other" ] || continue
  if grep -q -e "--port $port " -e "--port $port\$" "$other"; then echo 'refusing: a room instance is configured for that port' >&2; exit 1; fi
 done
elif [ "$mode" = install ]; then
 # No instance of this room, in any state, and no other instance on this port.
 for path in "$unit_file" "$config" "$state"; do
  if [ -e "$path" ] || [ -L "$path" ]; then echo "refusing: an instance named $room already exists ($path)" >&2; exit 1; fi
 done
 [ "$(systemctl show "$unit" -p LoadState --value)" = not-found ] || { echo "refusing: systemd already knows $unit" >&2; exit 1; }
 for other in /etc/systemd/system/rupert-gateway*.service /etc/systemd/system/rupert-gateway*.service.d/*.conf; do
  [ -f "$other" ] || continue
  if grep -q -e "--port $port " -e "--port $port\$" "$other"; then echo 'refusing: a gateway unit is already configured for that port' >&2; exit 1; fi
 done
 python3 - "$port" <<'PY' || { echo 'refusing: something is already listening on that port' >&2; exit 1; }
import errno,socket,sys
port=int(sys.argv[1])
for family,address in ((socket.AF_INET,'0.0.0.0'),(socket.AF_INET6,'::')):
    try:
        with socket.socket(family,socket.SOCK_STREAM) as s:
            if family==socket.AF_INET6:s.setsockopt(socket.IPPROTO_IPV6,socket.IPV6_V6ONLY,1)
            # With address reuse, as the gateway itself binds: a port that was only just
            # closed is free, and one that anything listens on, on any address, is not.
            s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
            s.bind((address,port))
    except OSError as error:
        if error.errno in (errno.EAFNOSUPPORT,errno.EADDRNOTAVAIL,errno.EPROTONOSUPPORT):continue   # no IPv6 on this host
        sys.exit(1)
PY
else
 # No other unit configured for the port this instance has. Once the existing gateway is the
 # anchor, its own unit and drop-ins name the port of the gateway it was, which runs no more.
 for other in /etc/systemd/system/rupert-gateway*.service /etc/systemd/system/rupert-gateway*.service.d/*.conf; do
  [ -f "$other" ] && [ "$other" != "$unit_file" ] || continue
  case "$anchored:$other" in ?*:/etc/systemd/system/rupert-gateway.service|?*:/etc/systemd/system/rupert-gateway.service.d/*) continue ;; esac
  if grep -q -e "--port $port " -e "--port $port\$" "$other"; then echo 'refusing: another gateway unit is configured for this port' >&2; exit 1; fi
 done
fi

# The code this instance will run is the code already installed. Nothing is copied.
for file in server.py light_groups.py tv.py lighting.py light_actions.py light_trace.py network.py; do test -f "/opt/rupert-gateway/$file"; done
# A server.py that checks messages with the generated validators (protocol/schemas) needs them
# beside it; refresh_gateway.sh installs them.
if grep -q '^import protocol_validators' /opt/rupert-gateway/server.py && [ ! -f /opt/rupert-gateway/protocol_validators.py ]; then
 echo 'refusing: the installed server.py needs protocol_validators.py beside it; refresh it first' >&2; exit 1
fi
[ ! -e "$stage/adapter.json" ] || for file in rupertlife.py display_cache.py; do test -f "/opt/rupert-gateway/$file"; done
(cd "$stage" && sha256sum -c SHA256SUMS)
# Which kind of stage: the options (instance.env, room.json the interface) or a room file
# (room.json the description, interface.json the interface). Never both.
if [ -e "$stage/instance.env" ] || [ -L "$stage/instance.env" ]; then
 kind=options; files='devices.json lights.json tv.json room.json instance.env'
 [ ! -e "$stage/interface.json" ] && [ ! -L "$stage/interface.json" ] || { echo 'refusing: the stage has both instance.env and interface.json; stage a room file (room.json, interface.json) or the options (room.json, instance.env)' >&2; exit 1; }
else
 kind=room; files='devices.json lights.json room.json interface.json'
 [ ! -e "$stage/tv.json" ] && [ ! -L "$stage/tv.json" ] || files="$files tv.json"
fi
[ ! -e "$stage/adapter.json" ] || files="$files adapter.json"
[ ! -e "$stage/room-scenes.json" ] && [ ! -L "$stage/room-scenes.json" ] || files="$files room-scenes.json"
[ ! -e "$stage/room-lights.json" ] && [ ! -L "$stage/room-lights.json" ] || files="$files room-lights.json"
[ ! -e "$stage/doorbell.json" ] && [ ! -L "$stage/doorbell.json" ] || files="$files doorbell.json"
[ ! -e "$stage/tvtext.json" ] && [ ! -L "$stage/tvtext.json" ] || files="$files tvtext.json"
for file in $files; do
 [ -f "$stage/$file" ] && [ ! -L "$stage/$file" ] || { echo "the staging directory needs a plain file $file" >&2; exit 1; }
 grep -q "  $file\$" "$stage/SHA256SUMS" || { echo "SHA256SUMS does not name $file" >&2; exit 1; }
done
test -f /etc/rupert-gateway/lights.json; test -f /etc/rupert-gateway/devices.json

# What the instance will have, from either kind of stage, in a private directory that goes on
# every way out: the staged files as they are, the interface as interface.json, the room file
# (written from instance.env for the options; LIGHT_GROUP_ENTITY then goes into lights.json as
# its group_entity) and, for the checks below only, an instance.env of what the room file says.
# Nothing is read from Home Assistant here. Says which check refused, never a value.
given=$stage
effective=$(umask 077 && mktemp -d)
trap 'rm -rf "$effective" ${first_stage:+"$first_stage"}' EXIT
trap 'exit 1' HUP INT TERM
python3 - "$given" "$effective" "$room" "$state" "$kind" <<'PY' || { echo 'nothing was changed' >&2; exit 1; }
import json,os,re,stat,sys
from pathlib import Path
given,out,room,state,kind=Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],sys.argv[4],sys.argv[5]
PRIVATE=('devices.json','lights.json','tv.json','adapter.json','doorbell.json','tvtext.json')
FILES=PRIVATE+('room-scenes.json','room-lights.json')
SHAPES={'LIGHT_GROUP_ENTITY':r'light\.[a-z0-9_]{1,64}','LIGHT_GROUP_MEMBERS':r'[a-z0-9_,-]{1,200}','LIGHT_SCENES':r'[a-z0-9_=,]{1,400}','TV_EXTRA_KEYS':r'[a-z_,]{1,256}',
        'ROOM_SCENES':r'room-scenes\.json','LIGHT_CEILING_GROUP':r'[a-z][a-z0-9_-]{0,31}','TV_RECENTS':r'yes','ROOM_LIGHTS':r'room-lights\.json','DOORBELL':r'doorbell\.json','TV_TEXT':r'tvtext\.json'}
def copy(name,data=None,target=None):
    """A staged file into the effective stage, with its staged mode."""
    info=(given/name).lstat()
    assert stat.S_ISREG(info.st_mode)
    target=out/(target or name)
    target.write_bytes((given/name).read_bytes() if data is None else data)
    os.chmod(target,stat.S_IMODE(info.st_mode))
def dumped(value):return (json.dumps(value,indent=2)+'\n').encode()
step='a staged file is not a plain file of a sensible size'
try:
    for name in ('room.json','interface.json','instance.env','lights.json'):
        if (given/name).exists():assert stat.S_ISREG((given/name).lstat().st_mode) and (given/name).lstat().st_size<=65536
    lights_data=None;extras=[]
    if kind=='options':
        step='instance.env is not plain KEY=value lines of the known keys'
        values={}
        for line in (given/'instance.env').read_bytes().decode('ascii').split('\n'):
            if line=='' or line.startswith('#'):continue
            found=re.fullmatch('([A-Z_]+)=(.*)',line)
            assert found and found.group(1) in SHAPES and found.group(1) not in values and re.fullmatch(SHAPES[found.group(1)],found.group(2))
            values[found.group(1)]=found.group(2)
        step='LIGHT_SCENES is not a scene set the gateway takes'
        scenes={}
        for item in (values['LIGHT_SCENES'].split(',') if 'LIGHT_SCENES' in values else ()):
            name,level=item.split('=');assert name not in scenes;scenes[name]=int(level)
        caps={}
        if 'ROOM_LIGHTS' in values:caps['room-lights']={'config':'lights.json','file':'room-lights.json'}
        else:caps['lights']={'config':'lights.json'}
        if 'LIGHT_GROUP_ENTITY' in values and 'ROOM_LIGHTS' not in values:
            group={'id':room,'room_entity':True}
            if 'LIGHT_GROUP_MEMBERS' in values:group['members']=values['LIGHT_GROUP_MEMBERS'].split(',')
            if 'LIGHT_SCENES' in values:group['scenes']=scenes
            if 'ROOM_SCENES' in values:group['room_scenes']='room-scenes.json'
            if 'LIGHT_CEILING_GROUP' in values:group['ceiling']=values['LIGHT_CEILING_GROUP']
            caps['light-groups']=group
        tv={'config':'tv.json'}
        if 'TV_EXTRA_KEYS' in values:tv['extra_keys']=values['TV_EXTRA_KEYS'].split(',')
        if 'TV_RECENTS' in values:tv['recents']=True
        if 'TV_TEXT' in values:tv['tv_text']=True
        caps['tv']=tv
        if 'DOORBELL' in values:caps['doorbell']={'config':'doorbell.json'}
        if (given/'adapter.json').exists():caps['rupertlife']={'config':'adapter.json','cache':True}
        description={'version':1,'room':room,'state':state,'capabilities':caps}
        step='lights.json names another group_entity than LIGHT_GROUP_ENTITY'
        if 'LIGHT_GROUP_ENTITY' in values:
            # A lights.json that is not a JSON object is left as it is: the checks below refuse it.
            try:lights=json.loads((given/'lights.json').read_text())
            except ValueError:lights=None
            if isinstance(lights,dict):
                assert lights.get('group_entity',values['LIGHT_GROUP_ENTITY'])==values['LIGHT_GROUP_ENTITY']
                if 'group_entity' not in lights:lights['group_entity']=values['LIGHT_GROUP_ENTITY'];lights_data=dumped(lights)
        env=(given/'instance.env').read_bytes()
        room_data=dumped(description);interface='room.json'
    else:
        step='room.json is not a room file: JSON with version, room, state and capabilities'
        room_data=(given/'room.json').read_bytes()
        description=json.loads(room_data)
        assert isinstance(description,dict) and isinstance(description.get('capabilities'),dict)
        caps=description['capabilities']
        assert all(isinstance(v,dict) for v in caps.values())
        step='room.json is not for this room: its room is ROOM and its state /var/lib/rupert-gateway-ROOM-cache'
        assert description.get('room')==room and description.get('state')==state
        step='room.json names a file this installer does not stage by that name (lights.json, tv.json, doorbell.json, adapter.json, room-scenes.json, room-lights.json)'
        named={'lights':{'config':'lights.json'},'room-lights':{'config':'lights.json','file':'room-lights.json'},'tv':{'config':'tv.json'},
               'doorbell':{'config':'doorbell.json'},'rupertlife':{'config':'adapter.json'},'light-groups':{'room_scenes':'room-scenes.json'}}
        for cap,fields in named.items():
            for field,name in fields.items():assert field not in caps.get(cap,{}) or caps[cap][field]==name
        step='room.json has no lights: every instance has its lights.json'
        assert 'lights' in caps or 'room-lights' in caps
        step='room.json\'s tv and a staged tv.json go together: it has a TV without a staged tv.json, or a staged tv.json and no TV'
        assert ('tv' in caps)==(given/'tv.json').exists()
        screen=caps.get('tv',{})
        step='room.json asks the TV to be polled (follow_front): a TV is never polled'
        assert screen.get('follow_front') is not True
        step='room.json has the RupertLife feed without its cache, or without a staged adapter.json'
        assert ('rupertlife' in caps)==(given/'adapter.json').exists() and ('rupertlife' not in caps or caps['rupertlife'].get('cache') is True)
        step='room.json has a lamp group that is not the room\'s own: its id is ROOM and it has its room entity (a scene is one request for the whole room)'
        group=caps.get('light-groups')
        assert group is None or group.get('id')==room and group.get('room_entity') is True
        step='room.json\'s lamp group has its room entity, and lights.json names no group_entity'
        summed={line.split('  ',1)[1] for line in (given/'SHA256SUMS').read_text().splitlines() if '  ' in line}
        for name,there,where in (('homedata.json','home-data' in caps,'"home-data"'),('groceries.json','groceries' in caps,'"groceries"'),('tvtitles.json',screen.get('titles') is True,'the tv\'s "titles"')):
            step='room.json\'s %s and a staged %s go together, named in SHA256SUMS'%(where,name)
            assert there==(given/name).exists() and (not there or name in summed)
            if there:extras.append(name)
        step='room.json names a file this installer does not stage by that name (homedata.json, groceries.json)'
        assert caps.get('home-data',{}).get('config','homedata.json')=='homedata.json' and caps.get('groceries',{}).get('config','groceries.json')=='groceries.json'
        step='room.json\'s lamp group has its room entity, and lights.json names no group_entity'
        values={}
        if group is not None:
            lights=json.loads((given/'lights.json').read_text())
            assert isinstance(lights,dict) and isinstance(lights.get('group_entity'),str)
            values['LIGHT_GROUP_ENTITY']=lights['group_entity']
            if 'members' in group:values['LIGHT_GROUP_MEMBERS']=','.join(group['members'])
            if 'scenes' in group:values['LIGHT_SCENES']=','.join('%s=%s'%item for item in group['scenes'].items())
            if 'room_scenes' in group:values['ROOM_SCENES']='room-scenes.json'
            if 'ceiling' in group:values['LIGHT_CEILING_GROUP']=group['ceiling']
        if 'extra_keys' in screen:values['TV_EXTRA_KEYS']=','.join(screen['extra_keys'])
        if screen.get('recents') is True:values['TV_RECENTS']='yes'
        if screen.get('tv_text') is True:values['TV_TEXT']='tvtext.json'
        if 'room-lights' in caps:values['ROOM_LIGHTS']='room-lights.json'
        if 'doorbell' in caps:values['DOORBELL']='doorbell.json'
        env=''.join('%s=%s\n'%item for item in values.items()).encode()
        interface='interface.json'
    step='the staged files could not be laid out'
    for name in FILES:
        if (given/name).exists():copy(name,lights_data if name=='lights.json' else None)
    for name in extras:copy(name)
    copy(interface,target='interface.json')
    (out/'room.json').write_bytes(room_data);os.chmod(out/'room.json',0o644)
    (out/'instance.env').write_bytes(env);os.chmod(out/'instance.env',0o644)
except BaseException as error:
    print('refused: %s (%s)'%(step,type(error).__name__),file=sys.stderr);sys.exit(1)
PY
stage=$effective
# From here on every file is read from the effective stage. Its instance.env is never installed.
files='devices.json lights.json room.json interface.json instance.env'
[ ! -e "$stage/tv.json" ] || files="$files tv.json"
[ ! -e "$stage/adapter.json" ] || files="$files adapter.json"
[ ! -e "$stage/room-scenes.json" ] || files="$files room-scenes.json"
[ ! -e "$stage/room-lights.json" ] || files="$files room-lights.json"
[ ! -e "$stage/doorbell.json" ] || files="$files doorbell.json"
[ ! -e "$stage/tvtext.json" ] || files="$files tvtext.json"
# Only where this room file names them: an instance that has one by its own option keeps it.
extras=
for file in homedata.json groceries.json tvtitles.json; do [ ! -e "$stage/$file" ] || extras="$extras $file"; done
files="$files$extras"; names="$names$extras"

# Every staged value is checked by the installed gateway's own code: the same objects, built
# in the same order, as the instance builds when it starts. Then the room is compared with
# the existing gateway and every other room instance (never the same tablet, credential,
# light, TV or doorbell; the same Home Assistant), and the room entity is looked up in Home
# Assistant; for --update, every entity the staged files name is read with its file's token.
# Last, the room file is read by the installed gateway's own room code (room.describe), as the
# instance reads it when it starts. Prints nothing, or one line saying which check refused.
# Never a value from a private file.
RUPERT_MODE=$mode RUPERT_ANCHORED=$anchored python3 - "$stage" "$room" "$theirs" <<'PY' || { echo 'nothing was changed' >&2; exit 1; }
import argparse,json,os,re,stat,sys,tempfile,urllib.error,urllib.request
from pathlib import Path
stage=Path(sys.argv[1]);room=sys.argv[2];theirs=sys.argv[3];mode=os.environ.get('RUPERT_MODE')
step='the installed gateway code does not know --light-scenes and --tv-extra-keys; refresh it first'
ENTITY=re.compile(r'(light|media_player|remote|camera|event|input_select|select|script|scene|switch|input_boolean|binary_sensor)\.[a-z0-9_]{1,128}')
def named(value,key=None):
    """Every Home Assistant entity a configuration names, wherever it is (not its labels)."""
    if key in ('token','base_url','labels','label'):return set()
    if isinstance(value,str):return {value} if ENTITY.fullmatch(value) else set()
    if isinstance(value,dict):return set().union(set(),*(named(v,k) for k,v in value.items()))
    if isinstance(value,list):return set().union(set(),*(named(v) for v in value))
    return set()
def bell_of(config):
    bell=config.get('doorbell') if isinstance(config,dict) else None
    return {bell['device_id']} if isinstance(bell,dict) and isinstance(bell.get('device_id'),str) else set()
try:
    sys.path[:0]=['/opt/rupert-gateway']
    import inspect,server,light_groups,tv,light_actions
    from lighting import Lighting
    source=inspect.getsource(server)
    for option in ("'--light-scenes'","'--tv-extra-keys'","'--light-group-entity'","'--light-group'","'--tv-config'","'--home-assistant-config'","'--light-ledger'","'--bind-interface'"):assert option in source
    assert callable(light_groups.parse_scenes) and callable(tv.parse_extra_keys)
    step='the installed gateway code does not know --room (the room file); refresh it first'
    assert "'--room'" in source
    import room as room_code

    step='a staged file is not a plain file of a sensible size, or a private one is not owner-only'
    private=['devices.json','lights.json']+[name for name in ('tv.json','adapter.json','doorbell.json','tvtext.json','homedata.json','groceries.json','tvtitles.json') if (stage/name).exists()]
    # 16384 is the most the gateway reads of a private file; an interface is at most 49152.
    for name,most in [(name,16384) for name in private]+[('interface.json',65536),('room.json',16384),('instance.env',4096)]:
        info=(stage/name).lstat();assert stat.S_ISREG(info.st_mode) and info.st_size<=most
    for name in private:assert not stat.S_IMODE((stage/name).lstat().st_mode)&0o077

    step='instance.env is not plain KEY=value lines of the known keys'
    shapes={'LIGHT_GROUP_ENTITY':r'light\.[a-z0-9_]{1,64}','LIGHT_GROUP_MEMBERS':r'[a-z0-9_,-]{1,200}','LIGHT_SCENES':r'[a-z0-9_=,]{1,400}','TV_EXTRA_KEYS':r'[a-z_,]{1,256}',
            'ROOM_SCENES':r'room-scenes\.json','LIGHT_CEILING_GROUP':r'[a-z][a-z0-9_-]{0,31}','TV_RECENTS':r'yes','ROOM_LIGHTS':r'room-lights\.json','DOORBELL':r'doorbell\.json','TV_TEXT':r'tvtext\.json'}
    values={}
    for line in (stage/'instance.env').read_bytes().decode('ascii').split('\n'):
        if line=='' or line.startswith('#'):continue
        found=re.fullmatch('([A-Z_]+)=(.*)',line)
        assert found and found.group(1) in shapes and found.group(1) not in values and re.fullmatch(shapes[found.group(1)],found.group(2))
        values[found.group(1)]=found.group(2)
    entity=values.get('LIGHT_GROUP_ENTITY')
    kitchen=None
    step='ROOM_LIGHTS and a staged room-lights.json go together'
    assert ('ROOM_LIGHTS' in values)==(stage/'room-lights.json').exists()
    if 'ROOM_LIGHTS' in values:
        step='ROOM_LIGHTS replaces the lamp group: not with LIGHT_GROUP_ENTITY, LIGHT_GROUP_MEMBERS, LIGHT_SCENES, ROOM_SCENES or LIGHT_CEILING_GROUP'
        assert not {'LIGHT_GROUP_ENTITY','LIGHT_GROUP_MEMBERS','LIGHT_SCENES','ROOM_SCENES','LIGHT_CEILING_GROUP'}&set(values)
        step='the installed gateway code does not know --room-lights; refresh it first'
        assert "'--room-lights'" in source
        import room_lights
        step='room-lights.json is not a room-lights file the gateway takes'
        kitchen=room_lights.load_room_lights(str(stage/'room-lights.json'))
    bell=None
    step='DOORBELL and a staged doorbell.json go together'
    assert ('DOORBELL' in values)==(stage/'doorbell.json').exists()
    if 'DOORBELL' in values:
        step='the installed gateway code does not know --doorbell; refresh it first'
        assert "'--doorbell'" in source
        import doorbell
        step='doorbell.json is not a doorbell configuration the gateway takes'
        config=json.loads((stage/'doorbell.json').read_text())
        if isinstance(config,dict) and 'camera' in config:
            # The camera (doorbell-call-v1) is taken off first, as server.py does, so the rest is
            # exactly what doorbell.py reads.
            step='doorbell.json names a camera but the installed gateway code has no doorbell_call.py; refresh it first'
            import doorbell_call
            step='doorbell.json has a camera the gateway does not take'
            doorbell_call.take_camera(config)
        step='doorbell.json is not a doorbell configuration the gateway takes'
        bell=doorbell.Doorbell(config)       # reads the file; asks nothing of anyone
    step='TV_TEXT (room.json tv_text) and a staged tvtext.json go together'
    assert ('TV_TEXT' in values)==(stage/'tvtext.json').exists()
    if 'TV_TEXT' in values:
        step='the installed gateway code has no keyboard path to the TV (tv_text.py, capabilities/tv_text.py, --tv-text); refresh it first'
        assert "'--tv-text'" in source and Path('/opt/rupert-gateway/tv_text.py').is_file() and Path('/opt/rupert-gateway/capabilities/tv_text.py').is_file()
        import tv_text
        step='tvtext.json is not a keyboard file the gateway takes: {"host": the TV\'s IPv4, "pairing_file": a file in the instance\'s state directory}'
        keyboard=json.loads((stage/'tvtext.json').read_text())
        assert isinstance(keyboard,dict) and set(keyboard)=={'host','pairing_file'}
        tv_text.valid_host(keyboard['host'])
        pairing=keyboard['pairing_file']
        assert isinstance(pairing,str) and re.fullmatch(r'/var/lib/rupert-gateway(-%s)?-cache/[a-z0-9][a-z0-9._-]{0,63}\.json'%room,pairing)
    for name in ('homedata.json','groceries.json'):
        if name not in private:continue
        step='%s is not a file the installed gateway takes: {"base_url", "token"}, or its code does not know it yet; refresh it first'%name
        import home_data
        home_data.parse_config(json.loads((stage/name).read_text()))
        if name=='groceries.json':import groceries
    if 'tvtitles.json' in private:
        step='tvtitles.json is not a titles file the installed gateway takes, or its code does not know it yet; refresh it first'
        import tv_titles
        tv_titles.parse_config(json.loads((stage/'tvtitles.json').read_text()))
    step='LIGHT_SCENES needs LIGHT_GROUP_ENTITY: a scene is one request for the whole room'
    assert entity is not None or 'LIGHT_SCENES' not in values
    step='LIGHT_SCENES is not a scene set the gateway takes'
    scenes=light_groups.parse_scenes(values['LIGHT_SCENES']) if 'LIGHT_SCENES' in values else None
    step='TV_EXTRA_KEYS is not a list of opt-in keys the gateway has'
    extra=tv.parse_extra_keys(values['TV_EXTRA_KEYS']) if 'TV_EXTRA_KEYS' in values else ()
    step='TV_RECENTS needs an app key in TV_EXTRA_KEYS, and installed gateway code that knows --tv-recents'
    assert 'TV_RECENTS' not in values or (any(k in tv.APPS for k in extra) and "'--tv-recents'" in source)
    step='LIGHT_GROUP_MEMBERS needs LIGHT_GROUP_ENTITY: it names the lamps of the room entity'
    assert entity is not None or 'LIGHT_GROUP_MEMBERS' not in values
    members=None
    if 'LIGHT_GROUP_MEMBERS' in values:
        step='the installed gateway code does not know --light-group-members; refresh it first'
        assert "'--light-group-members'" in source and callable(getattr(light_groups,'parse_members',None))
        step='LIGHT_GROUP_MEMBERS is not a list of control ids the gateway takes'
        members=light_groups.parse_members(values['LIGHT_GROUP_MEMBERS'])
    room_scenes=None;ceiling=values.get('LIGHT_CEILING_GROUP')
    step='ROOM_SCENES and a staged room-scenes.json go together'
    assert ('ROOM_SCENES' in values)==(stage/'room-scenes.json').exists()
    step='LIGHT_CEILING_GROUP needs ROOM_SCENES: every scene is for the whole room'
    assert ceiling is None or 'ROOM_SCENES' in values
    if 'ROOM_SCENES' in values:
        step='ROOM_SCENES needs LIGHT_GROUP_ENTITY and replaces LIGHT_SCENES'
        assert entity is not None and 'LIGHT_SCENES' not in values
        step='the installed gateway code does not know --room-scenes and --light-ceiling-group; refresh it first'
        assert "'--room-scenes'" in source and "'--light-ceiling-group'" in source and callable(getattr(light_groups,'load_room_scenes',None))
        step='LIGHT_CEILING_GROUP is not a group id of its own'
        assert ceiling!=room
        step='room-scenes.json is not a scene file the gateway takes'
        room_scenes=light_groups.load_room_scenes(str(stage/'room-scenes.json'),ceiling is not None)

    step='the staged files are not a configuration the gateway starts with'
    load=lambda name:json.loads((stage/name).read_text())
    devices,interface,lights,television=load('devices.json'),load('interface.json'),load('lights.json'),load('tv.json') if 'tv.json' in private else None
    # The lamp adapter reads exactly its own fields: the room entity (group_entity) is the room file's.
    own=dict(lights);own.pop('group_entity',None)
    bindings=lights.get('bindings') if isinstance(lights,dict) else None
    if entity is not None and isinstance(bindings,dict):        # anything else is refused just below, by the gateway's own code
        step='LIGHT_GROUP_MEMBERS is required with three lights, and names only lights of lights.json'
        assert (members is not None or len(bindings)<=2) and (members is None or all(m in bindings for m in members))
        if room_scenes is not None:
            step='room-scenes.json does not fit the lamps of lights.json, or LIGHT_CEILING_GROUP has no one light outside them'
            lamps=light_groups.group_lamps(bindings,members)
            light_groups.bind_room_scenes(room_scenes,lamps)
            if ceiling is not None:light_groups.ceiling_light(bindings,lamps)
        step='the staged files are not a configuration the gateway starts with'
    if kitchen is not None:
        step='lights.json does not bind exactly the lights of room-lights.json, or their modes'
        room_lights.bind_room_lights(kitchen,own)
        step='the staged files are not a configuration the gateway starts with'
    if 'adapter.json' in private:
        from rupertlife import RupertLife
        RupertLife(str(stage/'adapter.json'))             # reads the file; asks nothing of anyone
    with tempfile.TemporaryDirectory() as scratch:
        # With ROOM_LIGHTS, room lights in place of the lighting adapter, as the instance builds them.
        lighting=Lighting(own,str(Path(scratch)/'ledger.sqlite3')) if kitchen is None else room_lights.RoomLights(kitchen,own,str(Path(scratch)/'ledger.sqlite3'))
        try:
            # Members are passed only when given, so that installed code from before the
            # option still checks a room without them.
            groups=(light_groups.LightGroups(lighting,room,entity,scenes) if members is None else light_groups.LightGroups(lighting,room,entity,scenes,members)) if entity is not None and room_scenes is None else None
            if room_scenes is not None:groups=light_groups.LightGroups(lighting,room,entity,None,members,room_scenes,ceiling)
            keys=tv.Tv(television,extra=extra) if television is not None else None
            # The doorbell is passed only when staged, so that installed code from before it
            # still checks a room without one.
            more={} if bell is None else {'doorbell':bell}
            try:
                if kitchen is None:server.Gateway(devices,server.valid_interface(interface),lighting,keys,groups,**more)
                else:server.Gateway(devices,server.valid_interface(interface),None,keys,None,lighting,**more)
            finally:
                if keys is not None:keys.close()
                if bell is not None:bell.close()
        finally:lighting.close()
    lamps=sorted(lights['bindings'].values())
    # The lamps of the room's lamp group: the ones LIGHT_GROUP_MEMBERS names, or every light.
    grouped=lamps if members is None else sorted(lights['bindings'][m] for m in members)

    step='the room is not on the Home Assistant the existing gateway uses'
    existing=json.loads(Path('/etc/rupert-gateway/lights.json').read_text())
    for config in [lights]+([television] if television is not None else []):
        assert config['base_url']==existing['base_url'] and config['allow_local_http'] is existing['allow_local_http']
    staged_bell=None
    if bell is not None:
        staged_bell=json.loads((stage/'doorbell.json').read_text())
        assert staged_bell['base_url']==existing['base_url'] and staged_bell['allow_local_http'] is existing['allow_local_http']

    # The existing gateway and every other room instance this installer made: the
    # room shares none of their tablets, credentials, lights, TVs or doorbells. During
    # --switch-device the tablet being moved is still in the room it leaves; that one tablet,
    # with that same credential, is not counted there.
    step='another room instance could not be read'
    moving=os.environ.get('RUPERT_SWITCHING','').split()
    # The existing gateway's files are another room's, unless they are the room being adopted,
    # or the gateway was adopted and they are kept only for that adoption's restore.
    others=[] if mode=='adopt' or os.environ.get('RUPERT_ANCHORED') else [(Path('/etc/rupert-gateway'),{theirs} if theirs else set())]
    for mark in sorted(Path('/etc').glob('rupert-gateway-*/.install_room_instance')):
        other=mark.parent.name[len('rupert-gateway-'):]
        if other==room or mark.read_text()!='room=%s\n'%other:continue
        lines=[l for l in Path('/etc/systemd/system/rupert-gateway-%s.service'%other).read_text().split('\n') if l.startswith('ExecStart=')]
        words=lines[0].split() if len(lines)==1 else []
        entities={words[i+1] for i,w in enumerate(words[:-1]) if w=='--light-group-entity'}
        others.append((mark.parent,entities))
    ids,tokens,entities,bells=set(),set(),set(),set()
    for directory,group in others:
        known=json.loads((directory/'devices.json').read_text()) if (directory/'devices.json').exists() else {}
        if mode=='update' and len(moving)==2 and directory.name=='rupert-gateway-'+moving[1] and moving[0] in known:
            assert devices.get(moving[0])==known[moving[0]]     # the same tablet with the same credential
            known={k:v for k,v in known.items() if k!=moving[0]}
        ids|=set(known);tokens|=set(known.values());entities|=group
        for name in ('lights.json','tv.json','doorbell.json'):
            if (directory/name).exists():
                loaded=json.loads((directory/name).read_text());entities|=named(loaded);bells|=bell_of(loaded)
    step='the room names a tablet, a credential, a lamp or a TV of the existing gateway or of another room instance'
    mine=named(lights)|(named(television) if television else set())|({entity} if entity else set())|(named(staged_bell) if staged_bell else set())
    assert not set(devices)&ids and not set(devices.values())&tokens and not mine&entities
    step='the room names the doorbell of the existing gateway or of another room instance'
    assert not (bell_of(staged_bell) if staged_bell else set())&bells

    if entity is not None:
        step='the room entity is not ready in Home Assistant'
        opener=urllib.request.build_opener(light_actions.NoRedirect(),urllib.request.ProxyHandler({}))
        request=urllib.request.Request(lights['base_url'].rstrip('/')+'/api/states/'+entity,headers={'Authorization':'Bearer '+lights['token']})
        with opener.open(request,timeout=10) as reply:reported=json.loads(reply.read(65537))
        attributes=reported.get('attributes') or {}
        assert reported.get('entity_id')==entity and reported.get('state') in ('on','off')
        # A Cync group or room of as many lamps, or one of Home Assistant's own light groups (it lists
        # its lights) of exactly these.
        listed=attributes.get('entity_id')
        if isinstance(listed,list):assert all(isinstance(e,str) for e in listed) and sorted(listed)==grouped
        else:assert attributes.get('cync_target') in ('group','room') and attributes.get('member_count')==len(grouped)

    if mode in ('update','adopt'):
        # Every entity each private file names, read with the token of that file, before the
        # running instance is touched: a token Home Assistant refuses, or an entity it does not
        # have, is found here and not after a restart.
        opener=urllib.request.build_opener(light_actions.NoRedirect(),urllib.request.ProxyHandler({}))
        for name,config in (('lights.json',lights),('tv.json',television),('doorbell.json',staged_bell)):
            if config is None:continue
            for wanted in sorted(named(config)):
                step='Home Assistant does not answer every entity %s names with its token'%name
                request=urllib.request.Request(config['base_url'].rstrip('/')+'/api/states/'+wanted,headers={'Authorization':'Bearer '+config['token']})
                try:
                    with opener.open(request,timeout=10) as reply:status,body=reply.status,json.loads(reply.read(65537))
                except urllib.error.HTTPError as error:status,body=error.code,None
                step+=' (a %s entity: HTTP %d)'%(wanted.split('.')[0],status)
                assert status==200 and isinstance(body,dict) and body.get('entity_id')==wanted

    # The room file as the instance will read it: by the installed code, every setting and every
    # file it names, and the room entity it says lights.json names.
    step='room.json is not a room file the installed gateway code takes'
    description=room_code.describe(argparse.Namespace(room=str(stage/'room.json')))
    step='room.json does not say what the staged files and settings are'
    assert room_code.resolve_entity(description,dict(lights))==entity
except BaseException as error:
    print('refused: %s (%s)'%(step,type(error).__name__),file=sys.stderr);sys.exit(1)
PY

# One command for every instance: the transport, and the room file for everything else.
command="/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials $config/devices.json --interface $config/interface.json --cert $cert --key $key --bind-interface $interface --port $port --room $config/room.json"

unit_text() {
 cat <<UNIT
$marker
[Unit]
Description=Rupert home gateway, $room instance
Wants=network-online.target
After=network-online.target rupert-gateway.service
PartOf=rupert-gateway.service
StartLimitIntervalSec=0
[Service]
Type=simple
User=$account
Group=$group
WorkingDirectory=/opt/rupert-gateway
ExecStart=$command
Restart=on-failure
RestartSec=5
UMask=0077
StateDirectory=rupert-gateway-$room-cache
StateDirectoryMode=0700
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
[Install]
WantedBy=multi-user.target
UNIT
}
put() {  # $1 = a staged file, $2 = where: with the owner and mode the instance needs
 case "$1" in
  devices.json|lights.json|tv.json|adapter.json|doorbell.json|tvtext.json|homedata.json|groceries.json|tvtitles.json) install -o "$account" -g "$group" -m600 "$stage/$1" "$2" ;;
  *) install -o root -g root -m644 "$stage/$1" "$2" ;;
 esac
}

listening() {  # does anything answer on the instance's own address and port?
 python3 - "$interface" "$port" <<'PY'
import socket,sys
sys.path[:0]=['/opt/rupert-gateway']
try:
    from network import interface_ipv4
    with socket.create_connection((interface_ipv4(sys.argv[1]),int(sys.argv[2])),timeout=3):pass
except Exception:sys.exit(1)
PY
}
not_ready() {  # $1 = when it was restarted: why its log since does not show a working instance, or nothing
 log=$(journalctl -u "$unit" --since "$1" -o cat --no-pager 2>/dev/null | sed -n '/"event": *"gateway_listening"/,$p')
 [ -n "$log" ] || { echo 'it never logged that it was listening'; return 0; }
 if printf '%s\n' "$log" | grep -Eq '"http_status": *40[13]'; then echo 'Home Assistant refused its token (401 or 403)'; return 0; fi
 # What the room file has: a lamp room reads its lamps (room lights read without that trace),
 # a doorbell room subscribes to Home Assistant's events.
 has=$(python3 -c 'import json,sys;c=json.load(open(sys.argv[1]))["capabilities"];print(" ".join([k for k in ("lights","doorbell") if k in c]+[n for n,k in (("tv_text","tv_text"),("tv_titles","titles")) if c.get("tv",{}).get(k) is True]))' "$stage/room.json")
 case " $has " in
  *' lights '*) printf '%s\n' "$log" | grep -q '"stage": *"ha_state_read"' || { echo 'no lamp read from Home Assistant succeeded'; return 0; } ;;
 esac
 case " $has " in
  *' doorbell '*) printf '%s\n' "$log" | grep '"event": *"doorbell_trace"' | grep '"stage": *"available"' | grep -q '"available": *true' || { echo 'the doorbell did not subscribe to Home Assistant'; return 0; } ;;
 esac
 # The keyboard path (tv_text): the gateway took tvtext.json (it logs on or off, nothing of the file).
 case " $has " in
  *' tv_text '*) journalctl -u "$unit" --since "$1" -o cat --no-pager 2>/dev/null | grep -Eq '"event": *"tv_text", *"state": *"on"' || { echo 'the gateway did not take tvtext.json (the keyboard path is off)'; return 0; } ;;
 esac
 case " $has " in
  *' tv_titles '*) journalctl -u "$unit" --since "$1" -o cat --no-pager 2>/dev/null | grep -Eq '"event": *"tv_titles", *"state": *"on"' || { echo 'the gateway did not take tvtitles.json (titles are off)'; return 0; } ;;
 esac
}

if [ "$mode" = update ]; then
 # The files the instance is to have: the staged ones but instance.env, which it never reads.
 wanted=
 for file in $files; do [ "$file" = instance.env ] || wanted="$wanted $file"; done
 scratch=$(mktemp -d); chmod 700 "$scratch"
 unit_text > "$scratch/$unit"
 same=1
 cmp -s "$scratch/$unit" "$unit_file" || same=
 for file in $names; do
  [ "$file" != .install_room_instance ] || continue
  case " $wanted " in
   *" $file "*) cmp -s "$stage/$file" "$config/$file" || same= ;;
   *) [ ! -e "$config/$file" ] || same= ;;
  esac
 done
 if [ -n "$same" ]; then rm -rf "$scratch"; echo "UNCHANGED. The $room instance already runs exactly this; nothing was done."; exit 0; fi
 systemd-analyze verify "$scratch/$unit" || { rm -rf "$scratch"; echo 'refused: systemd does not take the new unit' >&2; echo 'nothing was changed' >&2; exit 1; }
 if systemctl is-enabled --quiet "$unit"; then enabled=yes; else enabled=no; fi
 label=$(stamp)
 backup=/var/backups/rupert-gateway-$room-update-$label
 save_copy "$backup" || { rm -rf "$scratch"; echo "refused: the copy to $backup failed" >&2; echo 'nothing was changed' >&2; exit 1; }
 { printf '#!/bin/sh\n# Puts the %s instance back as it was before the update copied here, and restarts it.\nset -eu\nroom=%s\nenabled=%s\nextras="%s"\n' "$room" "$room" "$enabled" "$extras"
   cat <<'RESTORE'
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in "/var/backups/rupert-gateway-$room-update-"*) ;; *) echo 'not an update backup of this room' >&2; exit 1 ;; esac
config=/etc/rupert-gateway-$room; unit=rupert-gateway-$room.service; unit_file=/etc/systemd/system/$unit
[ -f "$config/.install_room_instance" ] && [ "$(cat "$config/.install_room_instance")" = "room=$room" ] || { echo "refusing: $config was not created by the room installer" >&2; exit 1; }
[ -f "$backup/unit" ] || { echo 'the backup has no unit' >&2; exit 1; }
for f in devices.json lights.json tv.json room.json interface.json adapter.json room-scenes.json room-lights.json doorbell.json tvtext.json $extras; do
 rm -f "$config/$f.next"
 if [ -f "$backup/config/$f" ]; then cp -p "$backup/config/$f" "$config/$f.restore"; mv "$config/$f.restore" "$config/$f"; else rm -f "$config/$f"; fi
done
rm -f "$unit_file.next"
cp -p "$backup/unit" "$unit_file.restore"; mv "$unit_file.restore" "$unit_file"
systemctl daemon-reload
if [ "$enabled" = yes ]; then systemctl enable "$unit" >/dev/null 2>&1 || true; systemctl restart "$unit"
else systemctl disable --now "$unit" >/dev/null 2>&1 || true; fi
RESTORE
 } > "$backup/restore.sh"
 chmod 700 "$backup/restore.sh"
 echo "Backup of the previous files: $backup"
 # From here on any failure or interruption puts the previous files back.
 phase=prepare; kept=
 finish_update() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ "$phase" = prepare ]; then
   for file in $wanted; do rm -f "$config/$file.next"; done; rm -f "$unit_file.next"
   [ -n "$kept" ] || echo 'nothing was changed'
  elif [ -z "$kept" ]; then
   echo "ROLLING BACK. Putting the $room instance back as it was."
   if sh "$backup/restore.sh"; then
    systemctl stop "rupert-gateway-$room-update-$label-rollback.timer" >/dev/null 2>&1 || true
    sleep 2
    if [ "$enabled" = no ]; then echo "ROLLED BACK. The previous files are back; the instance stays stopped, as it was."
    elif systemctl is-active --quiet "$unit"; then echo "ROLLED BACK. The previous files are back and $unit is active again."
    else echo "ROLLED BACK, but $unit is not active: look at it now (sh $backup/restore.sh puts it back again)."; fi
   else
    echo "ROLLBACK INCOMPLETE: the rollback timer runs $backup/restore.sh again; or run it by hand." >&2
   fi
   [ "$status" != 0 ] || status=1
  fi
  rm -rf "$scratch" "$effective"
  exit "$status"
 }
 trap finish_update EXIT
 trap 'exit 1' HUP INT TERM
 for file in $wanted; do put "$file" "$config/$file.next"; done
 install -o root -g root -m644 "$scratch/$unit" "$unit_file.next"
 # Should this script die where it cannot clean up (power, kill -9), the copy is put back anyway.
 systemd-run --unit="rupert-gateway-$room-update-$label-rollback" --on-active="$((wait_seconds + 270))s" /bin/sh "$backup/restore.sh" >/dev/null
 phase=swap
 for file in $wanted; do mv "$config/$file.next" "$config/$file"; done
 for file in $names; do
  case " $wanted .install_room_instance " in *" $file "*) ;; *) rm -f "$config/$file" ;; esac
 done
 mv "$unit_file.next" "$unit_file"
 systemctl daemon-reload
 systemctl enable "$unit" >/dev/null 2>&1
 since=$(date '+%Y-%m-%d %H:%M:%S')
 systemctl restart "$unit"
 echo "Restarted $unit with the new files. Watching it for $wait_seconds seconds before keeping them."
 restarts=$(systemctl show "$unit" -p NRestarts --value)
 elapsed=0; why=
 while :; do
  systemctl is-active --quiet "$unit" || why='it did not stay up'
  [ "$(systemctl show "$unit" -p NRestarts --value)" = "$restarts" ] || why='systemd had to restart it'
  [ -z "$why" ] || break
  [ "$elapsed" -lt "$wait_seconds" ] || break
  sleep 2; elapsed=$((elapsed + 2))
 done
 [ -n "$why" ] || listening || why='it is not listening on its port'
 [ -n "$why" ] || why=$(not_ready "$since")
 [ -n "$why" ] || systemctl is-active --quiet rupert-gateway || why='the existing gateway is no longer active'
 if [ -n "$why" ]; then echo "NOT KEPT: $why."; exit 1; fi
 kept=1
 systemctl stop "rupert-gateway-$room-update-$label-rollback.timer" >/dev/null 2>&1 || true
 echo "KEPT. $unit runs the new files: up, listening on its port and reading Home Assistant."
 echo "Undo later with: sudo sh $backup/restore.sh"
 exit 0
fi

if [ "$mode" = adopt ]; then
 label=$(stamp)
 backup=/var/backups/rupert-gateway-$room-adopt-$label
 test ! -e "$backup"
 install -d -o root -g root -m700 "$backup"
 # The room instances running now: they stop with the existing gateway (PartOf it) and are
 # started again after the swap, and again by the restore.
 active=
 for other_file in /etc/systemd/system/rupert-gateway-*.service; do
  [ -f "$other_file" ] && [ ! -L "$other_file" ] || continue
  other=${other_file##*/rupert-gateway-}; other=${other%.service}
  [ "$(sed -n 1p "$other_file")" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $other" ] || continue
  if systemctl is-active --quiet "rupert-gateway-$other.service"; then active="$active rupert-gateway-$other.service"; fi
 done
 for u in $active; do echo "$u"; done > "$backup/active"
 { printf '#!/bin/sh\n# Puts back the gateway this host ran before it was adopted as the %s instance, and the\n# room instances that were running. The instance'"'"'s ledger and cache are kept in this directory.\nset -eu\nroom=%s\n' "$room" "$room"
   cat <<'RESTORE'
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in "/var/backups/rupert-gateway-$room-adopt-"*) ;; *) echo 'not an adoption backup of this room' >&2; exit 1 ;; esac
unit=rupert-gateway-$room.service; unit_file=/etc/systemd/system/$unit
config=/etc/rupert-gateway-$room; state=/var/lib/rupert-gateway-$room-cache
anchor=/etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf
systemctl disable --now "$unit" >/dev/null 2>&1 || true
if systemctl is-active --quiet "$unit"; then echo "refusing: $unit would not stop" >&2; exit 1; fi
rm -f "$anchor"
if [ -f "$unit_file" ] && [ "$(sed -n 1p "$unit_file")" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $room" ]; then rm -f "$unit_file"; fi
if [ -f "$config/.install_room_instance" ] && [ "$(cat "$config/.install_room_instance")" = "room=$room" ]; then rm -rf "$config"; fi
if [ -L "$state" ]; then rm -f "$state"
elif [ -d "$state" ]; then rm -rf "$backup/instance-state"; cp -a "$state" "$backup/instance-state"; rm -rf "$state"; fi
systemctl daemon-reload
systemctl reset-failed "$unit" >/dev/null 2>&1 || true
systemctl restart rupert-gateway
while IFS= read -r u; do [ -z "$u" ] || systemctl start "$u" || true; done < "$backup/active"
RESTORE
 } > "$backup/restore.sh"
 chmod 700 "$backup/restore.sh"
 echo "Backup and restore: $backup"
 phase=prepare; kept=
 finish_adopt() {
  status=$?
  trap - EXIT HUP INT TERM
  if [ -z "$kept" ]; then
   if [ "$phase" = prepare ]; then
    remove_instance >/dev/null 2>&1 || echo "REMOVAL INCOMPLETE: look at $unit_file, $config and $state" >&2
    echo 'nothing was changed'
   else
    echo "ROLLING BACK. Putting the gateway that ran here back."
    if sh "$backup/restore.sh"; then
     systemctl stop "rupert-gateway-$room-adopt-$label-rollback.timer" >/dev/null 2>&1 || true
     echo "ROLLED BACK. The gateway that ran here runs again, as it was; the $room instance is gone."
    else
     echo "ROLLBACK INCOMPLETE: the rollback timer runs $backup/restore.sh again; or run it by hand." >&2
    fi
   fi
   [ "$status" != 0 ] || status=1
  fi
  rm -rf "$first_stage" "$effective"
  exit "$status"
 }
 trap finish_adopt EXIT
 trap 'exit 1' HUP INT TERM
 # The instance, beside the gateway that runs: nothing that one reads changes.
 install -d -o root -g "$group" -m750 "$config"
 for file in $files; do [ "$file" = instance.env ] || put "$file" "$config/$file"; done
 printf 'room=%s\n' "$room" > "$config/.install_room_instance"; chmod 644 "$config/.install_room_instance"
 install -d -o "$account" -g "$group" -m700 "$state"
 unit_text > "$unit_file"; chmod 644 "$unit_file"
 systemd-analyze verify "$unit_file"
 # Should this script die where it cannot clean up (power, kill -9), the restore runs anyway.
 systemd-run --unit="rupert-gateway-$room-adopt-$label-rollback" --on-active="$((wait_seconds + 270))s" /bin/sh "$backup/restore.sh" >/dev/null
 phase=swap
 { printf '# Created by install_room_instance.sh --adopt-existing %s: the gateway that ran here is the %s\n# room=%s\n' "$room" "$room" "$room"
   printf '# instance now. This unit runs nothing; the room instances are PartOf it. Undo: %s/restore.sh\n' "$backup"
   printf '[Service]\nType=oneshot\nRemainAfterExit=yes\nRestart=no\nExecStart=\nExecStart=/bin/true\n'; } > "$anchor_file.next"
 chmod 644 "$anchor_file.next"; mv "$anchor_file.next" "$anchor_file"
 systemctl daemon-reload
 systemctl stop rupert-gateway
 # The ledger, the display cache and the TV's recents, once the gateway that wrote them has
 # stopped: the ledger through SQLite's own backup; the originals stay for the restore.
 printf '%s\n' "$carried" | sed -n '2,$p' | while IFS='=' read -r name source; do
  case "$name" in light-actions.sqlite3|display.json|tv-recents.json) ;; *) echo 'unexpected state file' >&2; exit 1 ;; esac
  [ -f "$source" ] && [ ! -L "$source" ] || continue
  if [ "$name" = light-actions.sqlite3 ]; then
   python3 - "$source" "$state/$name" <<'PY'
import os,sqlite3,sys
source=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True,timeout=10);copy=sqlite3.connect(sys.argv[2])
source.backup(copy);copy.close();source.close();os.chmod(sys.argv[2],0o600)
PY
  else cp "$source" "$state/$name"; chmod 600 "$state/$name"; fi
  chown "$account:$group" "$state/$name"
 done
 systemctl start rupert-gateway
 systemctl enable "$unit" >/dev/null 2>&1
 since=$(date '+%Y-%m-%d %H:%M:%S')
 systemctl start "$unit"
 for u in $active; do systemctl start "$u"; done
 echo "Started $unit in place of the gateway that ran here, and$active again. Watching for $wait_seconds seconds before keeping it."
 restarts=$(systemctl show "$unit" -p NRestarts --value)
 elapsed=0; why=
 while :; do
  systemctl is-active --quiet "$unit" || why='it did not stay up'
  [ "$(systemctl show "$unit" -p NRestarts --value)" = "$restarts" ] || why='systemd had to restart it'
  systemctl is-active --quiet rupert-gateway || why='the existing gateway, now the anchor, is not active'
  for u in $active; do systemctl is-active --quiet "$u" || why="$u did not come back"; done
  [ -z "$why" ] || break
  [ "$elapsed" -lt "$wait_seconds" ] || break
  sleep 2; elapsed=$((elapsed + 2))
 done
 [ -n "$why" ] || listening || why='it is not listening on its port'
 [ -n "$why" ] || why=$(not_ready "$since")
 if [ -n "$why" ]; then echo "NOT KEPT: $why."; exit 1; fi
 kept=1
 systemctl stop "rupert-gateway-$room-adopt-$label-rollback.timer" >/dev/null 2>&1 || true
 echo "KEPT. The gateway that ran here is the $room instance ($unit), on the same port with the same tablet credential."
 echo "Undo with: sudo sh $backup/restore.sh"
 exit 0
fi

# Everything that can refuse has been checked, and nothing exists yet. From here on, any
# failure or interruption removes what was created.
created=; kept=
finish() {
 status=$?
 trap - EXIT HUP INT TERM
 [ -z "$first_stage" ] || rm -rf "$first_stage"
 rm -rf "$effective"
 if [ -n "$created" ] && [ -z "$kept" ]; then
  echo "NOT KEPT. Removing the $room instance again; the existing gateway was not touched."
  remove_instance || echo "REMOVAL INCOMPLETE: look at $unit_file, $config and $state" >&2
  [ "$status" != 0 ] || status=1
 fi
 exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
created=1
install -d -o root -g "$group" -m750 "$config"
for file in devices.json lights.json; do put "$file" "$config/$file"; done
[ ! -e "$stage/tv.json" ] || put tv.json "$config/tv.json"
[ ! -e "$stage/adapter.json" ] || put adapter.json "$config/adapter.json"
[ ! -e "$stage/doorbell.json" ] || put doorbell.json "$config/doorbell.json"
[ ! -e "$stage/tvtext.json" ] || put tvtext.json "$config/tvtext.json"
for file in $extras; do put "$file" "$config/$file"; done
put room.json "$config/room.json"
put interface.json "$config/interface.json"
[ ! -e "$stage/room-scenes.json" ] || put room-scenes.json "$config/room-scenes.json"
[ ! -e "$stage/room-lights.json" ] || put room-lights.json "$config/room-lights.json"
printf 'room=%s\n' "$room" > "$config/.install_room_instance"; chmod 644 "$config/.install_room_instance"
install -d -o "$account" -g "$group" -m700 "$state"
unit_text > "$unit_file"
chmod 644 "$unit_file"
systemd-analyze verify "$unit_file"
systemctl daemon-reload
systemctl enable "$unit"
systemctl start "$unit"
echo "Started $unit. Watching it for $wait_seconds seconds before keeping it."
# Kept only if it is up at every look, systemd never had to restart it, and it is listening
# on its port at the end.
elapsed=0; healthy=1
while :; do
 systemctl is-active --quiet "$unit" || healthy=
 [ "$(systemctl show "$unit" -p NRestarts --value)" = 0 ] || healthy=
 [ -n "$healthy" ] || break
 [ "$elapsed" -lt "$wait_seconds" ] || break
 sleep 2; elapsed=$((elapsed + 2))
done
if [ -n "$healthy" ] && ! listening; then healthy=; echo 'the instance is running and not listening on its port'; fi
[ -n "$healthy" ] || exit 1
systemctl is-active --quiet rupert-gateway || { echo 'the existing gateway is no longer active'; exit 1; }
kept=1
echo "KEPT. $unit stayed up and is listening on its port."
echo "Change it later with: sudo sh install_room_instance.sh --update $room STAGE"
echo "Remove it later with: sudo sh install_room_instance.sh --remove $room"
