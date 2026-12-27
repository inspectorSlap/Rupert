# Development appliance startup

The model-guarded installer replaces greetd's default greeter command through a separate `zz-rupert-surface.conf` drop-in. The original Phrog configuration remains intact. The read-only feed is visible without a login; this is an intentional home-appliance session, not an unlocked desktop. Runtime and compositor run as the existing unprivileged `greetd` account. Code is root-owned, device credentials are owner-only, and mutable display state lives in `/var/lib/rupert-surface`. Startup prefers that validated cache, labels it as waiting for the gateway, and falls back to the packaged connecting screen if the cache is absent or invalid. Verified gateway synchronization clears the saved-display banner.

Stage the matching ARM64 `rupert-surface` binary, files in this directory, a read-only `startup.json`, private `client.json` and public `ca.pem`. The client configuration must reference `/etc/rupert-surface/ca.pem`. Run `sh install.sh STAGING_DIRECTORY` as root on the authorized SM-T385. No secrets or device identifiers belong in Git. The installer arms an independent ten-minute rescue timer before activating startup. After verifying rendering, transport and reboot recovery, explicitly disable `rupert-surface-install-rescue.timer`; otherwise it restores login. Remove private staging credentials after successful installation.

The runtime writes an atomic, content-free heartbeat in `/run` every two seconds, with monotonic time, process ID, rendered-frame count and exposure state. A low-frequency redraw requests render progress. The root supervisor samples every five seconds: event-loop or frame stalls lasting over thirty seconds trigger session restart, with sixty seconds of startup grace. An unexpectedly unexposed stalled window is not exempt from frame checks. Intentional panel-off is now tracked by the root power controller, and fresh application heartbeats remain mandatory. Network loss alone does not restart the UI. Three watchdog recoveries or observed unexpected runtime-process replacements in ten minutes restore the original login screen. Planned upgrades stop supervision before replacing the session, then restart it. Recovery history is root-private; it is not cleared automatically to defeat the fallback. Systemd supervises the watchdog itself with a two-minute liveness deadline.

Content-free health check: `sudo /opt/rupert-surface/status.sh`.

Manual rollback: `sudo /opt/rupert-surface/restore-login.sh`. This disables supervision, removes only the appliance override, and restores the existing login configuration. It preserves runtime files, cache, credentials, SSH and USB networking for diagnosis. Installation and rollback do not flash firmware or modify another tablet.

This is a single-device development installation. Signed updates, enrollment, arbitrary command execution, hardware watchdogs, multi-day reliability and multi-day power measurements are outside this implementation. Render progress proves frame submission, not human-visible image quality or touch response.

## Repeating graphical qualification

After validating startup, copy `qualify.py` privately to the tablet and run it in a bounded transient service: `systemd-run --unit=rupert-graphical-endurance --property=RuntimeMaxSec=1840 /usr/bin/python3 /private/path/qualify.py`. It verifies the SM-T385 model and records thirty-second samples for thirty minutes in root-private `/var/lib/rupert-supervisor/graphical-endurance.jsonl`. A 65°C guard restores login; stale heartbeats fail the measurement. Do not start a second run over an active one. Collect the journal's completion result and samples before reusing the unit or result path. A service simply being inactive does not by itself prove success.

The measurements cover frame submission, process continuity, heartbeat age, RSS, available RAM and temperature. They do not establish visible-image quality, touch response, battery life or multi-day reliability. Raw samples include ephemeral process identifiers and stay private; publish only reviewed aggregates.

## Idle display and sleep policy

Install the distribution's `swayidle` and `wlopm` packages before running the installer. `/etc/rupert-surface/power.json` is root-owned configuration: default dim after 120 seconds to 25% of the saved brightness, panel off after 300 seconds, and suspend after 600 seconds only on battery. A battery suspend value of zero disables automatic suspend. Plugged-in operation remains online with the panel off. New feed data does not reset inactivity. Real Wayland seat activity wakes the display and restores the saved brightness; no input contents are collected.

