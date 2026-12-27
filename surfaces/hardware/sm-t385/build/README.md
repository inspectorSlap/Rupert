# SM-T385 system image build

The recipe that built the Linux image every tablet starts from: the first SM-T385 directly, and
each SM-T380 unit through `hardware/sm-t380/image/make_unit_image.sh`. Committed 2026-12-10
; until then it existed only in the main checkout's working tree.

| File | What it does |
|---|---|
| `build-in-linux.sh` | Compiles kernel, libcamera and device packages with pinned pmbootstrap/pmaports in a privileged Linux container. No flashing. |
| `pmbootstrap.cfg` | Device, UI, service manager, mirrors, extra packages. |
| `assemble-image.py` | Assembles the image on a loop device inside the container. |
| `validate-rootfs.py` | Checks packages, kernel and device-tree hashes, no donor Wi-Fi calibration, and (since 2026-12-10) no unit identity. |
| `verify-image.py` | Read-only filesystem and boot-file verification of the assembled image. |
| `image_checks.py` | The identity checks and the account lock, shared by the two scripts above; tested by `test_image_checks.py`. |
| `overlay/device` | Device package for gta2slte from the pinned upstream port (licence MIT per its APKBUILD). |
| `camera-file.sh` | Fetches the one file that isn't here: [the camera file](#the-camera-file). |
| `overlay/kernel` | Kernel recipe, configuration, 13 of its 14 patches and the gta2slte device tree (GPL-2.0-only). |
| `overlay/libcamera` | Camera stack recipe and patches (LGPL-2.1-or-later AND GPL-2.0-or-later). |

Upstream revisions: the port is github.com/akprof2000/samsung-t385-postmarketos at
`e6bca89d3f8fc306895c60b213bae740df2a4bb4`; pmbootstrap `50ced16d…`, pmaports `d333f0a2…`. All
pins, file hashes and the image hash are in `hardware/sm-t385/build/first-image/manifest.json`; the
packages of the built image and its kernel configuration are beside it. The overlay holds no Wi-Fi calibration file: those are per unit,
read from each tablet's own stock partition, and never copied between units or into Git. The two
MAC-shaped values in `overlay/device/deviceinfo` are postmarketOS's fixed USB-network
placeholders, not any device's address.

## The camera file

One of the kernel's 14 patches isn't in this repository: `0015-s5k4h5-preview-mode.patch`. The build downloads it.

| | |
|---|---|
| **What it is** | Two lists of settings that make the tablet's cameras give a small picture, 816 x 460 at the back and 640 x 480 at the front, and the code that uses them |
| **Where to get it** | [akprof2000/samsung-t385-postmarketos, `kernel/0015-s5k4h5-preview-mode.patch`](https://github.com/akprof2000/samsung-t385-postmarketos/blob/e6bca89d3f8fc306895c60b213bae740df2a4bb4/kernel/0015-s5k4h5-preview-mode.patch), at revision `e6bca89d` |
| **Its SHA-256** | `3c405f100499e62fd7eb5521856b94e2b26c241e52fa8a8b8d60759478c917ad` |
| **Where it goes** | `overlay/kernel/`, under the same name. Git ignores it there |

**Why it isn't here.** Its author took the lists from the camera software on Samsung's own tablet, and nothing says that others may pass them on. The other
camera settings, for the full-size picture, come from the Linux source that Samsung published, so they are here.

**You don't have to do anything:** `hardware/own-build/build.sh` and `build-in-linux.sh` run `camera-file.sh`, which downloads the file once and
refuses any other. If the download fails, get it from the link, check its SHA-256 and put it in place yourself.

**Without it the build stops.** The recipe names the file. A tablet without these settings isn't supported: its author found that with the
full-size picture alone the back camera gave 5 pictures a second and brought the tablet down, and the front camera didn't start.

**If you share an image or a kernel you built,** these settings are in it.

## Run

Copy this directory into the build container (the recipe is rooted at `/build`), then:

```sh
sh build-in-linux.sh
python3 assemble-image.py             # fleet image: the login account is locked
python3 validate-rootfs.py
python3 verify-image.py
```

`assemble-image.py --development-login` and `validate-rootfs.py --development-login` reproduce
the first tablet's image, whose password is kept in the container's private directory.

## Differences from the files that built the first image

`provisioning/test_build_sources.py` checks every file against the hash in
`hardware/sm-t385/build/first-image/manifest.json`. These differ, on purpose:

- `build-in-linux.sh`: one line more, which fetches [the camera file](#the-camera-file).
- `pmbootstrap.cfg`: sanitized before committing. The fixed host name (`hostname =`) and the
  `ssh_keys` setting are removed; a fleet image is built with neither, and each unit gets its own
  host name later. pmbootstrap's default for `ssh_keys` is off, so no access key is copied in.
- `assemble-image.py`: the image was built with a login password read from a private file. A
  fleet image now gets a random password that is never stored and the account is locked; the old
  behaviour is `--development-login`.
- `validate-rootfs.py`: adds the checks that the root filesystem has no SSH host key, machine
  id, access key or usable password.
- `overlay/device/ucm-HiFi.conf`: the microphone capture-rate fix (`hardware/sm-t385/fixes/
  microphone-capture-rate.patch`, output `7b89ea69…`) was applied to the overlay after the image
  was built; the built image carries the original profile (`a2c840d1…`).
- `overlay/device/APKBUILD`: that file's checksum, corrected on 2026-12-24. Until then no build from
  this repository could finish: the device package stopped on it.

Not committed: the build logs and receipts that `provisioning/build-inputs.json` marks
never-tracked, the built images (`work/images`, they hold the first tablet's login), the upstream
checkout with its prebuilt bootloader (licence of the binary unresolved), and
`overlay/pipewire` (not inventoried: `preview-sensor-orientation.patch` is already tracked in
`hardware/sm-t385/fixes/` and `preview-limit.patch` is superseded by it).
