#!/bin/sh
# install-bedroom-pack.sh is retired: it refuses, whatever it is given, changes nothing and points
# to upgrade-runtime.sh. As root (the throwaway test container) it is run against a fake
# appliance and every file is checked unchanged; elsewhere only what it calls and prints.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
# Anything that could change a tablet is a recorder here.
for c in systemctl systemd-run loginctl pkill install mv cp rm chmod sha256sum; do
    printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; chmod +x "$stubs/$c"
done
fail() { echo "FAIL: $1" >&2; exit 1; }
fake=no
if [ "$(id -u)" = 0 ] && [ ! -e /opt/rupert-surface ] && [ ! -e /var/lib/rupert-bedroom-pack-backup ]; then
    fake=yes
    mkdir -p /opt/rupert-surface
    for f in rupert-surface session.sh power.py; do echo "current $f" > "/opt/rupert-surface/$f"; done
fi
state() { if [ $fake = yes ]; then (cd / && sha256sum opt/rupert-surface/* 2>&1; ls -a /var/lib 2>&1); fi; }
before=$(state)
# A complete stage, as the old installer wanted it.
stage=$work/stage; mkdir -p "$stage"
echo 'new runtime' > "$stage/rupert-surface"; echo 'static session' > "$stage/bedroom-session.sh"
(cd "$stage" && /usr/bin/env sha256sum rupert-surface bedroom-session.sh > SHA256SUMS 2>/dev/null || shasum -a 256 rupert-surface bedroom-session.sh > SHA256SUMS)
for args in "$stage" "" "--help" "$stage extra"; do
    status=0
    # shellcheck disable=SC2086
    PATH="$stubs:$PATH" sh "$here/install-bedroom-pack.sh" $args > "$work/out" 2> "$work/err" || status=$?
    [ "$status" = 2 ] || fail "exit $status, not 2 (args: $args)"
    [ ! -s "$work/out" ] || fail "it printed to stdout (args: $args)"
    grep -q 'install-bedroom-pack.sh is retired' "$work/err" || fail "no refusal (args: $args)"
    grep -q 'Nothing was changed' "$work/err" || fail "no 'nothing changed' (args: $args)"
    grep -q 'upgrade-runtime.sh' "$work/err" || fail "no pointer to upgrade-runtime.sh (args: $args)"
    grep -q 'make-stdin-installer.py BUNDLE --upgrader runtime' "$work/err" || fail "no command to use (args: $args)"
done
[ ! -s "$calls" ] || { cat "$calls" >&2; fail 'it called something that changes a tablet'; }
[ "$(state)" = "$before" ] || fail 'a file changed'
[ ! -e /var/lib/rupert-bedroom-pack-backup ] || fail 'it made a backup directory'
# The pointer names an installer that exists, and the static session it would have installed is
# not what the session in the bundle is.
[ -f "$here/upgrade-runtime.sh" ] || fail 'upgrade-runtime.sh is not beside it'
grep -q 'drm-panel-orientation = false' "$here/session.sh" || fail 'session.sh no longer holds the orientation'
if grep -q 'drm-panel-orientation' "$here/bedroom-session.sh" 2>/dev/null; then fail 'bedroom-session.sh holds the orientation now: review the retirement'; fi
if [ $fake = yes ]; then rm -rf /opt/rupert-surface; fi
echo "install-bedroom-pack.sh retirement: ok (fake appliance: $fake)"
