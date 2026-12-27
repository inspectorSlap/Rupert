# Pi bootstrap

Builds the Pi of a new house from this repository: [docs/build/4-pi.md](../../docs/build/4-pi.md). With a backup it also rebuilds an older Pi.

| File | What |
|---|---|
| `bootstrap.py` | the phases, each skipped when already done; `--dry-run`, `--phase`, `--through`, `--list` |
| `backup.py` | read-only on the Pi: writes the private rebuild directory as a tar on standard output |
| `pi.example.json` | the format of the private `pi.json` (placeholders) |
| `pi.new-house.example.json` | the same for a house of your own, `"house": "new"` ([docs/build/4-pi.md](../../docs/build/4-pi.md)) |
| `files/` | the OS settings the phases install: key-only SSH, automatic security updates |
| `test_bootstrap.py` | offline tests against a pretend Pi: `python3 -m unittest discover -s pi/bootstrap -p 'test_*.py'` |

Private files are never in this folder: they live in `artifacts/private/pi-rebuild/` on the Mac
and in a root-only directory on the Pi during a rebuild.

`open-for-an-hour.sh` lets the Pi's own account use sudo without a password for one hour, for the
scripts on a computer that finish a tablet or an update (Raspberry Pi OS asks for one since April
2026). The end is in the sudo rule itself. Its rule was read by `visudo`; it has not run on a Pi.
