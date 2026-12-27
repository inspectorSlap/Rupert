#!/bin/sh
# Try a wall panel on your own computer: no tablet, no Pi, no Home Assistant, no account.
#
#   sh tools/tryout/tryout.sh           then open http://localhost:8099
#
# Needs Docker, and nothing else. The first run fetches Alpine Linux and its Qt packages and builds
# the panel's program, which takes some minutes; later runs start in seconds. Ctrl-C stops it.
# Everything runs in one container that is thrown away: the real panel program, the real gateway, and
# a pretend Home Assistant with an invented house (house.json). The page is on this computer only.
#
#   sh tools/tryout/tryout.sh --self-test    start everything, touch the screen once, check that the
#                                            pretend house followed, and stop
#   RUPERT_TRYOUT_PORT=8123 ...              another port than 8099
#   docker volume rm rupert-tryout-build     forget the built program
set -eu
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
port=${RUPERT_TRYOUT_PORT:-8099}
case "$port" in ''|*[!0-9]*) echo 'RUPERT_TRYOUT_PORT is a port number' >&2; exit 2 ;; esac
command -v docker >/dev/null || { echo 'Docker is needed: https://docs.docker.com/get-started/get-docker/' >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo 'Docker is installed and not running: start it, then run this again' >&2; exit 1; }
tag=rupert-surfaces-test:qt
if ! docker image inspect "$tag" >/dev/null 2>&1; then
 echo 'Fetching Alpine Linux and Qt (once)...'
 docker build --target qt -t "$tag" - < "$repo/tools/docker/test-all.Dockerfile"
fi
case "${1:-}" in
 '') set -- -p "127.0.0.1:$port:8099"; [ ! -t 0 ] || set -- "$@" -it ;;
 --self-test) set -- --network none -e RUPERT_TRYOUT_TEST=1 ;;
 *) echo 'usage: sh tools/tryout/tryout.sh [--self-test]' >&2; exit 2 ;;
esac
# The panel's clock shows this computer's time, where its zone can be read.
zone=$(readlink /etc/localtime 2>/dev/null || true); case "$zone" in */zoneinfo/*) zone=${zone##*/zoneinfo/} ;; *) zone=UTC ;; esac
exec docker run --rm --init "$@" -e "TZ=$zone" -e "RUPERT_TRYOUT_PORT=$port" -v "$repo:/src:ro" -v rupert-tryout-build:/build "$tag" python3 -B /src/tools/tryout/tryout.py
