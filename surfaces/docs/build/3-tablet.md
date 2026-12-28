# 3. The tablet

You start with a tablet running Samsung's Android and end with a tablet that runs Linux and shows a working panel with an
invented kitchen. **You don't need a Raspberry Pi for this part.** Your own lights come in [part 4](4-pi.md).

> **Read [Safety](safety.md) now if you haven't.** Step 7 changes the bootloader. It can leave the tablet dead,
> and it marks the warranty for good. Step 8 erases Android. The way back has never been tried on an SM-T380.
> Never use a tablet with a swollen battery.

**On 26 December 2026 this was done from zero for the first time:** an AI agent that had only this folder, with a person at the tablet,
took one new SM-T380 from its box to the end of step 9. It needed help from the project three times, and this page was corrected
afterwards. Nobody has followed the corrected page yet.

| Step | Label |
|---|---|
| 1 and 2. Prepare, check | **Tried from zero,** 26 December 2026 |
| 3. Save what can be saved | The downloads: **untested** as written here. The project fetched its files earlier, with an older version of the tool |
| 4. The bootloader file | **Tried from zero,** with files that were already downloaded. Downloading lk2nd as written here: only the address and the checksum were checked |
| 5. Build the system | **Tried from zero:** 38 minutes on one Mac, starting with empty Docker storage |
| 6. Make this tablet's image | **Tried from zero** |
| 7. Write the bootloader | **Tried from zero,** after the project repaired the script's check |
| 8. Write the system | **Tried from zero.** The first start needed one restart. The repair for that is in the image now. It has been through five restarts on a tablet, but not yet through a first start |
| 9. Wi-Fi and a check with your hands | **Tried from zero.** Typing the Wi-Fi password into its file: **untested**, the file was there already |
| 10. The sample panel | Tried by the project on that same tablet, 26 December 2026, the return after a restart included |
| 11. Charging | The check on the charger: **tried from zero**. The whole day from this guide: **not finished yet** |
| 12. On the wall | Not recorded |
| 13. Back to Android | **Untested.** Nobody has ever done it on an SM-T380 |
| 14. An SM-T385, by hand | Its first writes were done by hand on the project's own. The list as a whole: **untested** |

Work with **one tablet on USB at a time**, and no phone.

