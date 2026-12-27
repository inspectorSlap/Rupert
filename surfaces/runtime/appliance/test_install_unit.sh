#!/bin/sh
# Runs install-unit.sh against a fake fresh tablet: the unit manifest it writes from a staged
# unit.json or from the four-word line, and its refusals.
# For a throwaway container only: it must be root, needs /usr/bin/python3, creates the user
# greetd if missing, and creates /opt/rupert-surface, /etc/rupert-surface, /etc/phrog and units
# in /etc/systemd/system. It refuses to run anywhere those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
[ -x /usr/bin/python3 ] || { echo 'needs /usr/bin/python3' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /etc/phrog /etc/systemd/system/rupert-surface-install-rescue.timer; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
getent passwd greetd >/dev/null || useradd -M greetd 2>/dev/null || adduser -D -H greetd
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs" "$work/backlight"; : > "$calls"
for c in systemctl loginctl pkill swayidle wlopm; do printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; done
printf '#!/bin/sh\necho "linux-vdso.so.1"\n' > "$stubs/ldd"
# systemctl show greetd -p ExecStart must name the appliance's greeter configuration.
printf '#!/bin/sh\necho "systemctl $*" >> %s\ncase "$*" in "show greetd"*) echo "greetd -c /etc/rupert-surface/greetd.toml" ;; esac\nexit 0\n' "$calls" > "$stubs/systemctl"
chmod +x "$stubs"/*
export PATH="$stubs:$PATH"
fail() { echo "FAIL: $1" >&2; exit 1; }
printf 'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)\000' > "$work/model"
sed -e "s#/proc/device-tree/model#$work/model#" -e "s#/sys/class/backlight/1a94000.dsi.0#$work/backlight#" "$here/install-unit.sh" > "$work/install.sh"
grep -q "$work/model" "$work/install.sh" && grep -q "$work/backlight" "$work/install.sh" || fail 'could not point the installer at the fakes'
fresh() {
    rm -rf /opt/rupert-surface /etc/rupert-surface /etc/systemd/system/greetd.service.d /etc/systemd/system/rupert-surface-install-rescue.* /etc/tmpfiles.d/rupert-surface.conf
    mkdir -p /etc/phrog; : > /etc/phrog/greetd-config.toml; : > "$calls"
}
stage=$work/stage
make_stage() {  # room: unit.json | words | none; runtime: new | old
    rm -rf "$stage"; mkdir "$stage"
    for f in session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml rupert-surface-watchdog.service rupert-surface-power.service; do cp "$here/$f" "$stage/"; done
    echo '{}' > "$stage/startup.json"; echo '{}' > "$stage/power.json"; echo 'not a real certificate' > "$stage/ca.pem"
    printf '{"ca_file": "/etc/rupert-surface/ca.pem", "device_id": "test-unit", "host": "gateway.test", "port": 9444, "server_name": "gateway.test", "token": "not-a-real-token"}\n' > "$stage/client.json"
    if [ "$2" = new ]; then printf '#!/bin/sh\ncase "$1" in --features) printf "tv\\nlight-groups\\nroom-lights\\ndoorbell\\ndoorbell-call\\n" ;; --surfaces) printf "bedroom\\nfamilyroom\\nkitchen\\n" ;; *) exit 1 ;; esac\n' > "$stage/rupert-surface"
    else printf '#!/bin/sh\nexit 1\n' > "$stage/rupert-surface"; fi
    files='rupert-surface session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml startup.json power.json ca.pem client.json rupert-surface-watchdog.service rupert-surface-power.service'
    case "$1" in
    unit.json) printf '{"version": 1, "surface": "familyroom", "render": "software", "gateway": {"host": "gateway.test", "port": 9444, "server_name": "gateway.test"}, "features": ["tv", "light-groups"]}\n' > "$stage/unit.json"; files="$files unit.json" ;;
    words) printf 'familyroom software enabled disabled' > "$stage/words"; files="$files words" ;;
    esac
    (cd "$stage" && sha256sum $files > SHA256SUMS)
}
unit() { /usr/bin/python3 -c 'import json; print(json.dumps(json.load(open("/etc/rupert-surface/unit.json")), sort_keys=True))'; }

# 1. A staged manifest, checked against the runtime, is installed as unit.json; no words are written.
fresh; make_stage unit.json new
sh "$work/install.sh" "$stage" >/dev/null || fail 'install with unit.json'
[ "$(unit)" = '{"features": ["tv", "light-groups"], "gateway": {"host": "gateway.test", "port": 9444, "server_name": "gateway.test"}, "render": "software", "surface": "familyroom", "version": 1}' ] || fail "unit.json: $(unit)"
[ "$(stat -c '%U %a' /etc/rupert-surface/unit.json)" = 'root 644' ] || fail 'unit.json owner or mode'
for w in surface render tv lightgroups; do [ ! -e "/etc/rupert-surface/$w" ] || fail "wrote the $w word"; done
cmp -s "$here/unit.py" /opt/rupert-surface/unit.py || fail 'unit.py not installed'
[ "$(stat -c '%U %a' /etc/rupert-surface/client.json)" = 'greetd 600' ] || fail 'client.json owner or mode'
grep -q 'systemctl enable --now rupert-surface-install-rescue.timer' "$calls" || fail 'rescue not armed'
# 2. The four-word line, the last line without a newline, gives the same manifest with the gateway from client.json.
fresh; make_stage words old
sh "$work/install.sh" "$stage" >/dev/null || fail 'install with words'
[ "$(unit)" = '{"features": ["tv"], "gateway": {"host": "gateway.test", "port": 9444, "server_name": "gateway.test"}, "render": "software", "surface": "familyroom", "version": 1}' ] || fail "unit.json from words: $(unit)"
grep -q token /etc/rupert-surface/unit.json && fail 'a credential reached unit.json'
# 3. Refusals change nothing.
refuses() {  # description; remaining = command. The caller prepared the stage.
    what=$1; shift; fresh
    if "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ ! -e /opt/rupert-surface ] && [ ! -e /etc/rupert-surface ] || fail "changed something: $what"
}
make_stage none new; refuses 'no room' sh "$work/install.sh" "$stage"
make_stage unit.json new; sed -i 's/9444/9445/' "$stage/client.json"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'a credential for another gateway' sh "$work/install.sh" "$stage"
make_stage unit.json new; printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) echo bedroom ;; *) exit 1 ;; esac\n' > "$stage/rupert-surface"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'a runtime without the room' sh "$work/install.sh" "$stage"
make_stage unit.json new; sed -i 's/"light-groups"/"garage"/' "$stage/unit.json"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'an unknown feature' sh "$work/install.sh" "$stage"
make_stage words old; printf 'familyroom software maybe disabled\n' > "$stage/words"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'a bad word' sh "$work/install.sh" "$stage"
make_stage words old; printf 'familyroom software\n' > "$stage/words"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'too few words' sh "$work/install.sh" "$stage"
make_stage unit.json new; grep -v 'unit.py session' "$here/session.sh" > "$stage/session.sh"; (cd "$stage" && sha256sum $(awk '{print $2}' SHA256SUMS) > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
refuses 'a session.sh that does not read unit.json' sh "$work/install.sh" "$stage"
make_stage unit.json new; echo tampered >> "$stage/unit.json"; refuses 'checksum mismatch' sh "$work/install.sh" "$stage"
make_stage unit.json new; rm "$stage/unit.py"; refuses 'no unit.py' sh "$work/install.sh" "$stage"
rm -rf /opt/rupert-surface /etc/rupert-surface /etc/phrog /etc/systemd/system/greetd.service.d /etc/systemd/system/rupert-surface-install-rescue.* /etc/tmpfiles.d/rupert-surface.conf "$work"
echo 'tablet fresh install sandbox: OK'
