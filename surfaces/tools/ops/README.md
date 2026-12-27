# Operations tools

How code reaches a tablet, and the test runner. Every tool has tests:

```sh
python3 -m unittest discover -s tools/ops -p 'test_*.py'
```

## the-pi.sh

Which Pi the `refresh-pi-*.sh` scripts and `update-all.py` send to: `RUPERT_PI` (`USER@HOST`), or the first line of
`artifacts/private/the-pi.txt`. Without either they stop before anything is sent.

## tablet-ssh

`tools/ops/tablet-ssh UNIT < script.sh` runs the script as root (`sudo -n sh -s`) on one
tablet, with strict host-key checking against the key recorded at that unit's first start.
`--as-user` runs it as the login user, `--dry-run` prints the plan without contacting anything
(and without any address), `--list` lists the units. Output has IPv4 and MAC addresses masked;
`--no-redact` turns that off. The exit status is the remote script's.

Units come from the private fleet file `artifacts/private/fleet.json` (git-ignored; format in
`fleet.example.json`, placeholders only), or `--fleet PATH` / `$RUPERT_FLEET`. From a worktree
the main checkout's file is used. Per unit: how its address is found (`file`, `fixed`, or
`gateway-peer`: ask the gateway which peers hold its ports, then fallbacks, first candidate
that passes a host-key-checked probe), its known_hosts file, the host-key alias, the user and
an optional identity file. It never reads session transcripts; it refuses any path into them.

## make-stdin-installer.py

`make-stdin-installer.py BUNDLE --upgrader runtime --label REV | tools/ops/tablet-ssh UNIT`
turns a built bundle's `tablet/` stage into one script that carries every file as base64,
stages and checks them on the tablet, and runs `upgrade-runtime.sh` (or `room`/`tv`
with `--mode enabled|dormant`) with sleep inhibited. Each upgrader arms its own 180-second
rollback; the script disarms it only when the new binary is in place, the runtime's heartbeat
moves and no QML warning was logged, and otherwise leaves it to restore the previous files.
`--stage-only` stages and checks without running anything.

## provision-t380/

`provision-t380/provision-t380 UNIT` takes one SM-T380 from Android on the USB cable to its
room's surface in nine resumable phases (preflight, BOOT, lk2nd, USERDATA, first start, Wi-Fi,
a five-minute physical check by a person, credential/enrolment/surface, fleet file), stopping
only where a person's hands, word or approval are needed. Writes only with `--approve-write` and
the expected SHA-256; its command policy allows nothing but BOOT and USERDATA. `--dry-run`
walks every phase against fakes. The run, times, stop conditions and undo:
`docs/ops/provision-t380.md`. Its own tests (not found by the discovery command above, the
directory name has a dash):

```sh
python3 -m unittest discover -s tools/ops/provision-t380 -p 'test_*.py'
```

## tv-grid-key and tv-grid-session

For mapping an app's on-screen letter grid with a person at the TV
(`docs/tv-grid-mapping.md`). Both are **dry runs unless `--send`**.

`tools/ops/tv-grid-key ROOM KEY` sends one of `up down left right ok back` to a room's TV, once,
through the gateway's own key path: on the gateway host a fixed program imports the installed
gateway's `tv.py`, reads the room's `tv.json`, checks the key against that module's allowlist
and the room's configured keys, makes one Home Assistant state read (the TV must report on) and
one request. Never resent; never two keys within half a second; no token, entity or address
printed. This is the exception to "sending TV keys belongs in the gateway's allowlist, not a
script" below: it sends nothing the allowlist does not hold, one announced key at a time.

`tools/ops/tv-grid-session plan DRAFT.json` prints the checklist that checks a draft map (rows,
edges, wide keys, stated moves, Select and the special keys, the home keys);
`tools/ops/tv-grid-session run ROOM DRAFT.json [--send]` walks it: each step announced, begun on
Enter, its keys sent through `tv-grid-key`, the person's word recorded. It stops at the first surprise
or unconfirmed key and sends nothing more.

## run-shell-tests.sh

`tools/ops/run-shell-tests.sh [--dry-run] [SRC_ROOT] [OUT_FILE]` runs each gateway shell test
in its own container with no network and the source mounted read-only, then the Home Assistant
side's Python tests. The image is built from `tools/docker/test.Dockerfile` (Home Assistant
2026.12.0, pinned by digest).

## Elsewhere

- Renders: `runtime/simulator/render.sh ROOM SIMULATOR OUTDIR [scale]` for every room
  (`render-ROOM.sh` are wrappers of it).
- The SM-T380 Wi-Fi power-save fix is in `hardware/sm-t380/fixes/` and installed by the unit image script.

Moved since: `ha-read` (from `tv-read.sh`), `qt-cross-check.sh`, and the read-only probes in
`probes/` (including the fix-presence probe). Deliberately not moved: the TV key and app senders
(`br-key.sh`, `br-app.sh`; sending TV keys belongs in the gateway's allowlist, not a script), the
screenshot helper (`shot.sh` installs a package; on a tablet that already has `grim`, use
`grim -` to stdout), and the old Pi sudo grant (`remote-grant.sh`, superseded by the host lockdown).

- `qt-cross-check.sh REVISION BUNDLE`: runs the bundle's tablet binary through the runtime tests on the exact Qt 6.12.0 packages the tablets carry; required before a new tablet binary goes to any unit.
