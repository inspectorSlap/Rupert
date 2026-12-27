# SM-T380 fleet fixes

Every change first made live on a running SM-T380 unit, kept here so the next unit's image has
it too. `fixes.json` lists them; `hardware/sm-t380/image/make_unit_image.sh` installs each
one from this directory, pinned by hash; `test_fixes_in_image.py` fails if a listed fix is
missing from the image script, installs other bytes, or a live script writes something else.

```sh
python3 -m unittest discover -s hardware/sm-t380/fixes -p 'test_*.py'
```

| Fix | File | Installed at | Live script |
|---|---|---|---|
| Wi-Fi power save off (wcn36xx BMPS) | `60-rupert-wifi-powersave.conf` | `/etc/NetworkManager/conf.d/` | `wifi-powersave-off.sh` (`--undo` removes it) |
| The screen is free when greetd starts | `10-rupert-release-screen.conf` | `/etc/systemd/system/greetd.service.d/` | none yet |

With the Wi-Fi drop-in on two units, beacons heard rose from about 1.5 to about 9 per second and
a two-hour reachability check passed on both. Units made by the image script from 2026-12-10
carry it from their first start. For a unit with an older image: rebuild it, or run the live
script after its first start.

Adding a fix: put its file here, add it to `fixes.json`, install it in `make_unit_image.sh`
with a hash check, and give it a live script with an undo if it is applied to running units.