**Tools on your computer:** `adb` and `fastboot` from Android's
[platform tools](https://developer.android.com/tools/releases/platform-tools) (31 or newer), `lz4`, Docker, Python 3.11 or newer, and Rust, which builds
samloader in step 3. On a Mac with Homebrew: `brew install android-platform-tools lz4 rust`. Where this page says
`shasum -a 256`, Linux has `sha256sum`.

**Two different firmwares** appear on this page. Keep them apart:

| | What it is | Where it matters |
|---|---|---|
| **The tablet's** | What your tablet runs today. It should be `T380DXU2BRK2` | Steps 2 and 7 |
| **The downloaded** | The newest from Samsung's servers, `T380DXS4CUD3`. It gives one piece of the bootloader file, and it's your way back to Android | Steps 3, 4 and 13. **It isn't put on the tablet** |

## Step 1. Prepare Android

1. Look at the battery, as in [Safety](safety.md#the-battery-can-catch-fire).
2. Start the tablet. In its setup screens skip the Wi-Fi and skip every account. This keeps it from updating itself.
3. Settings → About tablet → Software information. Tap **Build number** seven times.
4. Settings → Developer options. Turn on **OEM unlocking** and **USB debugging**.
5. Charge it to at least 25 %.
6. Connect it to your computer with a data cable. The tablet asks whether to allow this computer: allow it.

**If OEM unlocking isn't in the list,** stop. Without it the tablet refuses step 7. Some Samsung devices hide it
until they've been online for some days; we haven't seen that on these tablets.

```sh
computer$ adb devices
```

**You should see** one line ending in `device`. A line starting with `emulator-` is a program on your computer, not a tablet: ignore it.
`unauthorized` means the tablet is waiting for you to allow the computer; if it doesn't ask, unplug the cable and plug it in again. Nothing at all is
usually the cable.

## Step 2. Is it the right tablet?

```sh
computer$ for p in ro.product.model ro.product.device ro.bootloader ro.revision; do adb -d shell getprop $p; done
computer$ adb -d shell cat /sys/devices/soc0/soc_id
```

| | SM-T380 | SM-T385 |
|---|---|---|
| Model | `SM-T380` | `SM-T385` |
| Device | `gta2swifi` | `gta2slte` |
| The tablet's firmware | `T380DXU2BRK2` | `T385DXU2BRI8` |
| Board revision | `5` | `5` |
| Chip | `307` | `303` |

- **Another model or chip:** stop. Nothing here is for it.
- **Another board revision:** stop. The charging guard won't start on it, so it must not become a panel.
- **Another firmware on the tablet:** nobody has tried it. The fifth character from the end (`2` in both) is the bootloader's
  version, and Samsung's bootloader refuses files made for a lower one. You may go on at your own risk; step 7
  shows where to say so.

## Step 3. Save what can be saved

- **Your own files:** copy photos and documents off the tablet. Step 8 erases them.
- **Samsung's firmware,** your only way back to Android, and for an SM-T380 also needed in step 4. You download it yourself, from
  Samsung's own servers, about 3 GB. We don't host it or link to copies.

  First the tool, samloader, in the exact version that wrote the project's own tablets. It also writes the bootloader in step 7, so don't take
  another: 2.2.0 crashed here, and the published 3.0.0 is different code that we haven't tried.
  ```sh
  computer$ cargo install --locked --git https://github.com/topjohnwu/samloader-rs --rev 9d6cfeb5667c3c87cedf75a800675b7b258bf925 samloader
  computer$ export PATH="$HOME/.cargo/bin:$PATH"      # in every new window, or add it to your shell's settings
  computer$ cargo install --list | grep samloader
  ```
  **You should see** `9d6cfeb5` in that last line. `samloader --version` can't tell you: both say 3.0.0. On Linux, run `samloader fix-usb`
  once, so that it may use the USB port.

  Then the firmware. The region is the three letters your tablet was sold for (`XAR` is the US). The tablet knows them:
  ```sh
  computer$ adb -d shell getprop ro.csc.sales_code
  computer$ mkdir -p work/stock
  computer$ samloader download --model SM-T380 --region XAR --out-dir work/stock
  ```
  **You should see** four files in `work/stock`, whose names start with `AP_`, `BL_`, `CSC_` and `HOME_CSC_`.
- **This tablet's identity and calibration.** Android won't let you read them. Step 8 does it, as soon as Linux
  runs. The scripts never write to them.

## Step 4. The bootloader file

Samsung's own first loader stays. What you replace is the part it starts next, with
[lk2nd](https://github.com/msm8916-mainline/lk2nd), which can start Linux. It comes ready-made from
[akprof2000/samsung-t385-postmarketos](https://github.com/akprof2000/samsung-t385-postmarketos), at one fixed version:

```sh
computer$ curl -L -o work/lk2nd-gta2slte.img https://raw.githubusercontent.com/akprof2000/samsung-t385-postmarketos/e6bca89d3f8fc306895c60b213bae740df2a4bb4/lk2nd/lk2nd-gta2slte.img
computer$ shasum -a 256 work/lk2nd-gta2slte.img
172a4d9deeadb7b0679fe00c06ac6101065477b9d72ef210ec0386af6b7be709
```

If it's different, don't use it. We link to it and don't copy it here, because the terms of that prebuilt
file aren't settled. Its author says a rebuild from source doesn't start.

**SM-T385:** that is your file. Go to step 5.

**SM-T380:** the loader needs Samsung's description of *this* board, which is in the firmware you downloaded. Take
`boot.img` out of the file whose name starts with `AP_`:

```sh
computer$ cd work/stock && tar -xf AP_*.tar.md5 boot.img.lz4 && lz4 -d boot.img.lz4 boot.img && cd ../..
computer$ python3 hardware/sm-t380/board/make_boot_image.py --lk2nd work/lk2nd-gta2slte.img \
            --stock-boot work/stock/boot.img --out work/lk2nd-gta2swifi-stock-trees.img
```

**You should see** that it's the file the project's tablets run, `196cbe9f18ce…`. The downloaded firmware `T380DXS4CUD3` gives exactly that, also
for a tablet that itself runs `T380DXU2BRK2`.

If Samsung has a newer firmware by now, the script may say **untested** and stop. The script in step 7 writes only the tested file and refuses any other,
so then this guide ends here for you, before anything was written. Please [tell us](first-run.md#tell-us).

## Step 5. Build the system

This makes Linux for your model from its sources, with the charging guard in the kernel. One command does all of it. It took
**38 minutes** on one Mac with four processor cores, and downloads about 2 GB. Leave the computer plugged in and awake.

```sh
computer$ sh hardware/own-build/build.sh sm-t380 Europe/London work/panels
```

(`sm-t385` for the other model, and your own time zone.)

**One file comes from somewhere else.** The settings for the cameras' small picture aren't ours to pass on, so the command downloads them from
[akprof2000's project](https://github.com/akprof2000/samsung-t385-postmarketos), and checks that it's the exact file we tested. [What it is, and how to
get it by hand](../../hardware/sm-t385/build/README.md#the-camera-file).

**You should see** at the end `Done:` and three files: `own-base-sm-t380.img` (about 3 GB), `own-base-sm-t380.txt`, and
`own-base-sm-t380-packages.txt`, the list of what's in it. On the way it's quiet for many minutes while it compiles, and it warns once that a newer
ready-made `libcamera` exists. Both are normal: it uses the one it built.

Two builds never give the same checksums, even from the same packages. What must be the same is the charging guard, and step 7 checks that before anything is written.

**What you get** is a fixed release: Nura v26.12 on Alpine 3.25. It still receives fixes, but it doesn't change
under you from day to day. One tablet runs it since 26 December 2026. The project's other tablets have an earlier mix of
packages that can't be downloaded any more, with the same kernel version and the same camera library.

| It stops with | Do |
|---|---|
| `Could not download` … `0015-s5k4h5-preview-mode.patch` | The camera file. [Get it by hand](../../hardware/sm-t385/build/README.md#the-camera-file), then run the same command again |
| No space, or killed | Docker needs 6 GB of memory and 20 GB of disk. Run the same command again; it goes on where it was |
| A package that can't be found, or a checksum that differs | Something moved. Please [report it](first-run.md#tell-us), with the last fifty lines |
| `Docker here is not 64-bit ARM` | This computer can't do it |

Then build the panel's program with the same version of Qt, **on the same day** if you can:

```sh
computer$ grep qt_version work/panels/own-base-sm-t380.txt
qt_version=6.12.1
computer$ RUPERT_BUILD_IMAGE=alpine:3.25 RUPERT_QT_VERSION=6.12.1 sh runtime/appliance/build-bundle.sh HEAD work/bundle
```

It runs all the tests first, about 26 minutes here, **and shows nothing for the first 15 to 20 of them.** It isn't stuck. **You should see** `tablet/`,
`unit/` and `gateway/` in `work/bundle`. If it says Alpine has another Qt than you asked for, a fix came out in between: remove
`own-base-sm-t380.img` and build the system again.

## Step 6. This tablet's image

Give the tablet a short name. The example is `kitchen`, on a tablet called `panel-kitchen` on your network.

```sh
computer$ ls ~/.ssh/id_ed25519.pub || ssh-keygen -t ed25519       # your key, if you have none
computer$ sh hardware/own-build/make-panel-image.sh sm-t380 work/panels work/bundle - \
            ~/.ssh/id_ed25519.pub kitchen panel-kitchen
```

The lone `-` says that there's no Raspberry Pi yet. The tablet gets the Pi's certificate later, in part 4.

**You should see** `Done:` and a folder `work/panels/panel-kitchen` with the image, its manifest (`…manifest.txt`)
and `private/`, which holds the password made for this tablet. Everything
else goes in with your SSH key.

**When the tablet's own screen asks for a password,** this shows it. The user is `user`:

```sh
computer$ cat work/panels/panel-kitchen/private/t380-kitchen-login.txt
```

You don't have to sign in for anything in this guide: the checks in step 9 run at the login screen, and later the panel starts in its place.

For an SM-T385, go to [step 14](#step-14-an-sm-t385-by-hand-advanced).

## Step 7. SM-T380: get the script ready, then write the bootloader

One script does the rest. It checks before each write, writes only when you say so, and stops
when something isn't as expected.

**The settings.** These files are ignored by Git, and hold private things:

```sh
computer$ mkdir -p -m 700 artifacts/private
computer$ cp tools/ops/provision-t380/provision-t380.first-tablet.example.json artifacts/private/provision-t380.json
computer$ cp tools/ops/provision-t380/home-wifi.example.nmconnection artifacts/private/home-wifi.nmconnection
computer$ chmod 600 artifacts/private/*
computer$ cp work/lk2nd-gta2swifi-stock-trees.img work/panels/panel-kitchen/
```

- In `home-wifi.nmconnection`, your network's name and password (2.4 GHz is the safe choice in a far room).
- In `provision-t380.json`, the path of `samloader` if it isn't `~/.cargo/bin/samloader`. Leave the `rooms` part as it is; it's for part 4.
  Only if the **tablet's** firmware isn't `T380DXU2BRK2`: `"untested_firmware": "YOUR-FIRMWARE"`.

**A rehearsal** that touches nothing. It shows what every phase will say, with stand-in values, so it can't find a mistake in your own settings:

```sh
computer$ P=tools/ops/provision-t380/provision-t380
computer$ $P kitchen --dry-run
```

**Then the real check,** which only reads:

```sh
computer$ SUM=$(shasum -a 256 work/panels/panel-kitchen/samsung-gta2swifi-kitchen.img | cut -c1-64)
computer$ $P kitchen --through 0 --image-sha256 $SUM
```

**You should see** the charging guard, the model, firmware, chip and board revision, then `phase 0: done`. If it stops, read why. Nothing has been
written. To do the check again later: `--phase 0` in place of `--through 0`.

**Now the write.** Once this has run, the warranty mark is set for good.

```sh
computer$ $P kitchen --through 2 --approve-write boot --boot-sha256 196cbe9f18ce7b9828313d699356a8ef79d1d1bb6fcc83f30f2d577f9eb9a5b8
```

The tablet goes to a blue-green "Downloading" screen and the file is written in a few seconds. **If the tablet refuses the
file,** nothing has changed: hold Power and Volume Down until it's black, and Android comes back. The script won't
try twice.

**The tablet now stays on "Downloading… Do not turn off", every time.** It isn't stuck and nothing went wrong: the file is written, and the
tablet never restarts by itself here. Once the script has said `BOOT written` and asks for your hands, turning it off is right, whatever the screen says.

**So now your hands.** Read this before you start:

1. Hold **Power and Volume Down** until the screen goes black. This can take longer than you expect: keep holding. **Let go of both** the moment it's black.
2. When the Samsung logo appears, hold **Volume Down alone** until a small text menu shows. That takes about half a minute. Then touch no key: they choose things in that menu.
3. **Look at your computer.** To a Mac the tablet is now a new device, and it may ask "Allow accessory to connect?". Allow it. Until you do, the script sees nothing.
4. Press Return where the script waits. If it has ended meanwhile, run the same command again with `--ready lk2nd` added; the write isn't repeated.

If you hold both all the way you land in Download mode again. That's harmless; start over. The menu may say
`Unknown (FIXME!)`. That's normal.

**You should see** `lk2nd answers` and `phase 2: done`.

**If the menu is there and the script doesn't find it,** unplug the cable and plug it in again, and run the command from point 4.
**If the menu never comes,** stop. Don't write anything else. Go to [step 13](#step-13-back-to-android).

## Step 8. SM-T380: write the system

```sh
computer$ $P kitchen --through 4 --approve-write userdata --image-sha256 $SUM
```

(In a new window, set `P` and `SUM` again as in step 7. If you made the image again since, set `SUM` again too.) This **erases Android**.

The write takes about four minutes, in nine pieces. **The screen often looks scrambled while it writes:** coloured horizontal lines over the whole screen, changing every half minute or so. That's normal: leave the cable in, touch no key, and wait for the script.

<img src="pictures/scrambled-screen.jpg" alt="The tablet's screen during the write: bands of grey, green, purple and yellow lines over what looks like static" width="250">

Then the tablet starts Linux, which takes some minutes the first time. A Mac may ask once more to allow an accessory. **You should see** a login screen on
the tablet, a list of checks that each say `pass`, the charging guard among them, and `phase 4: done`.

- **It's warm.** 35 to 39 °C right after the write and a start is what we saw, and it fell within minutes. Keep it off its wall charger until it's below 35 °C.
  If it keeps rising, or smells, unplug it and hold Power until it's off.
- **It isn't charging,** on purpose: the guard doesn't charge from a computer.
- **Its log is full of Wi-Fi errors.** The Wi-Fi chip has no files yet and starts over again and again. Step 9 cures it.

**If a check fails,** keep it off the wall charger, above all if the failed line is about the guard. For the commands below, make a short one for this tablet: every tablet has the same address
on the cable, and each its own file that says it's the right one.

```sh
computer$ tablet() { ssh -o UserKnownHostsFile=artifacts/private/tablets/t380-kitchen-known_hosts user@172.16.42.1 "$@"; }
```

1. You may restart it once, `tablet 'sudo -n systemctl reboot'`, wait a minute, and run the command of this step again. It only reads now; nothing is written twice.
2. If the same check fails again, see why: `tablet 'systemctl --failed; sudo -n journalctl -b -p err --no-pager | tail -40'`.
3. Save its identity all the same, as below. That only reads.
4. Then stop, and [tell us](first-run.md#tell-us).

If the script can't reach the tablet though the login screen is there: allow the accessory on the Mac, or unplug the cable and plug it in again. Then run the same command.

**Save its identity now,** before anything else. (The first line is the same short command as above.)

```sh
computer$ tablet() { ssh -o UserKnownHostsFile=artifacts/private/tablets/t380-kitchen-known_hosts user@172.16.42.1 "$@"; }
computer$ tablet 'sudo -n sh -s' < tools/ops/provision-t380/tablet/save-identity.sh > artifacts/private/kitchen-identity.tar
```

It reads six partitions and names each with its size. All six were there on the SM-T380 we did this with, about 61 MB together. Two of them, `fsg` and `fsc`, held only zeros;
the copy matches the tablet, and we don't know more about it. Check that the file is whole:

```sh
computer$ mkdir -p -m 700 work/identity-check && tar -xf artifacts/private/kitchen-identity.tar -C work/identity-check
computer$ (cd work/identity-check && shasum -a 256 -c SHA256SUMS) && rm -r work/identity-check
```

**You should see** `OK` for each. Keep the tar somewhere safe and private. It's only for this
tablet, and putting it back has never been tried.

## Step 9. SM-T380: Wi-Fi and a check with your hands

```sh
computer$ $P kitchen --through 6
```

- **Wi-Fi.** The files its Wi-Fi chip needs come from the tablet's own Samsung partition, which is opened for reading
  only. If it can't join, check the name and password in `home-wifi.nmconnection`. If the tablet already took the
  wrong one, remove it there first: `tablet 'sudo rm /etc/NetworkManager/system-connections/home-wifi.nmconnection'`.
- **Five short checks:** touch, keys, sound, charger, cameras. Each says what to do, waits until you type `ready`, and beeps once to start and twice to end.
  For the charger you move the tablet from the computer to its wall charger: that's the test of the charging guard. For the cameras you hold the tablet up.

**If one doesn't pass,** the script says which, and the exact words to add to the same command to do only that one again: `--redo touch`. Everything
runs over Wi-Fi from here on; you don't need the cable any more.

## Step 10. SM-T380: see a panel

```sh
computer$ $P kitchen --sample
```

This turns the panel on with an **invented kitchen that runs on the tablet itself**: the real panel program and the real gateway, with a pretend house behind them.
You need no Pi, and nobody else on your network can reach it. It takes about two minutes. **You should see** a kitchen with four lights, three scenes and a TV remote. Tap a light,
then the scene Dinner. Nothing real can be switched from it.

It comes back by itself after a restart. The screen goes dark some minutes after the last touch and wakes when you touch it.

`$P kitchen --sample-off` takes it away again and leaves the login screen. You don't have to do that before part 4: the real room takes its place by itself.

## Step 11. A day on the charger

Put the tablet on its **wall charger**, wait half a minute, and ask it:

```sh
computer$ $P kitchen --guard
profile=sm-t380-rev05-v1 reason=8 enabled=1 input_ceiling_ma=1500 pack_candidate_decic=284 gauge_decic=291
battery 97 %, 410 mA
the guard is there and lets it charge; 29.1 C
```

| It says | Do |
|---|---|
| `lets it charge` | Good |
| `sees no wall charger` | Try the original charger and cable. Docks and "smart" hubs often don't count as one |
| `too warm`, `too hot` | Look again in ten minutes. If it stays above 35 °C in a normal room with nothing to do, unplug it and find out why |
| `a temperature sensor cannot be read` | Unplug it |
| `NO GUARD` | **Unplug it and stop** |

In the first line, the last two numbers are tenths of a degree. `input_ceiling_ma` may say 100 after you've replugged it; it charges normally all the same.

Leave it on the table, charging, for a **whole day** with someone home before it goes on the wall. Touch the back every few hours, and ask it again. Warm is fine; hot isn't.

## Step 12. On the wall

We have no measurements or product to recommend here: the project never wrote its mounting down. What matters:

1. **Upright,** with the Home key at the bottom.
2. **Air behind it.** A holder that grips the edges, not a closed frame or tape over the whole back.
3. **You can take it off in seconds,** without tools, if it gets hot.
4. **The holder doesn't press** on the Power or volume keys on the side.
5. The cable isn't bent hard at the plug, and has a little slack. Leave it visible, or in a surface cover.
6. Fix the holder to something solid. The tablet weighs about 350 g, more with the cable's pull.

With its sample kitchen it can hang there as it is. For your own lights go on to [part 4](4-pi.md).

## Step 13. Back to Android

**Untested. Nobody has ever done this on an SM-T380,** and we don't know that it works. The steps are worked out from the records. We'll try them later, on another, older
tablet, and change this page then. Until that day, count on no way back.

- **After only step 7** (bootloader written, Android not erased), or **after step 8:** you need the whole Samsung
  firmware from step 3.
- Get into Download mode: hold Power and Volume Down, and keep holding both until the blue-green screen. It lives in Samsung's own
  first loader, which nothing here writes to.
- Write the complete package with samloader (`samloader flash --help`): the files `BL_`, `AP_`, `CP_` if there is one, and
  `CSC_`. Only ever files for your exact model.

What it doesn't bring back: the warranty mark stays; on a tablet with old firmware the bootloader's version goes up for good, from 2 to 4
with `T380DXS4CUD3`; and your data is gone.

If the tablet doesn't even reach Download mode, we know of no way to save it.

## Step 14. An SM-T385, by hand (advanced)

**Only if you know your way around a Linux shell and can live with losing the tablet.** The commands below were put
together from the scripts and have never been run as a list. There's no guided script and no sample panel, so you do its checks yourself. **Do
[part 4](4-pi.md) up to step 9 first,** and make the image in step 6 with `work/panels/ca.pem` in place of the `-`. Read each command before you type it. The tablet's
name in your room description must be `rupert-t385-kitchen` (part 4, step 8).

**The bootloader.** This sets the warranty mark for good.

```sh
computer$ adb reboot download
computer$ samloader flash --wait --no-reboot --partition BOOT work/lk2nd-gta2slte.img
```

Then your hands, exactly as in [step 7](#step-7-sm-t380-get-the-script-ready-then-write-the-bootloader).

**The system.** This erases Android. `fastboot devices` must show one device, or you stop.

```sh
computer$ fastboot devices
computer$ fastboot getvar product            # lk2nd-msm8952
computer$ fastboot -S 256M flash userdata work/panels/panel-kitchen/samsung-gta2slte-kitchen.img
computer$ fastboot reboot
```

If the write fails, don't repeat it blindly. The menu from lk2nd still works, so nothing is lost.

**Talk to it** over the cable. This short command is used below:

```sh
computer$ mkdir -p -m 700 artifacts/private/kitchen
computer$ tablet() { ssh -o UserKnownHostsFile=artifacts/private/kitchen/known_hosts user@172.16.42.1 "$@"; }
computer$ S=tools/ops/provision-t380/tablet
computer$ tablet 'tr -d "\0" < /proc/device-tree/model; echo; cat /sys/bus/i2c/devices/7-0049/protection'
```

**You should see** the model with `SM-T385`, and a line with `profile=sm-t385-rev05-v1`. **No such line means no guard:**
don't leave the tablet on a charger.

**Save its identity, then the Wi-Fi files:**

```sh
computer$ tablet 'sudo -n sh -s' < $S/save-identity.sh > artifacts/private/kitchen/identity.tar
computer$ tablet 'sudo -n sh -s' < $S/wifi-firmware.sh
wifi_firmware=system-size-unexpected bytes=NUMBER
computer$ tablet 'sudo -n sh -s NUMBER' < $S/wifi-firmware.sh
computer$ tablet 'sudo -n reboot'
```

The script knows the SM-T380's partition size and stops at yours, because we didn't write the SM-T385's down. If the
number is between three and five billion, give it as shown. **You should see** `wifi_firmware=copied` and three files.

**Join your Wi-Fi,** with the settings file made as in step 7:

```sh
computer$ tablet 'cat > /tmp/wifi-join.sh' < $S/wifi-join.sh
computer$ tablet 'sudo -n sh /tmp/wifi-join.sh panels.local 22' < artifacts/private/home-wifi.nmconnection
```

**The panel.** The tablet makes its own key, the Pi takes it, then the panel starts:

```sh
pi$ sudo sh ~/rupert-src/pi/bootstrap/open-for-an-hour.sh
computer$ tablet 'sudo -n sh -s kitchen rupert-t385-kitchen panels.local 9444 panels.local software room-lights,tv /var/lib/rupert-surface-stage - kitchen' < $S/surface-stage.sh
computer$ tablet 'sudo -n sh -s kitchen' < $S/surface-token.sh | ssh sam@panels.local \
            'sudo -n sh /usr/local/lib/rupert/install_room_instance.sh --first-device rupert-t385-kitchen kitchen 9444 /root/rupert-private/rooms/kitchen'
computer$ tablet 'sudo -n sh -s kitchen 9444' < $S/surface-install.sh
```

**You should see** `stage=ready`, then `KEPT`, then `install=kept` and at least one gateway connection. Don't
run the second command without the part after the `|`: it would print the key on your screen.

**Put it in your list,** so that part 6 can find it. In `artifacts/private/fleet.json` (part 4, step 10, shows an empty one):

```json
"units": {
  "t385-kitchen": {"model": "SM-T385", "room": "kitchen", "user": "user",
    "known_hosts": "kitchen/known_hosts", "host_key_alias": "172.16.42.1",
    "address": {"method": "gateway-peer", "ports": [9444]}}
}
```

**The guard,** on its wall charger: `echo 'cat /sys/bus/i2c/devices/7-0049/protection' | tools/ops/tablet-ssh t385-kitchen`. It must say `profile=sm-t385-rev05-v1` and `enabled=1`;
the two temperatures are tenths of a degree. Then steps 11 and 12 as above.

Next: [4. The Pi](4-pi.md)
