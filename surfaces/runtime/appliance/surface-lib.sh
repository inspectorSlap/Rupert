# Shared by the tablet installers. Sourced, never run; POSIX sh, under the caller's set -eu.
# Ship it in every stage next to the installer that sources it.
#
# ---- A rollback that survives a reboot
#
# arm_rollback NAME RESTORE writes NAME.service, which runs RESTORE once, and NAME.timer,
# enabled under timers.target, which starts it 180 seconds after it is armed, or 180 seconds
# after the next boot if the tablet restarts first (crash, lockup, power cut). A transient
# systemd-run timer, used before, was lost on reboot and left an unaccepted change installed.
#
#   keep the change:      systemctl disable --now NAME.timer     (stop alone is not enough:
#                                                                 the timer would start again
#                                                                 at the next boot)
#   roll back at once:    systemctl start NAME.service
#
# A rollback that ran disables its own timer, so it runs once. If the restore itself fails,
# the timer stays enabled and it is tried again 180 seconds after the next boot.
rollback_units=/etc/systemd/system
rollback_window=180s
rollback_name_ok() {
    case "$1" in rupert-*-rollback) ;; *) return 1 ;; esac
    case "$1" in *[!a-z0-9-]*) return 1 ;; esac
    [ "${#1}" -le 80 ]
}
# Refuses, before anything changes, a name that is malformed or already has units: an
# earlier change of the same name may still be waiting for its window.
rollback_free() {
    rollback_name_ok "$1" || { echo "rollback: malformed unit name: $1" >&2; return 1; }
    if [ -e "$rollback_units/$1.timer" ] || [ -e "$rollback_units/$1.service" ]; then
        echo "rollback: $rollback_units/$1.timer or .service exists; remove it once that change is settled" >&2
        return 1
    fi
}
arm_rollback() {
    name=$1 restore=$2
    rollback_name_ok "$name" || { echo "rollback: malformed unit name: $name" >&2; return 1; }
    case "$restore" in /*) ;; *) echo 'rollback: the restore script needs an absolute path' >&2; return 1 ;; esac
    case "$restore" in *[!A-Za-z0-9/._-]*) echo 'rollback: the restore path has an unexpected character' >&2; return 1 ;; esac
    test -f "$restore"
    cat > "$rollback_units/$name.service.next" <<UNIT
[Unit]
Description=Roll back an unaccepted Rupert surface change ($name)
[Service]
Type=oneshot
ExecStart=/bin/sh $restore
ExecStartPost=/bin/systemctl disable $name.timer
UNIT
    cat > "$rollback_units/$name.timer.next" <<UNIT
[Unit]
Description=Rupert surface change on trial: rolls back unless accepted ($name)
[Timer]
OnActiveSec=$rollback_window
AccuracySec=1s
Unit=$name.service
[Install]
WantedBy=timers.target
UNIT
    chmod 644 "$rollback_units/$name.service.next" "$rollback_units/$name.timer.next"
    mv "$rollback_units/$name.service.next" "$rollback_units/$name.service"
    mv "$rollback_units/$name.timer.next" "$rollback_units/$name.timer"
    systemctl daemon-reload
    systemctl enable --now "$name.timer"
}
rollback_instructions() {  # NAME BACKUP
    printf 'Rollback is armed for 180 seconds, and survives a reboot: run the checks, then\n'
    printf '  systemctl disable --now %s.timer\n' "$1"
    printf 'to keep it. Roll back now: systemctl start %s.service. Later: sh %s/restore.sh\n' "$1" "$2"
}

# ---- What a runtime binary carries
#
# binary_list BINARY features|surfaces prints the binary's own list, one per line, or fails
# for a binary built before it could answer (it then exits on the unknown option). The
# binary answers before it starts Qt, so it needs no display.
binary_list() {
    case "$2" in features|surfaces) ;; *) return 2 ;; esac
    out=$(QT_QPA_PLATFORM=offscreen timeout 20 "$1" "--$2" 2>/dev/null) || return 1
    [ -n "$out" ] || return 1
    if printf '%s\n' "$out" | LC_ALL=C grep -q '[^a-z0-9-]'; then return 1; fi
    printf '%s\n' "$out"
}
# binary_orientations BINARY prints the binary's "pack orientation" lines (--orientations), or
# fails for a binary built before it could answer. unit.py checks the lines themselves.
binary_orientations() {
    out=$(QT_QPA_PLATFORM=offscreen timeout 20 "$1" --orientations 2>/dev/null) || return 1
    [ -n "$out" ] || return 1
    if printf '%s\n' "$out" | LC_ALL=C grep -q '[^a-z0-9 -]'; then return 1; fi
    printf '%s\n' "$out"
}

# ---- The session
stop_session() {
    systemctl stop rupert-surface-watchdog rupert-surface-power
    pkill -CONT -u greetd || true
    systemctl stop greetd
    loginctl terminate-user greetd || true
}
start_session() {
    rm -f /run/rupert-surface/heartbeat.json
    systemctl start greetd rupert-surface-watchdog rupert-surface-power
}
# runtime_pid prints the running runtime's process id, or nothing.
runtime_pid() { pgrep -u greetd -x rupert-surface 2>/dev/null | head -n1 || true; }
# wait_for_runtime OLD_PID prints the id of a runtime other than OLD_PID once one runs, or
# fails after about 90 seconds.
wait_for_runtime() {
    i=0
    while [ "$i" -lt 90 ]; do
        p=$(runtime_pid)
        if [ -n "$p" ] && [ "$p" != "$1" ]; then printf '%s\n' "$p"; return 0; fi
        i=$((i + 1)); sleep 1
    done
    return 1
}
