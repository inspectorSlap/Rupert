# SM-T380 unit image

`make_unit_image.sh` makes one SM-T380 unit's system image from the verified SM-T385 build
output. It is local file work in a container; nothing in it talks to a tablet. This copy is the
source. Its inputs are not in Git (kernel build output, Samsung firmware-derived files, package
files, the built runtime; see `provisioning/build-inputs.json`); every input is checked against
one recorded hash before use. The board sources it builds on are in `../board/`.

Run from the repository root:

```sh
docker run --rm --privileged \
  -v "$PWD/work/images:/img:ro" -v "$PWD/work/t380:/t380" \
  -v "$PWD/hardware/sm-t380/image/make_unit_image.sh:/make_unit_image.sh:ro" \
  -v "$PWD/hardware/sm-t380/fixes:/fixes:ro" \
  -v "$PWD/artifacts/private/second-tablet:/private" \
  -v "$HOME/.ssh/id_ed25519.pub:/key.pub:ro" \
  alpine:3.23 sh /make_unit_image.sh UNIT HOSTNAME
```

Every change first made live on a running unit is listed in `../fixes/fixes.json` and installed
by this script from `../fixes/`; `../fixes/test_fixes_in_image.py` fails if one is missing.
Images built before 2026-12-10 lack the Wi-Fi power-save fix: rebuild before writing one, or
apply the fix live afterwards.

Since 2026-12-10 it also refuses a surface stage (`work/t380/surface-stage`) without `unit.py`
and a `session.sh` and `install-unit.sh` that use the unit manifest: refresh the stage from
`runtime/appliance/` and the current runtime build before a rebuild. A unit image is written
and brought up by `tools/ops/provision-t380/` (`docs/ops/provision-t380.md`), whose phase 0
refuses an image whose manifest lacks any fix in `../fixes/fixes.json`.

With a receipt from `../../own-build/build.sh` mounted at `/own` it makes an image from someone's own
build instead, for either model; use `../../own-build/make-panel-image.sh`, which runs it that way.
Without that mount nothing about it changes.

It refuses to overwrite an existing image. The unit's new login goes to the private
directory and is never printed. The result and a manifest of hashes land in `work/t380/out/`.

Writing an image to a tablet is a separate step with its own reviewed proposal and the owner's
approval for that unit.
