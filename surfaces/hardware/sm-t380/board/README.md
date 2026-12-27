# SM-T380 (gta2swifi) board sources

The SM-T380 device trees, the lk2nd board file and the boot-image packer, from the build
workspace `work/t380/src/`, where they were run; the files are byte-identical to the ones that
built the units' boot artifacts. The unit image script is not repeated here: it is
`hardware/sm-t380/image/make_unit_image.sh`. The `make_unit_image.before-*.sh` backups in the
workspace are not committed; Git history replaces them.

| File | What it is |
|---|---|
| `build.sh` | Builds the boot-artifact candidates: the lk2nd image (SM-T385 lk code plus the gta2swifi tree) and the Linux device tree, with an SM-T385 control that must compile byte-identical to the installed tree. |
| `build_linux_dtb.sh` | Step 7 of `build.sh` alone: regenerate and compile the Linux device tree. |
| `make_linux_dts.py` | Derives `msm8917-samsung-gta2swifi.dts` and `gta2swifi_wcnss_pronto.dtsi` from the SM-T385 sources (`hardware/sm-t385/build/overlay/kernel/`), one checked edit at a time. Includes the charge-guard lines. |
| `msm8917-samsung-gta2swifi.dts`, `gta2swifi_wcnss_pronto.dtsi` | Its output before the charge guard was added: the tree without the guard, which unit A first ran (GPL-2.0-only, BSD-3-Clause). The generator now appends its `GUARD` block to this; `test_make_linux_dts.py` checks that the output is exactly this file plus that block. |
| `linux-dts-gta2slte-to-gta2swifi.diff` | The source difference from the SM-T385 tree, for review. |
| `lk2nd-samsung-gta2swifi.dts`, `0002-add-gta2swifi-dtb.patch` | lk2nd's description of the board (GPL-2.0-only) and the patch adding it to an lk2nd checkout. |
| `make_boot_image.py` | The tested boot image from two files a person fetches: the earlier project's `lk2nd-gta2slte.img` and the `boot.img` of their own tablet's stock firmware. Refuses anything that doesn't come out as the tested file, `196cbe9f…`. |
| `pack_image.py`, `inspect_image.py` | Deterministic lk2nd boot-image packer with a self-test, and a read-only inspector. |

Inputs that are not in Git and must be fetched by revision and checked by hash (the scripts do
the checking): the upstream SM-T385 port checkout with its prebuilt lk2nd (`work/upstream-t385`,
licence of the binary unresolved), the lk2nd reference checkout at `09fb57ef…`, and the kernel
archive (SHA-512 in `build.sh`). The comments in these files cite `work/t380/NOTES.md`, the
workspace notes, which are not committed.

## Run

The scripts expect the workspace layout (`/work/t380/src` for these files, `/work/t380/out`
for results). Mount this directory over `src`:

```sh
docker run --rm \
  -v "$PWD/work/t380:/work/t380" -v "$PWD/hardware/sm-t380/board:/work/t380/src" \
  -v "$PWD/work/lk2nd-reference:/src/lk2nd-reference:ro" \
  -v "$PWD/work/upstream-t385:/src/upstream-t385:ro" \
  -v "$PWD/hardware/sm-t385/build/overlay/kernel:/src/kernel-overlay:ro" \
  -v "$PWD/work/distfiles:/src/distfiles:ro" \
  alpine:3.23 sh -c 'apk add -q gcc-arm-none-eabi binutils-arm-none-eabi dtc make python3 git patch gcc musl-dev tar gzip coreutils diffutils findutils bash && sh /work/t380/src/build.sh'
```

`build_linux_dtb.sh` writes the regenerated tree back into `src`, so with this mount any
difference appears in `git diff`; today that difference is the guard block. Because of it,
step 7 of `build.sh` (which compares the regenerated tree with the one here) stops until the
guard tree is committed in its place; that is a decision for the next T380 boot-artifact build,
not made here. Nothing here talks to a tablet; writing a boot image to one is
a separate step with its own reviewed proposal and the owner's approval for that unit.
