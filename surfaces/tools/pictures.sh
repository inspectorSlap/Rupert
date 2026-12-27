#!/bin/sh
# A picture of every screen and state, from the simulator, for comparing before and after a change.
#
#   tools/pictures.sh OUTDIR              # the working tree (tracked files; `git add` a new one first)
#   tools/pictures.sh OUTDIR REVISION     # a commit
#   python3 tools/checks/compare-pictures.py BEFORE AFTER
#
# One folder per room, 800 x 1280 (a tablet's panel). The simulator is built and run in the container
# image the tests use, with no network. Keep OUTDIR outside Git (work/ is ignored).
# RUPERT_PICTURE_ROOMS names the rooms to draw (default: all); RUPERT_PICTURE_JOBS how many at a time.
# These are the software renderer's pictures: never evidence of how a tablet draws.
set -eu
[ $# -ge 1 ] || { echo 'usage: tools/pictures.sh OUTDIR [REVISION]' >&2; exit 2; }
repo=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$1"; out=$(cd "$1" && pwd)
revision=${2:-}
rooms=${RUPERT_PICTURE_ROOMS:-$(sed -n 's/^case "$ROOM" in \([a-z|]*\)).*/\1/p' "$repo/runtime/simulator/render.sh" | tr '|' ' ') $(cd "$repo/runtime/surfaces" && ls */render.sh 2>/dev/null | sed 's|/.*||' | tr '\n' ' ')}
snapshot=$(mktemp "${TMPDIR:-/tmp}/rupert-pictures.XXXXXX")
trap 'rm -f "$snapshot"' EXIT
if [ -n "$revision" ]; then git -C "$repo" archive --format=tar "$revision" runtime protocol > "$snapshot"
else (cd "$repo" && git ls-files runtime protocol | while IFS= read -r f; do [ ! -f "$f" ] || echo "$f"; done | COPYFILE_DISABLE=1 tar -cf "$snapshot" -T -); fi
docker build -q --target qt -t rupert-surfaces-test:qt - < "$repo/tools/docker/test-all.Dockerfile" > /dev/null
docker run --rm -i --network none -v "$out":/out "rupert-surfaces-test:qt" sh -euc '
    jobs=$1; shift
    mkdir /src && tar -x -C /src
    { cmake -S /src/runtime -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release -DSURFACE_SIMULATOR=ON && cmake --build /b --target surface-simulator; } > /out/build.log 2>&1 || { tail -n 30 /out/build.log; exit 1; }
    for room in "$@"; do rm -rf "/out/$room"; mkdir "/out/$room"; done
    # render.sh ends in a grep that finds nothing, so its status says nothing: the count below does.
    printf "%s\n" "$@" | xargs -P "$jobs" -I{} sh -c "sh /src/runtime/simulator/render.sh {} /b/surface-simulator /out/{} 2 > /out/{}.log 2>&1 || true"
    for room in "$@"; do
        [ ! -s "/out/$room.log" ] || { echo "$room said:"; sort -u "/out/$room.log" | head -n 5; }
        asked=$(printf "#!/bin/sh\necho x >> /tmp/$room.calls\n" > /tmp/sim; chmod +x /tmp/sim; sh /src/runtime/simulator/render.sh "$room" /tmp/sim /tmp > /dev/null 2>&1 || true; wc -l < /tmp/$room.calls)
        drawn=$(ls "/out/$room" | wc -l)
        echo "$room: $drawn of $asked"
        [ "$drawn" = "$asked" ] || touch /tmp/short
    done
    [ ! -e /tmp/short ]
' sh "${RUPERT_PICTURE_JOBS:-3}" $rooms < "$snapshot"