The power service uses standard compositor idle notifications and output power control. Confirmed panel-off and a fresh root-owned state file allow the watchdog to tolerate absent frames, but never a stale application heartbeat. Resume gets a bounded rendering grace period; the policy resets its idle clock. Ordinary suspend explicitly honors system inhibitors. The current RTC-guarded endurance harness also honors inhibitors. Launch it as a detached transient service and close SSH before a scheduled suspend. Do not poll the tablet over SSH during its test window: PAM sessions can block sleep and invalidate the run.

Stopping or crashing the power service restores panel power and saved brightness. Login rollback disables both appliance services. `systemctl kill --kill-whom=main --signal=USR1 rupert-surface-power` requests a wake/reset remotely. After changing power.json, restart only the power service. Whole-device suspend can require the hardware power button to wake; physical wake behavior and battery-triggered scheduling are recorded separately from software/RTC qualification.

## Local screen brightness

The trusted runtime offers a dedicated 1–100% screen slider. It writes a short integer to `/run/rupert-surface/brightness-request`; the power service accepts only a bounded regular file owned by the greeter account, rejecting symlinks and invalid values. It never executes request contents. The service maps the percentage to the driver's normal maximum, saves the selected level, and restores it after idle dimming and service restart. It publishes only selected percentage and freshness in `/run/rupert-power/brightness.json`. That directory is traversable, but watchdog state remains mode 0600. Gateway interface definitions cannot invoke this control or select paths. The UI disables the slider if status is unavailable or stale. Brief brightness visual glitches and a slider acknowledgement jump are known and deferred.

## Longer RTC wake qualification

`endurance.py` runs one hour with private samples every thirty seconds and an RTC-guarded suspend cycle about every eight awake minutes. It resets initial inactivity and maintains a fallback alarm between cycles. It stops on a changed runtime PID, stale heartbeat, incomplete suspend, temperature at 65°C, or battery below 20%. The original power policy remains installed. The result is recorded only at completion; a running process is not a passing result. This checks software/RTC recovery, not physical-button reliability or battery life. Use a single transient systemd service with a 4,200-second cap and retain failed-run evidence before another run. Do not run other RTC tests concurrently.

For a shorter regression run on a new binary, use `endurance.py --duration 900 --cycle 240 --name lighting-endurance` in a single transient service capped at 1,100 seconds. Duration is bounded to 600–7,200 seconds and cycle spacing to 120–480 awake seconds. A distinct name creates a new private result file exclusively; it never overwrites a previous result. The global lock prevents concurrent runs. Record the installed binary hash, final result, cycle counters, heartbeat and memory range, and cleared RTC alarm. Retain the previous one-hour evidence separately: a fifteen-minute pass is not a one-hour or multi-day qualification.

Collect endurance results only after the bounded duration has elapsed, allowing a short completion margin. Read-only gateway-side logging is safe during the interval because it does not create a tablet login. The harness records rejected suspend requests (bounded stderr) and stops without bypassing the inhibitor; retain that failed result. A subsequent successful retry remains a separate result. Keep raw stderr private because it may contain local session details.

For a physical Home-wake qualification, distinguish dimming, panel-off and kernel suspend. A successful kernel counter does not by itself prove a dark display. The latest controlled test explicitly used the existing Wayland output-power command to turn DSI-1 off, verified backlight `bl_power=4`, then requested inhibitor-respecting suspend after closing SSH. A three-minute RTC fallback and automatic panel/saved-brightness restoration bounded the test. Record the operator's actual Home press and visible/touch outcome separately; an unpressed Home button followed by RTC wake is not a button failure or success. 

## Additive bedroom binding upgrade

`install-bedroom-bindings.sh STAGE` upgrades only the runtime binary and power daemon on the guarded development model. Stage those files plus a reviewed SHA256SUMS manifest. The script retains both previous files under `/var/lib/rupert-bedroom-bindings-backup`, refuses to overwrite that backup, and arms a 180-second rollback before replacing either file. Verify new hashes, rendering heartbeat, fresh phase mailbox, live snapshot, light availability and service health before stopping `rupert-bedroom-bindings-rollback.timer`. The mailbox may not exist until the daemon receives a fresh runtime heartbeat; bounded startup checks must allow for that ordering. Retain the backup and its restore.sh for manual rollback. Do not run during a charging/endurance measurement.

