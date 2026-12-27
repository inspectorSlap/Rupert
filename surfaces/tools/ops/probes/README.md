# Read-only probes

Small scripts that only read a tablet's state, run as root through `tools/ops/tablet-ssh`:

```sh
tools/ops/tablet-ssh UNIT < tools/ops/probes/NAME.sh
```

| Probe | Reads |
|---|---|
| `t385-fixes-present.sh` | which SM-T385 fixes are present (microphone, camera, USB networking, mDNS, charge guard, sound, idle tools, runtime) |
| `charger-state.sh` | charger registers (debugfs), power-supply properties, charge guard and profile, thermal zones |
| `camera-state.sh` | libcamera / PipeWire packages, the SPA plugin's hash, WirePlumber settings |

Every probe reads files, lists devices or prints hashes, and nothing else: no package install, no
service start or stop, no write. A new probe keeps to that, or it belongs somewhere else.
`test_probes.py` beside them checks it.

Moved from the session scratchpad on 2026-12-10, with Home Assistant reads now
`tools/ops/ha-read` (see `ha_read.py`). Left in the scratchpad on purpose: `br-key.sh` and
`br-app.sh` (they send TV keys), `tv-watch.sh` (it watches a TV: never poll the TVs), `shot.sh`
(installs a package when the screenshot tool is missing and wakes the panel), and the one-off
Home Assistant history reads (`unavail.sh`, `which.sh`, `post-boot-check.sh`: they take an admin
token on standard input).
