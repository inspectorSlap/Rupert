# Setting up an SM-T380 with one script

`tools/ops/provision-t380/provision-t380` takes one tablet from Samsung's Android, on the USB cable, to a room's panel. It does the steps in
order, stops where someone's hands or decision are needed, and goes on from there. **To build your own panel, follow
[build/3-tablet.md](../build/3-tablet.md).** This page is the reference behind it: what each phase checks, what stops it, and how to undo it.

It isn't a hardware qualification. The model has been qualified; a run checks that one more tablet is like the others. It takes about 25 minutes,
five of them with your hands.

## Before the run

- **The image** for that tablet, with its manifest beside it (`hardware/own-build/make-panel-image.sh`, or
  `hardware/sm-t380/image/make_unit_image.sh`). Phase 0 refuses an image that lacks one of the fixes in `hardware/sm-t380/fixes/fixes.json`, or that doesn't
  match its manifest.
- **The settings,** `artifacts/private/provision-t380.json`. Two examples are in `tools/ops/provision-t380/`:
  - `provision-t380.first-tablet.example.json`, for a first tablet: `wifi.setting_file` names a private NetworkManager file on this computer.
  - `provision-t380.example.json`, for one more tablet in a house that has some: the Wi-Fi setting is copied from another tablet.

  Both hold the USB address, the key, the path of samloader, the images' directory, and for each room its gateway, features and enrolment command with its undo. A room
  may name its layout (`"surface": "kitchen"`) where the room's word isn't a layout's. `untested_firmware` lets one other SM-T380 firmware through, with a
  warning. `rooms.ROOM.ca_file` gives the tablet the Pi's certificate in phase 7, for an image made without one; that hasn't run on a real tablet.
- **The fleet file,** `artifacts/private/fleet.json`, gives the gateway's host. It may start with no tablets.
- **An enrolment command for the room.** The token arrives on its standard input; `{device_id}` and `{room}` in its arguments are filled in.
  For a room made by `install_room_instance.sh` that is `--first-device` or `--enrol-device`.
- **On the tablet:** Android's setup screens finished with no Wi-Fi and no account; USB debugging on and this computer allowed; OEM unlocking on; the battery at 25 % or
  more; no other tablet or phone on USB.

On Linux the Download-mode device is counted from `/sys/bus/usb/devices`, on a Mac with `ioreg`.

## The run

```sh
P=tools/ops/provision-t380/provision-t380
$P kitchen --dry-run                     # every phase against stand-ins; contacts nothing
$P kitchen --through 0                   # the checks only; reads, writes nothing
$P kitchen --approve-write boot --boot-sha256 196cbe9f18ce7b9828313d699356a8ef79d1d1bb6fcc83f30f2d577f9eb9a5b8 \
           --approve-write userdata --image-sha256 IMAGE-SHA256 \
           --approve-write enrol --room kitchen
```

Without `--phase` it runs every phase not yet done, and stops at the first that needs a person, an approval, or didn't pass. Run the same command again to go on, with the
`--ready` or `--result` that the stop asked for. `--phase N` runs one phase. On a terminal it waits for typed answers; with `--no-input` it stops
instead, and prints what the person must do and the words to add afterwards.

A check and its write are never one run: after phase 0 or 2 the script stops with status 4, and the same command goes on. The image's checks, the
charging guard's fingerprint among them, are repeated before phase 3. `--guard` reads the charging guard over Wi-Fi and says what it means.

Exit status: 0 done, 1 failed, 2 stopped by a check, 3 waiting for a person, 4 waiting for an approval.

