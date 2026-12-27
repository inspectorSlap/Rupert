# Deployment

How code gets from this repository to the Pi and the tablets, how every change is undone, and how
it is accepted. Current as of 2026-12-10.

The per-change installers below are being replaced by one stable path:
`install_room_instance.sh --update` on the Pi and one tablet installer with `--update` and
`--switch <room>`. This page is updated as each lands.

## One update for everything

`python3 tools/ops/update-all.py outputs/bundle-REV` brings the Pi's gateway code and then every wall
tablet, one at a time, to the same revision, and stops at the first that does not come back
connected; run it again to go on. `--check` changes nothing and fails if anything differs. The
installers below are what it runs. The Pi and the tablets are updated together, so that they never
drift apart. Which Pi, and what runs on it, are settings:
`RUPERT_PI=ACCOUNT@panels.local RUPERT_PI_RUNS="gateway recipes"` ([build/6-update.md](build/6-update.md)).

## Rules every deploy follows

1. **Check the replacement before removing anything.** Validate staged config and code against
   the installed gateway first; never stop or remove a working instance before its replacement is
   proven.
2. **Every change has an undo:** a backup plus a timed rollback that fires unless the change is
   accepted. Tablet rollbacks must survive a reboot (in progress).
3. **Watch every gateway instance** a change can affect — all of them share `/opt/rupert-gateway`.
4. **One Home Assistant token per gateway**, never the owner token.
5. **Nothing published** beyond the home network.
6. **Gateway before tablet; roll back tablet before gateway.**
7. Never print token files; never poll a TV; Cync gets one group command with at most one bounded
   second attempt, never a burst.
8. Physical results need the observation of a person in the room, by the physical-test protocol
   (say the action, wait for ready, announce START, send only the planned actions, announce END,
   ask).

## Build and test

```bash
tools/test-all.sh                         # every test
sh runtime/appliance/build-bundle.sh REV OUT   # ARM64 tablet bundle + gateway files, SHA256SUMS (old name build-bedroom-bundle.sh still works)
```

Bundles land in `outputs/` (ignored). Each stage directory carries `SHA256SUMS`; every installer
refuses files that do not match.

## The Pi (gateways)

Access: `ssh "$RUPERT_PI"` (key-only; `sudo -n` works for deploys). `RUPERT_PI` is `USER@HOST`; the tools
that send something to the Pi read it, or the first line of `artifacts/private/the-pi.txt`, and stop without
either (`tools/ops/the-pi.sh`).

| Change | Command (on the Pi, from a staged directory) | Undo |
|---|---|---|
| New gateway code for all instances | `sh refresh_gateway.sh STAGE LABEL` | 300 s rollback armed first; backup in `/opt/rupert-gateway/before-refresh-LABEL`; says KEPT or NOT KEPT  A change to one `capabilities/` module stages the whole package (every `capabilities/*.py`): with only one, Python takes the package from the installed copy and the refresh refuses, changing nothing (2026-12-12). Only files whose bytes differ are replaced. |
| A new room instance | `sudo sh install_room_instance.sh ROOM PORT STAGE` | refuses if anything conflicts; `--remove ROOM` (run only after the replacement is proven) |
| Change one instance's config | `install_room_instance.sh --update` | backup + automatic rollback |
| Switch an instance's Home Assistant token | `tools/deploy/switch_ha_token.py ROOM` with tokens on stdin | reads every entity first; backup in `/var/backups/rupert-ha-token-switch-*`; rolls back on 401/403 or a failed read |
| Pi firewall | `sudo sh pi/firewall/install.sh` (3-minute undo), then `--keep` | `--remove` |
| Home Assistant | installers in `gateway/home-assistant/` (`install_trial.sh`, `install_boot_start.sh`, `open_home_assistant_lan.sh`, Cync repairs) | each keeps a backup; a recreated container must carry the Cync repair |

After a gateway change: each affected `rupert-gateway*` unit active, no 401/403 in its journal, a
fresh `ha_state_read` with `available: true` (kitchen: doorbell `"stage":"available"`), and its
tablet reconnected.

## The tablets

Access: `tools/ops/tablet-ssh <unit>` runs a script on the tablet as root. Deploys are self-contained stdin installers made by
`tools/ops/make-stdin-installer.py`: the bundle is base64-embedded, so nothing is copied first.

| Change | Installer on the tablet | Undo |
|---|---|---|
| One tablet's own times on battery (dark, sleep); updates leave them | `{ echo "OFF=1800 SLEEP=2100"; cat tools/ops/set-idle-times.sh; } \| tools/ops/tablet-ssh UNIT` | the same with `UNDO=1`; the old times come back by themselves if the power service does not run with the new ones |
| New runtime build (also installs the stage's `session.sh` and `unit.py`, and since 2026-12-12 the power service `power.py`; its settings `power.json` stay) | `upgrade-runtime.sh STAGE LABEL` (`make-stdin-installer.py --upgrader runtime`; named `upgrade-bedroom-runtime.sh` until 2026-12-10, which still works; its rollback units keep the `rupert-bedroom-runtime-LABEL` names) | 180 s rollback that survives a reboot; kept with `systemctl disable --now NAME.timer` (`stop` alone no longer keeps it) |
| Unit settings (room, features, gateway) | `set-unit.sh STAGE LABEL` via `make-stdin-installer.py --upgrader unit` | same; `/var/lib/rupert-surface-unit-backup-LABEL/restore.sh` after keeping |
| Session and manifest helper only (`session.sh`, `unit.py`; e.g. the screen-orientation hold) | `set-unit.sh STAGE LABEL` from a stage of `set-unit.sh surface-lib.sh session.sh unit.py` (`--stage orient --upgrader unit`) | same |
| New pack (screens) | `upgrade-bedroom-pack.sh` | same |
| Move to a room-lights room | `switch-room-lights.sh ROOM LABEL` | same |
| Fresh unit | `install-unit.sh STAGE`, then `accept-unit.sh` | persistent rescue restores the login unless accepted |
| New SM-T380, flash to surface | `tools/ops/provision-t380/provision-t380 UNIT` (runs the two lines above in its phase 7; [ops/provision-t380.md](ops/provision-t380.md)) | per phase, in that page |
| Room switch | `set-unit.sh STAGE LABEL --switch ROOM` (`--upgrader unit --switch ROOM`); built and tested offline, not yet run live | old room kept as the rollback on tablet and gateway |

Acceptance on a tablet: model and installed hashes match the bundle, the heartbeat advances, the
session is connected to its room's gateway port, and nothing restarted in a loop. Anything you
can only see or hear (a lamp, the TV, the chime) is for a person in the room to observe.

## Recording

After a deploy: record what changed, how it was validated and its undo, run `git diff --check`,
and commit by explicit path.
