#!/bin/sh
# Build YOUR OWN base image for an SM-T380 or SM-T385, from the sources in this repository.
# Local work in a container; nothing here talks to a tablet.
#
#   sh hardware/own-build/build.sh sm-t380|sm-t385 TIMEZONE OUTDIR [--saved FOLDER]
#
#   TIMEZONE  for example Europe/London
#   OUTDIR    outside Git; gets own-base-MODEL.img (about 3 GB), own-base-MODEL.txt, its receipt,
#             and own-base-MODEL-packages.txt, every package in it
#   --saved   build from this folder of saved packages and nothing else: the container has no
#             network. The folder must hold every file of saved-2026-12-04.tsv, unchanged
#             (saved_packages.py). Otherwise the build stops and names the package.
#             Without it, the packages are a fixed release: Nura v26.12, on Alpine 3.25.
#
# Needs Docker on a 64-bit ARM computer (a Mac with Apple silicon, or an ARM Linux machine),
# 6 GB of memory for Docker and 20 GB of free disk. Without --saved it downloads the kernel's
# source and several hundred packages from Alpine and Nura (postmarketOS until September 2026).
# Either way it fetches one small camera file from GitHub, the first time (hardware/sm-t385/build/camera-file.sh).
# The container is privileged, because it mounts the image it is making.
#
# The recipe is hardware/sm-t385/build with the model's charging guard compiled into the kernel
# (prepare.py says exactly what differs). It keeps its work in a Docker volume of its own, so
# running it again after a stop goes on from there. The first line it prints says which. To start
# over, remove that volume.
#
# A release still gets fixes, so two builds of it can differ a little, but it doesn't move to new
# versions of everything as Alpine's and Nura's rolling "edge" does. Nura's package recipes are
# pinned to one revision of the release. No tablet has run this release: the project's own have
# the saved packages, which are edge as it was on 4 December 2026.
set -eu
usage() { echo 'usage: build.sh sm-t380|sm-t385 TIMEZONE OUTDIR [--saved FOLDER]' >&2; exit 2; }
[ $# = 3 ] || { [ $# = 5 ] && [ "$4" = --saved ]; } || usage
model=$1; timezone=$2; out=$3; saved=${5:-}
case "$model" in sm-t380|sm-t385) ;; *) usage ;; esac
[ -n "$timezone" ] && [ -n "$out" ] || usage
# Nura's v26.12 branch as of 17 December 2026; with --saved, the main branch as of 4 December.
pmaports=c1ee6478d9693db31d447423e9202990924b6336
[ -z "$saved" ] || pmaports=d333f0a2587a858c712aee5b7cba8d00dfe2afe8
here=$(cd "$(dirname "$0")" && pwd)
case "$(docker version --format '{{.Server.Arch}}')" in
    arm64|aarch64) ;;
    *) echo 'Docker here is not 64-bit ARM: this build has only a native recipe' >&2; exit 1 ;;
esac
mkdir -p "$out"; out=$(cd "$out" && pwd)
[ ! -e "$out/own-base-$model.img" ] || { echo "$out/own-base-$model.img exists already" >&2; exit 1; }
scratch=$(mktemp -d "${TMPDIR:-/tmp}/rupert-own-build.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
sh "$here/../sm-t385/build/camera-file.sh"
python3 "$here/prepare.py" "$model" "$timezone" "$scratch/recipe" ${saved:+saved}
cp "$here/in-container.sh" "$scratch/recipe/"
name=rupert-own-build-$model
if [ -n "$saved" ]; then
    saved=$(cd "$saved" && pwd)
    python3 "$here/saved_packages.py" check "$here/saved-2026-12-04.tsv" "$saved"
    cp "$here/saved_packages.py" "$scratch/recipe/"; cp "$here/saved-2026-12-04.tsv" "$scratch/recipe/saved.tsv"
    docker import --change 'ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' \
        "$saved/inputs/builder-container.tar" rupert-own-build >/dev/null
    name=$name-saved-20261204
    set -- --network none -v "$saved:/saved:ro"
else
    docker build -q -t rupert-own-build - < "$here/Dockerfile" >/dev/null
    name=$name-v26.12
    set --
fi
echo "Building in the Docker volume $name. The kernel and the camera library are compiled: this takes a while."
docker run --rm --name "$name" --privileged --cpus "${RUPERT_BUILD_CPUS:-4}" --memory 6g --memory-swap 6g "$@" \
    -e MODEL="$model" -e PMAPORTS="$pmaports" \
    -v "$name:/build" -v "$scratch/recipe:/recipe:ro" -v "$out:/out" \
    rupert-own-build sh /recipe/in-container.sh
echo "Done: $out/own-base-$model.img and $out/own-base-$model.txt"
