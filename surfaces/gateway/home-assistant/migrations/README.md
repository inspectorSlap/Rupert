# Migration installers — history

These built the bedroom gateway (`rupert-gateway.service`, `/etc/rupert-gateway`) one feature at
a time, each as a systemd drop-in that replaced the whole command line, before there were room
instances. They are kept because a gateway installed before then still runs what they made and is
rebuilt with them. **Nothing new is built with them.**
Every room, the bedroom included once it is adopted, is installed and changed with
`gateway/install_room_instance.sh` (`--update`, `--enrol-device`, `--adopt-existing`).

In the order they were first installed:

| Installer | What it added to the bedroom | Drop-in |
|---|---|---|
| `../../install_home_gateway.sh` (stays in `gateway/`: `pi/bootstrap` runs it) | the gateway itself, the RupertLife display, the certificate | the unit |
| `install_lighting_gateway.sh` | the lamps (`lights.json`, `lighting.py`, `light_actions.py`, `light_trace.py`) | `lighting.conf` |
| `install_light_tracing.sh` | a refresh of the lamp diagnostics | — |
| `install_tv_gateway.sh` | the TV (`tv.json`, `tv.py`) | `zz-tv.conf` |
| `install_light_groups_gateway.sh` | room level, tone and scenes (`light_groups.py`) | `zzz-light-group.conf` |
| `install_light_pacing_gateway.sh` | the lamp-pacing trial (retired) | the last drop-in's name + `_light-pacing.conf` |
| `install_light_room_gateway.sh` | the room entity (one Cync group command) | the last drop-in's name + `_light-room.conf` |

Their tests (`test_install_*.sh` here) still run in `tools/test-all.sh shell` and
`tools/ops/run-shell-tests.sh`, against the gateway code of this revision: a host they install
on has `room.py` and `capabilities/` as `install_home_gateway.sh` and `refresh_gateway.sh` put
them there.

They retire with the bedroom's adoption: after `--adopt-existing bedroom` is accepted, none of
them is run again, and the anchor drop-in overrides whatever they left.