`install-bedroom-pack.sh` (the first bedroom UI install, 2026-12-06) is retired (2026-12-10): it put
`bedroom-session.sh`, a static session, over `session.sh`, and today that would undo the held screen
orientation and the unit manifest on whatever tablet it ran. It now refuses, changes nothing and
points to `upgrade-runtime.sh` (`test_install_bedroom_pack.sh`).

## Bedroom pack trial bundle

`build-bundle.sh REVISION OUTPUT` builds the ARM64 runtime from one committed revision
in a throwaway Alpine edge container and writes a staging directory with `SHA256SUMS`. It stops if
the container's Qt is not the tablet's version, or if any test fails. Tests are found, not listed:
`tools/test-all.sh shell ha` on that revision (every installer sandbox, each in its own container
with no network; the Home Assistant-side tests in its image), then against the ARM64 build ctest,
the QML pack tests (from a separate simulator tree), every `runtime/appliance` test, the whole
gateway suite with the real-TLS Qt probe, and the gateway/home-assistant tests that need no Home
Assistant. `tablet/` holds the runtime, `session.sh`, the `upgrade-bedroom-*.sh` installers with
the `surface-lib.sh` they source, `unit.py` and `set-unit.sh`. `gateway/` holds every module
`refresh_gateway.sh` can replace or add (the build stops if one is missing); `unit/` holds a new
unit's files for `install-unit.sh` and the SM-T380 image, `unit.py`, `power.py` and `watchdog.py`
included, apart from the deployment's `startup.json` and `ca.pem`.

`upgrade-bedroom-pack.sh STAGE [software|opengl]` replaces the runtime binary, `power.py` and
`session.sh`, writes `/etc/rupert-surface/surface` and, for `software` (the default),
`/etc/rupert-surface/render`. It backs up what it replaces in
`/var/lib/rupert-bedroom-upgrade-backup` and arms a 180-second rollback first. Nothing else is
touched. `session.sh` reads both words strictly; with neither present it runs exactly the
command and environment it did before.

`gpu_trial.py` is a bounded watch for one trial: on a new kernel GPU fault, or the window not
shown while the power phase is awake, it records privately, runs a restore script and reboots.
It exists because the first deployment of the pack ended in a GPU lockup that only a reboot
cleared.

## Unit manifest, room switch and reboot-proof rollbacks (2026-12-10)

**The unit manifest.** `/etc/rupert-surface/unit.json` (root, 0644) is a tablet's room identity:
its surface (room pack), renderer, the gateway instance that serves its room (host, port, server
name) and the features the runtime advertises. `unit.py` is its one reader and checker; its
`FEATURES` table matches the runtime's own (`unit_manifest.h`). `session.sh` reads the manifest when it
is there and `unit.py` accepts it (root-owned, not writable by others, strict JSON, at most 4 KiB),
and turns it into exactly the flags the one-word files used to give; an unknown feature in it is
logged and left out. With no manifest, or one that is refused, the one-word files are read as
before. The tablet's credential stays in `client.json`; a manifest never holds a token. Examples:
`runtime/examples/rooms/`.

**The runtime** answers `rupert-surface --features` and `--surfaces` (what it can advertise, which
packs it bundles) before starting Qt, so installers check the binary rather than a script. An
option it does not know is logged and ignored instead of ending the process (which used to
crash-loop into the login fallback).

