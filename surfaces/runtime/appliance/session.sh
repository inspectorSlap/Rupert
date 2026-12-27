#!/bin/sh
set -eu
umask 077
export QT_QPA_PLATFORM=wayland QT_QUICK_CONTROLS_STYLE=Basic QSG_RHI_BACKEND=opengl QSG_INFO=1
# Local configuration is root-owned and never taken from the gateway.
#
# The unit manifest (/etc/rupert-surface/unit.json, read by unit.py) says which surface this
# tablet shows, how it draws and which features the runtime advertises. When it is there and
# unit.py accepts it, it is all that is read. Without it, or when unit.py refuses it, the
# one-word files below are read exactly as before; they stay on the tablet as the rollback.
#
# An accepted manifest is also handed to the runtime itself (--unit=FILE, one argument), which
# reads it with the same rules (runtime/unit_manifest.h). The flags made from it are passed as
# well and are the fallback: a runtime that refuses the file uses them, and a runtime from
# before --unit drops the unknown argument (it logs it) and uses them as it always has.
#
# Each word file holds one lower-case word. A missing, malformed or unknown word changes nothing.
word() {
    w=
    if [ -f "$1" ]; then
        size=$(wc -c < "$1" | tr -d ' ')
        if [ "$size" -le 33 ]; then
            IFS= read -r w < "$1" || true
            # Lower-case letters only, spelled out so no locale can widen the range.
            case "$w" in ''|*[!abcdefghijklmnopqrstuvwxyz]*) w= ;; esac
            # The file must be exactly that one word and at most a newline: no second line,
            # no byte the shell dropped while reading.
            [ "$size" -eq "${#w}" ] || [ "$size" -eq "$((${#w} + 1))" ] || w=
        fi
    fi
    printf %s "$w"
}
unit=
unitarg=
if [ -e /etc/rupert-surface/unit.json ]; then
    if unit=$(/usr/bin/python3 /opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json); then
        unit="$unit
"
    else
        unit=
        echo 'rupert-surface-session: unit.json refused; reading the one-word files' >&2
    fi
fi
# The panel's transform: portrait ("normal") unless the unit manifest names its pack's other
# orientation. Every start writes it into the compositor's configuration (below).
transform=normal
if [ -n "$unit" ]; then
    # Four lines: surface, renderer, features, transform. unit.py has checked them; they are
    # checked again here because they become part of a command line or a configuration file.
    { IFS= read -r surface || true; IFS= read -r render || true; IFS= read -r features || true; IFS= read -r transform || true; } <<EOF
$unit
EOF
    case "$transform" in normal|90|180|270) ;; *) transform=normal ;; esac
    case "$surface" in *[!abcdefghijklmnopqrstuvwxyz]*) surface= ;; esac
    [ "${#surface}" -le 32 ] || surface=
    if [ "$render" = software ]; then export QT_QUICK_BACKEND=software; fi
    unitarg=' --unit=/etc/rupert-surface/unit.json'
    flags=
    set -f
    for f in $features; do
        case "$f" in -*|*[!abcdefghijklmnopqrstuvwxyz-]*) continue ;; esac
        [ "${#f}" -le 32 ] || continue
        flags="$flags --$f"
    done
    set +f
else
    # Which bundled surface this tablet shows. It grants nothing; the runtime shows its default
    # interface for a name it does not bundle.
    surface=$(word /etc/rupert-surface/surface)
    # "software" draws the interface on the CPU into shared-memory buffers, so the interface
    # process sends nothing to the GPU. Anything else is OpenGL, as before.
    if [ "$(word /etc/rupert-surface/render)" = software ]; then export QT_QUICK_BACKEND=software; fi
    # "enabled" makes the runtime tell the gateway it takes TV rows and sends TV keys. Write it
    # only once the gateway has the TV adapter: an older gateway refuses a client that says so,
    # and the tablet would then not connect at all.
    flags=
    if [ "$(word /etc/rupert-surface/tv)" = enabled ]; then flags="$flags --tv"; fi
    # The same for room level, tone and scenes, and with the same caution.
    if [ "$(word /etc/rupert-surface/lightgroups)" = enabled ]; then flags="$flags --light-groups"; fi
    # Several independent lights (the kitchen), with the same caution.
    if [ "$(word /etc/rupert-surface/roomlights)" = enabled ]; then flags="$flags --room-lights"; fi
    # The doorbell (doorbell-v1), with the same caution: the gateway is updated first. "call" is the
    # doorbell and its call as well (doorbell-call-v1: listen to and watch the door).
    case "$(word /etc/rupert-surface/doorbell)" in
        enabled) flags="$flags --doorbell" ;;
        call) flags="$flags --doorbell --doorbell-call" ;;
    esac
fi
# The screen never follows the accelerometer or the panel's reported orientation: phoc takes the
# panel's transform from its configuration once, when the output appears, before the runtime
# draws. phoc 0.59 uses an output's "rotate" only with "drm-panel-orientation = false"; with
# the default (true) the DRM connector's panel orientation replaces it, and with no section for
# the output at all (the stock /usr/share/phosh/phoc.ini has none for DSI-1) the panel
# orientation is used too. A tablet once started in landscape because of it. The stock file
# holds nothing else for this tablet (only commented lines and virtual-machine outputs), so the
# session's file is just the panel's section, written afresh at every start. If it cannot be
# written the stock file is used, as before, and that is logged.
ini=/run/rupert-surface/phoc.ini
phoc_ini() {  # FILE
    printf '%s\n' '# Written by /opt/rupert-surface/session.sh at every start: the panel is held at one' \
        '# orientation, the unit manifest'"'"'s (portrait unless its pack says otherwise).' \
        '[output:DSI-1]' "rotate = $transform" 'drm-panel-orientation = false' > "$1.next" && mv -f "$1.next" "$1"
}
if ! phoc_ini "$ini" 2>/dev/null; then
    rm -f "$ini.next" 2>/dev/null || true
    if ini=$(mktemp "${TMPDIR:-/tmp}/rupert-surface-phoc.XXXXXX" 2>/dev/null) && phoc_ini "$ini" 2>/dev/null; then :; else
        ini=/usr/share/phosh/phoc.ini
        echo 'rupert-surface-session: cannot write the output configuration; the screen may follow the panel orientation' >&2
    fi
fi
exec systemd-cat -t rupert-surface-session dbus-run-session -- phoc --no-xwayland -C "$ini" -E "/opt/rupert-surface/rupert-surface --interface /etc/rupert-surface/startup.json --prefer-cache --cache /var/lib/rupert-surface/interface.json --transport-config /etc/rupert-surface/client.json --heartbeat /run/rupert-surface/heartbeat.json$unitarg${surface:+ --surface $surface}$flags"
