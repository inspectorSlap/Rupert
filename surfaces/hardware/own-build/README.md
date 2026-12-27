# Your own tablet image

The images this project's tablets run can't be given out (they hold package files and firmware that
aren't ours to share), and they can't be repeated from the repository either: the charging guard was
compiled by hand for one kernel and the panel's packages were added from saved files. This folder
builds an image from nothing. The steps, with what to expect, are in `docs/build/3-tablet.md`.

| | |
|---|---|
| `build.sh MODEL TIMEZONE OUTDIR` | the base image: Linux, the kernel with the model's charging guard compiled in, the panel's packages. Needs Docker on 64-bit ARM. The packages are Nura v26.12 on Alpine 3.25 |
| `build.sh … --saved FOLDER` | the same from a folder of saved packages, in a container with no network ([below](#saved-packages)) |
| `saved_packages.py`, `saved-2026-12-04.tsv` | checks the saved folder against the list and hands its files to the build |
| `make-panel-image.sh …` | one tablet's image from that base: its login, your SSH key, the panel's files |
| `prepare.py MODEL TIMEZONE DEST` | writes the recipe `build.sh` uses; says exactly how it differs from `../sm-t385/build` |
| `in-container.sh`, `Dockerfile`, `startup.json` | used by the two scripts |

What was checked, on 2026-12-24, without a tablet:

- The recipe's kernel steps ran on the pinned kernel source with the project's own compiler. The
  charging guard compiled for both models, and its source fingerprint (`srcversion`) is the one the
  running tablets report: `6B59155AA98848556D9C8A4` (SM-T380), `4B3CDEED5B43325A7FEDA2A` (SM-T385).
- The SM-T380 device tree it makes is the tested one byte for byte
  (`beeea12f036f00b61a24b0d7686fc99aad2552e7e7eb641839f81c0a904a3cf5`). The SM-T385 tree has the same
  content as the original with the guard's overlay applied.
- `make-panel-image.sh` made both models' images from a stand-in base (this project's image with the
  guard and packages added), and both file systems checked clean.
- `build.sh sm-t380 … --saved` ran from beginning to end with no network, in about 37 minutes: 29 for the kernel,
  with four processor cores. Its first try stopped at the device package, because the checksum of one sound file was
  out of date; that's corrected. Compared with the first image: the same 1,215 packages in the same versions, the device
  package one revision newer (0.1-r35, not r34), and the panel's 15 packages added. The kernel's settings are identical, and
  the guard's fingerprint is the running tablets'. Only the app store's icon catalogue is missing, which needs the internet.
- `build.sh sm-t380` without `--saved` made an image of Nura v26.12 with Alpine 3.25.1 the same day. It downloaded about 1.9 GB of
  packages and 0.3 GB of sources, and took about as long. It stopped twice on the way, and both causes are corrected:
  pmbootstrap 3.13.0 couldn't read Alpine 3.25's list, and the camera library's server had changed its archive's compression.
  The kernel was kept from the attempt before, so the final recipe hasn't run in one go on an empty volume. Compared with the
  first image: the same kernel settings but for the compiler's version (Clang 23.1.6, not 23.1.7), the same guard, and
  161 packages in another version, systemd 262.2 instead of 263_rc1 among them.
- `runtime/appliance/build-bundle.sh` built the panel's program at `5a9323a` on Alpine 3.25 (Qt 6.12.1), all tests passed.
  `tools/ops/qt-cross-check.sh` ran its tests again on the saved Qt 6.12.0: 7 of 7.
- `make-panel-image.sh` made an SM-T380's image from each result with that program, with no library missing.

**On a tablet, 26 December 2026:** `build.sh sm-t380` ran from an empty volume to the end in 38 minutes without a repair, with the same package list as the image of 24 December. One
SM-T380 runs an image made by `make-panel-image.sh` from the image of 24 December: its first start needed one restart (`docs/qualification/start-screen-race.md`), and all checks, the
charging guard's among them, passed then. No SM-T385 has been started from an image made this way.

## Saved packages

The project's tablets run Alpine's and Nura's rolling packages as they were on 4 December 2026. Both have moved
on, and old versions aren't kept online. The files survived in that build's cache, so the project can still build the same
system. `saved-2026-12-04.tsv` names each one with its version and SHA-256. The files stay out of Git and aren't published.

- The build container has **no network**. A small mirror inside it hands out only listed files, and hashes each one as it
  does. A missing or changed file stops the build before it starts, with the package's name. So does anything
  the build asks for that isn't on the list.
- The folder also holds the signed package indexes, the kernel's and the camera library's source, Nura's
  recipes at `d333f0a2`, and the container the first image was built in.
- 23 of the 1,216 packages in [the first image](../../hardware/sm-t385/build/first-image/rootfs-packages.txt) have no
  saved file, and none is missing. They have no contents (installed size 0 in the signed index, no files in the
  image's own database): they only pull in other packages, and apk never downloads such a package.
- It doesn't hold what the panel's own program is built with (`runtime/appliance/build-bundle.sh`).

To make a list for another folder: `python3 hardware/own-build/saved_packages.py list FOLDER`.