| # | Phase | Minutes | Your hands | Stops on |
|---|---|---|---|---|
| 0 | Checks over ADB, reading only: one SM-T380, model `SM-T380`/`gta2swifi`, firmware T380DXU2BRK2, chip 307, board revision 5 (the only one the charging guard starts on), OEM unlock allowed, BOOT = partition 23 of 32 MiB, USERDATA = 48, 48 partitions, battery; the BOOT file's hash; image = manifest = `--image-sha256`; every fix in the manifest | 1 | | anything else on USB; an SM-T385, by name; another firmware; unlock off; battery under 25 %; a mismatch |
| 1 | BOOT: `adb reboot download`, then `samloader flash --wait --no-reboot --partition BOOT`, first thing in the session. One attempt | 2 | | no approval or a wrong hash; any earlier attempt on this tablet; a second Download-mode device; the loader refusing the file |
| 2 | lk2nd, reading only: one fastboot device with the tablet's serial (lk2nd gives only its beginning), product `lk2nd-msm8952`, USERDATA larger than the image | 1–2 | restart into the menu: Power and Volume Down until black, **let go of both**, then Volume Down at the logo until the menu, about 30 s | no lk2nd within a minute; another serial or product |
| 3 | USERDATA: `fastboot -S 256M flash userdata` to that one tablet, one attempt, then `fastboot reboot` | 4 | | no approval; image, `--image-sha256` and manifest not all equal; any earlier attempt; any error |
| 4 | First start over USB, reading only: key sign-in, with the host key recorded for this tablet; model, chip, host name, the serial the kernel was given; the charging guard and its profile; storage grew; every fix with its reviewed bytes; the speaker's start level; the panel staged and not running; display and touch; no failed services | 2–4 | | any check failing |
| 5 | Wi-Fi: three files from the tablet's own SYSTEM partition (set read-only, mounted `ro,noload`), one restart; the home Wi-Fi setting; join, router, clock, gateway name and port; key sign-in over Wi-Fi | 3 | | SYSTEM not found or not the known size; other files than a reference tablet's, where there is one; a setting that carries a hardware or fixed address; no join |
| 6 | A check with your hands, over Wi-Fi: touch, the four keys, sound, the wall charger with the guard read every second, cameras (frames arrive and aren't black) | 5 | short actions, each announced with its length, done between one beep and two, with one question after | a check the tablet didn't sense, or an answer that starts with "no"; `--redo NAME` repeats one |
| 7 | The panel: staged on the tablet, with a **new token made on the tablet** and `unit.json` for the room; the token piped into the room's enrolment on the Pi (Pi before tablet); `install-unit.sh` with its ten-minute rescue, `accept-unit.sh`, a live connection to the room's port | 3 | one look: does it show the room? | no approval; room not in the settings; stage incomplete; enrolment refused; not kept (the rescue puts the login screen back) |
| 8 | The fleet file: `t380-NAME` over Wi-Fi and `t380-NAME-usb` over the cable, with a backup first; a summary without identifiers | <1 | | the new file doesn't load (the backup is put back) |

## What the script will never do

Its command policy (`t380lib.check_command`, tested) allows exactly two writes: samloader to BOOT with the SM-T380's file, and
`fastboot -S 256M flash userdata`. Never erase, format, `oem`, `flashing`, `fastboot boot`, a partition-table read in the write session, an ADB push, or
any ADB shell command outside a short list that only reads. Radio, calibration and identity partitions are never named. Anything of an SM-T385 is refused by name.

Serials, IP addresses and hardware addresses are masked in everything it shows, and the Wi-Fi setting is never printed. What identifies the tablet stays in
`artifacts/private/`, for its owner only. The token is made on the tablet and travels only in a pipe from the tablet's ssh into the Pi's; this computer never
reads it. Every command is in a private log.

## Undo, phase by phase

| Phase | Undo |
|---|---|
| 0, 2, 4 | Nothing to undo |
| 1 | The file was refused: nothing changed, and Power and Volume Down until black brings Android back. A BOOT that doesn't start: Download mode lives in Samsung's own loader, which is never written, so it should still be reachable. Going back to Android has never been done on an SM-T380 ([build/3-tablet.md](../build/3-tablet.md#step-13-back-to-android)); it raises the bootloader's version for good. The warranty mark stays set |
| 3 | Android's data is gone. lk2nd still starts and still takes a USERDATA write; the script doesn't try twice by itself |
| 5 | On the tablet: `rm /etc/NetworkManager/system-connections/home-wifi.nmconnection; nmcli connection reload`; `rm -r /lib/firmware/wlan/prima`. SYSTEM was only read |
| 6 | Nothing to undo; recordings and pictures are deleted on the tablet as each check ends |
| 7 | On the tablet: `/opt/rupert-surface/restore-login.sh`; `rm -r /var/lib/rupert-provision`. On the Pi: the room's enrolment undo from the settings |
| 8 | Put back `artifacts/private/fleet.json.before-*` |

## Going on and repeating

Phases 1 and 3 run **once** for a tablet: once tried, the script refuses them. A second attempt is a person's decision, and means clearing that phase in the tablet's private state file
by hand. Phase 5 skips what's already there. Phase 6 keeps each result and repeats one only with `--redo NAME`. Phase 7 keeps the credential it made and enrols once. Phase 8 replaces
only its own two entries.

## Tests

```sh
python3 -m unittest discover -s tools/ops/provision-t380 -p 'test_*.py'
tools/ops/provision-t380/provision-t380 kitchen --dry-run
```

Both use `fake_world.py`: a pretend SM-T380 that moves from Android to Download mode, lk2nd and Linux, a pretend reference tablet and Pi, and fake adb, fastboot, samloader, ioreg and ssh behind the
same command policy. Nothing is contacted.
