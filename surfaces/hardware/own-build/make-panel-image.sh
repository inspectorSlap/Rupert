#!/bin/sh
# Turn the base image build.sh made into ONE tablet's image, with the panel's files in it.
# File work in a container with no network; nothing here talks to a tablet.
#
#   sh hardware/own-build/make-panel-image.sh MODEL WORK BUNDLE CA.pem|- KEY.pub UNIT HOSTNAME
#
#   MODEL     sm-t380 or sm-t385
#   WORK      the directory build.sh wrote own-base-MODEL.img and .txt to
#   BUNDLE    a directory made by runtime/appliance/build-bundle.sh with the same Qt version
#             (qt_version in own-base-MODEL.txt)
#   CA.pem    your gateway's public certificate authority (docs/build/4-pi.md); never its key. "-" when
#             there is no gateway yet: the SM-T380's setup script gives the tablet the certificate later.
#   KEY.pub   the public half of an SSH key of type ed25519, the only one the tablet will accept
#   UNIT      a short name for this tablet, such as kitchen-1; HOSTNAME what it calls itself
#
# Writes WORK/panel-UNIT/: samsung-*-UNIT.img, its manifest, and private/, where the tablet's new
# password is (never shown; you need it only at the tablet's own screen). No gateway credential
# and no room is in the image. The container is privileged, because it mounts the image.
# One SM-T380 runs an image made this way since 26 December 2026; no SM-T385 has (docs/build/3-tablet.md).
set -eu
[ $# = 7 ] || { sed -n '5,14p' "$0" >&2; exit 2; }
model=$1; work=$2; bundle=$3; ca=$4; key=$5; unit=$6; host=$7
here=$(cd "$(dirname "$0")" && pwd); hardware=$(dirname "$here")
case "$model" in sm-t380|sm-t385) ;; *) echo 'MODEL is sm-t380 or sm-t385' >&2; exit 2 ;; esac
case "$unit$host" in *[!a-z0-9-]*|'') echo 'UNIT and HOSTNAME: lower-case letters, digits and dashes' >&2; exit 2 ;; esac
work=$(cd "$work" && pwd); bundle=$(cd "$bundle" && pwd)
receipt=$work/own-base-$model.txt
[ -f "$receipt" ] && [ -f "$work/own-base-$model.img" ] || { echo "no own-base-$model.img and .txt in $work: run build.sh first" >&2; exit 1; }
sha() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
# The runtime is tied to the Qt it was built with.
qt=$(sed -n 's/^qt_version=//p' "$receipt")
built=$(sed -n 's/^qt: \([0-9.]*\).*/\1/p' "$bundle/MANIFEST.txt")
# RUPERT_QT_CHECKED=6.12.1 accepts a bundle built with that Qt for an image with another 6.12: only
# for a bundle that tools/ops/qt-cross-check.sh passed, or that tablets with the image's Qt already run.
[ -n "$qt" ] && { [ "$qt" = "$built" ] || { [ "${qt%.*}" = "${built%.*}" ] && [ "${RUPERT_QT_CHECKED:-}" = "$built" ]; }; } || { echo "the bundle was built with Qt $built and the image has Qt $qt: build it again with RUPERT_QT_VERSION=$qt (or see RUPERT_QT_CHECKED in $0)" >&2; exit 1; }
(cd "$bundle/unit" && sha -c SHA256SUMS >/dev/null) || { echo "$bundle/unit does not match its checksums" >&2; exit 1; }
(cd "$bundle/tablet" && sha -c SHA256SUMS >/dev/null) || { echo "$bundle/tablet does not match its checksums" >&2; exit 1; }
[ "$ca" != - ] || [ "$model" = sm-t380 ] || { echo 'an SM-T385 has no setup script to bring the certificate later: give CA.pem' >&2; exit 1; }
[ "$ca" = - ] || grep -q '^-----BEGIN CERTIFICATE-----$' "$ca" || { echo "$ca is not a certificate" >&2; exit 1; }
if [ "$ca" != - ] && grep -q 'PRIVATE KEY' "$ca"; then echo "$ca holds a private key: give the public certificate only" >&2; exit 1; fi
grep -q '^ssh-ed25519 ' "$key" || { echo "$key is not an ed25519 public key" >&2; exit 1; }
out=$work/panel-$unit
[ ! -e "$out" ] || { echo "$out exists already" >&2; exit 1; }
mkdir -p "$out/private" "$out/stage"; chmod 700 "$out/private"
cp "$bundle"/unit/* "$out/stage/"
cp "$bundle/tablet/set-unit.sh" "$bundle/tablet/surface-lib.sh" "$out/stage/"
if [ "$ca" = - ]; then echo 'No gateway yet. tools/ops/provision-t380 puts its certificate here.' > "$out/stage/ca.pem"; else cp "$ca" "$out/stage/ca.pem"; fi
cp "$here/startup.json" "$out/stage/startup.json"
(cd "$out/stage" && rm SHA256SUMS && sha -- * > ../sums && mv ../sums SHA256SUMS)
docker run --rm --privileged --network none \
    -v "$work/own-base-$model.img:/own/base.img:ro" -v "$receipt:/own/receipt.txt:ro" \
    -v "$out/stage:/own/stage:ro" -v "$hardware/sm-t380/sound:/own/sound:ro" -v "$out:/own/out" \
    -v "$hardware/sm-t380/image/make_unit_image.sh:/make_unit_image.sh:ro" -v "$hardware/sm-t380/fixes:/fixes:ro" \
    -v "$out/private:/private" -v "$(cd "$(dirname "$key")" && pwd)/$(basename "$key"):/key.pub:ro" \
    "${RUPERT_OWN_BUILD_IMAGE:-rupert-own-build}" sh /make_unit_image.sh "$unit" "$host" || {
        echo "stopped; $out is incomplete, remove it before trying again" >&2; exit 1; }
rm -r "$out/stage"
echo "Done: $out"
echo "The password for the tablet's own login screen (user: user) is in $out/private/"
