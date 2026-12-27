#!/bin/sh
# rupert-provision: save-identity
# Save what belongs to THIS tablet alone, before anything else: the partitions Samsung set at the
# factory (serial and radio identity, Wi-Fi and modem calibration). Android does not let you read
# them; Linux, once it runs, does. Run as root on the tablet; writes one tar to standard output:
#
#   ssh user@172.16.42.1 'sudo -n sh -s' < save-identity.sh > my-tablet-identity.tar
#
# It only reads. Partitions this model does not have are named and passed over. Keep the file
# private, and never write it, or any part of it, to another tablet. Putting it back has never been
# tried (docs/build/3-tablet.md); it is kept so that it can be tried if it is ever needed.
set -eu
labels=${RUPERT_PARTLABELS:-/dev/disk/by-partlabel}
work=$(mktemp -d /run/rupert-identity.XXXXXX)
trap 'rm -rf "$work"' EXIT
umask 077
for want in efs modemst1 modemst2 fsg fsc persist; do
  found=
  for l in "$labels"/*; do
    [ "$(basename "$l" | tr 'A-Z' 'a-z')" = "$want" ] && found=$l
  done
  if [ -z "$found" ]; then echo "$want: not on this tablet" >&2; continue; fi
  cat "$found" > "$work/$want.img"
  # Read twice: a copy that differs is not a copy.
  a=$(sha256sum < "$work/$want.img"); b=$(sha256sum < "$found")
  [ "$a" = "$b" ] || { echo "$want: two reads differ; nothing was saved" >&2; exit 1; }
  echo "$want: $(wc -c < "$work/$want.img") bytes" >&2
done
cd "$work"
ls | grep -q . || { echo 'none of the partitions was found; nothing was saved' >&2; exit 1; }
sha256sum -- *.img > SHA256SUMS
tar -cf - SHA256SUMS *.img