**The runtime reads the manifest too (2026-12-10).** With `--unit FILE` the runtime takes its
surface, features and (when the session has not chosen a Qt Quick backend) software drawing from
the manifest itself, by `unit.py`'s rules (`runtime/unit_manifest.h`; `rupert-surface --read-unit
FILE` prints what it read): an unknown feature, or the call without the doorbell, is left out with
a warning and never ends the runtime; anything else malformed refuses the file and the runtime
uses its flags. `session.sh` hands an accepted manifest over as one argument,
`--unit=/etc/rupert-surface/unit.json`, and still passes the flags it made from it: those are the
fallback, and a runtime from before `--unit` drops the unknown argument (checked with r4aec9fb's
code) and runs from them exactly as before. The runtime's start line `{"event":"unit","from":...}`
says which it used: `manifest`, `flags`, or `flags-unit-refused`.

**Screen orientation (2026-12-10).** A pack's `manifest.json` names its `orientation` (portrait
for every pack today; `rupert-surface --orientations` lists them) and the unit manifest carries
it (absent = portrait). At every start `session.sh` writes `/run/rupert-surface/phoc.ini` with
only the panel's section, `[output:DSI-1]` `rotate = <transform>` and
`drm-panel-orientation = false`, and starts phoc with it, so the panel never follows the DRM panel
orientation or the way the tablet happened to lie; the stock `/usr/share/phosh/phoc.ini` has no
section for the panel. `status.sh` prints the held transform. Checked against phoc 0.59.

**`set-unit.sh STAGE LABEL [--switch ROOM]`** is the one installer for the manifest. The stage
holds `set-unit.sh surface-lib.sh session.sh unit.py`, optionally `rupert-surface`, with a
`SHA256SUMS`.
- *migrate* (nothing else staged): writes the manifest from the words in use and the gateway
  from `client.json`. It refuses unless the running runtime was started with exactly what the
  words say, and after the restart checks the new runtime runs with the same flags again. The
  words stay, untouched, as the rollback.
- *set* (`unit.json` staged): installs that manifest for the same room, checked against the
  runtime that will run it.
- *switch* (`rooms/ROOM.json` staged): the tablet becomes ROOM. The runtime that will run it must
  bundle ROOM's pack and know its features (stage a newer runtime if not). The tablet's own
  credential for ROOM's instance is `client-ROOM.json`, made on the tablet; if it is missing, the
  enrolment hook `/opt/rupert-surface/hooks/enroll-room ROOM HOST PORT SERVER_NAME OUT` (root-owned,
  provided by the gateway side) is run to make it; with no hook, or a failing one, nothing changes.
  The previous manifest (or words), `client.json`, session script, `unit.py` and runtime are
  backed up and come back on rollback. Credentials are never copied between tablets.

Every mode backs up to `/var/lib/rupert-surface-unit-backup-LABEL`, arms the rollback before the
session stops, and restores the previous state at once if the restarted runtime does not run with
the new manifest within about 90 seconds.

**Rollbacks survive a reboot** (`surface-lib.sh`, used by `set-unit.sh`, `upgrade-bedroom-*.sh`
and `switch-room-lights.sh`): each arms a persistent `NAME.service` + `NAME.timer`
(`OnActiveSec=180s`, enabled under `timers.target`), so a crash, lockup or power cut inside the
window still rolls back 180 seconds after the next boot. **Keep a change with
`systemctl disable --now NAME.timer`**; `systemctl stop` alone is no longer enough (the timer would
start again at the next boot). Roll back at once with `systemctl start NAME.service`. A rollback
that ran disables its own timer; one that failed is tried again after the next boot. Every
installer that uses it needs `surface-lib.sh` beside it in the stage.

`upgrade-bedroom-tv.sh`, `upgrade-bedroom-room.sh`, `upgrade-bedroom-pack.sh` and
`switch-room-lights.sh` write one-word files, so they refuse a tablet that has a manifest.
`upgrade-runtime.sh` on such a tablet requires a staged `session.sh` that reads the
manifest and, for a runtime that can list them, every feature and the pack the tablet uses.
`install-unit.sh` writes the manifest (from a staged `unit.json`, or from the four-word `words`
line) and no word files; its stage needs `unit.py`.

Tests: `test_unit.py`, `test_session.py` (including the words-to-manifest equivalence for every
live tablet), and the container sandboxes `test_set_unit.sh`, `test_install_unit.sh` and the four
`test_upgrade_*.sh`.
