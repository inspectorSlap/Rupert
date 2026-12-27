#!/bin/sh
# The inside of build.sh: packages, image, checks, receipt. Runs only in its container.
set -eu
[ -f /recipe/MODEL ] && [ "$(cat /recipe/MODEL)" = "$MODEL" ] || { echo 'run this through hardware/own-build/build.sh' >&2; exit 2; }
sed "s/d333f0a2587a858c712aee5b7cba8d00dfe2afe8/$PMAPORTS/" /recipe/build-in-linux.sh > /tmp/build-in-linux.sh
mkdir -p /work && cp -R /recipe/. /work/ && cp /tmp/build-in-linux.sh /work/build-in-linux.sh
cd /work
mirror=
if [ -d /saved ]; then
    # Everything from the saved folder: this container has no network, and its own small mirror
    # has the listed files only.
    mirror=http://127.0.0.1:8099/
    rm -f /build/refused.txt
    python3 /recipe/saved_packages.py serve /recipe/saved.tsv /saved /build/refused.txt &
    serving=$!
    trap 'code=$?; kill $serving 2>/dev/null || true
          [ ! -s /build/refused.txt ] || { echo "Stopped by the saved packages:"; sort -u /build/refused.txt; }
          exit $code' EXIT
    sed -i "s#https://dl-cdn.alpinelinux.org/#$mirror#; s#https://mirror.nura.eco/#$mirror#" pmbootstrap.cfg
    ! grep -q https:// pmbootstrap.cfg || { echo 'a mirror is left that the saved folder does not stand in for' >&2; exit 1; }
    mkdir -p /build/pmaports /build/pmbootstrap/cache_distfiles
    cp /saved/inputs/libcamera-*.tar.gz /saved/inputs/linux-*.tar.gz /build/pmbootstrap/cache_distfiles/
    [ -d /build/pmaports/.git ] || { tar -C /build/pmaports -xzf /saved/inputs/pmaports-*-git.tar.gz && git -C /build/pmaports checkout -qf HEAD; }
elif [ ! -d /build/pmaports/.git ]; then
    # The pinned recipes, and the main branch, where pmbootstrap reads the list of releases.
    rm -rf /build/pmaports.new
    git init -q /build/pmaports.new
    git -C /build/pmaports.new remote add origin https://gitlab.nura.eco/nura/pmaports.git
    git -C /build/pmaports.new fetch -q --depth 1 origin main:refs/remotes/origin/main "$PMAPORTS"
    mv /build/pmaports.new /build/pmaports
fi
if [ ! -d /saved ]; then
    # The camera library's source, whatever compression the server uses today (prepare.py CAMERA_TAR).
    [ -f /build/libcamera-v0.7.2.tar ] || python3 - <<'PY'
import bz2, gzip, hashlib, lzma, os, sys, urllib.request
address = 'https://gitlab.freedesktop.org/camera/libcamera/-/archive/v0.7.2/libcamera-v0.7.2.tar.gz'
data = urllib.request.urlopen(address, timeout=120).read()
for start, unpack in ((b'BZh', bz2.decompress), (b'\x1f\x8b', gzip.decompress), (b'\xfd7zXZ', lzma.decompress)):
    if data.startswith(start):
        data = unpack(data)
wanted = open('/recipe/CAMERA_TAR').read().strip()
if hashlib.sha512(data).hexdigest() != wanted:
    sys.exit("the camera library's source is not the one this recipe was written for: " + address)
with open('/build/libcamera.part', 'wb') as file:
    file.write(data)
os.replace('/build/libcamera.part', '/build/libcamera-v0.7.2.tar')
PY
    cp /build/libcamera-v0.7.2.tar overlay/libcamera/
fi
sh build-in-linux.sh
python3 assemble-image.py ${mirror:+--saved-mirror "$mirror"}
python3 validate-rootfs.py --own-build "$MODEL" > /build/validate.txt || { tail -n 20 /build/validate.txt; exit 1; }
python3 verify-image.py > /build/verify.txt || { tail -n 20 /build/verify.txt; exit 1; }
image=/build/pmbootstrap/chroot_native/home/pmos/rootfs/samsung-gta2slte.img
cp --sparse=always "$image" "/out/own-base-$MODEL.img.part"
python3 - "$MODEL" "/out/own-base-$MODEL.img.part" > "/out/own-base-$MODEL.txt" <<'PY'
import hashlib, json, sys
facts = json.load(open('/build/rootfs-validation.json'))['own_build']
digest = hashlib.sha256()
with open(sys.argv[2], 'rb') as image:
    for block in iter(lambda: image.read(1 << 22), b''):
        digest.update(block)
assert facts['model'] == sys.argv[1]
print('# Made by hardware/own-build/build.sh; read by hardware/sm-t380/image/make_unit_image.sh.')
for key in ('model', 'kernel_release', 'qt_version', 'charger_module_sha256', 'dtb_sha256'):
    print(f'{key}={facts[key]}')
print(f'image_sha256={digest.hexdigest()}')
PY
cp /build/rootfs-packages.txt "/out/own-base-$MODEL-packages.txt"
mv "/out/own-base-$MODEL.img.part" "/out/own-base-$MODEL.img"
cat "/out/own-base-$MODEL.txt"
