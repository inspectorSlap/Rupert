#!/bin/sh
# rupert-provision: surface-bundle
# Phase 7 (optional), run as root. Standard input is base64 of a gzip tar of a built bundle's tablet
# stage (outputs/<bundle>/tablet, with its SHA256SUMS), sent from the Mac. It is unpacked into
# /var/lib/rupert-provision/bundle-LABEL (root only) and must verify against its SHA256SUMS.
# Nothing is installed. Argument: LABEL. Undo: rm -r that directory.
set -eu
label=${1:?label}
case "$label" in ''|*[!a-z0-9-]*) echo "bundle=bad-label"; exit 2 ;; esac
dir=/var/lib/rupert-provision/bundle-$label
install -d -m 700 /var/lib/rupert-provision
if [ -e "$dir" ]; then
  (cd "$dir" && sha256sum -c SHA256SUMS >/dev/null 2>&1) && { cat >/dev/null; echo "bundle=already-present"; echo "bundle_files=$(wc -l < "$dir/SHA256SUMS")"; exit 0; }
  echo "bundle=present-but-does-not-verify"; exit 1
fi
tmp=$(mktemp -d /var/lib/rupert-provision/.bundle.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
base64 -d | tar -xzf - -C "$tmp" --no-same-owner
(cd "$tmp" && sha256sum -c SHA256SUMS >/dev/null 2>&1) || { echo "bundle=does-not-verify"; exit 1; }
chmod 700 "$tmp"; mv "$tmp" "$dir"; trap - EXIT
echo "bundle=unpacked"
echo "bundle_files=$(wc -l < "$dir/SHA256SUMS")"
