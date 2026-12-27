#!/bin/sh
# Look at a surface in a window on this Mac, from the source as it is now. No tablet, no house, no GitHub.
#
#   tools/look.sh kitchen                       # any pack in runtime/surfaces
#   tools/look.sh kitchen --tab tv --look light # any option of the simulator (surface-simulator --help)
#   tools/look.sh --once kitchen                # open it and stop watching for edits
#
# The first time builds the simulator in work/look (about 20 seconds). After that, saving a file
# under runtime/ rebuilds it and opens the window again, about 5 seconds later: the screens are
# compiled into the program, so an edit does need that rebuild. A build that fails says why
# and leaves the last good window open. Close the window, or press Control-C, to finish.
#
# The home is the simulator's invented one (runtime/simulator), with every binding there is
# (--caps all); say --caps real for less. It shows layout, words and touch. It is not evidence of
# how a tablet draws, wakes, sounds or performs.
#
# Needs cmake, ninja, Xcode's compiler and Qt 6.12: RUPERT_QT_PREFIX, else
# work/ruperthome/qt/6.12.0/macos here or in the main checkout (runtime/README.md).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
rooms=$(cd "$repo/runtime/surfaces" && for d in */; do d=${d%/}; [ "$d" = legacy ] || printf '%s ' "$d"; done)
usage() { echo "usage: tools/look.sh [--once] ROOM [simulator options]   ROOM: $rooms" >&2; exit 2; }
once=
[ "${1:-}" != --once ] || { once=yes; shift; }
room=${1:-}
[ -n "$room" ] || usage
case " $rooms " in *" $room "*) shift ;; *) usage ;; esac

build=$repo/work/look
sim=$build/surface-simulator
qt=
main=$(cd "$repo" && in=$(git rev-parse --show-prefix) && cd "$(git rev-parse --git-common-dir)/.." && echo "$(pwd)/$in")
for place in "${RUPERT_QT_PREFIX:-}" "$repo/work/ruperthome/qt/6.12.0/macos" "$main/work/ruperthome/qt/6.12.0/macos"; do
    if [ -n "$place" ] && [ -d "$place/lib/cmake/Qt6" ]; then qt=$place; break; fi
done
[ -n "$qt" ] || { echo 'no Qt 6.12 found: set RUPERT_QT_PREFIX (runtime/README.md says how to get it)' >&2; exit 1; }

make_it() {
    mkdir -p "$build"
    if { [ -f "$build/build.ninja" ] || cmake -S "$repo/runtime" -B "$build" -G Ninja -DCMAKE_PREFIX_PATH="$qt" -DCMAKE_BUILD_TYPE=Release \
            -DSURFACE_SIMULATOR=ON -DCMAKE_OSX_ARCHITECTURES="$(uname -m)"; } > "$build/look.log" 2>&1 &&
        cmake --build "$build" --target surface-simulator >> "$build/look.log" 2>&1; then return 0; fi
    grep -E 'error|Error|FAILED' "$build/look.log" | head -n 20 >&2 || true
    echo "the build failed: $build/look.log" >&2
    return 1
}
shown=
close_it() { if [ -n "$shown" ]; then kill "$shown" 2>/dev/null || true; wait "$shown" 2>/dev/null || true; shown=; fi; }
open_it() { "$sim" --surface "$room" --caps all "$@" & shown=$!; }

mark=$build/.look-built
echo "building the simulator from $repo"
mkdir -p "$build"; : > "$mark"
make_it
if [ -n "$once" ]; then exec "$sim" --surface "$room" --caps all "$@"; fi
trap close_it EXIT
trap 'exit 130' INT TERM
open_it "$@"
echo 'open; save a file under runtime/ to see it change'
while kill -0 "$shown" 2>/dev/null; do
    sleep 1
    [ -n "$(find "$repo/runtime" "$repo/protocol/schemas/generated" -type f -newer "$mark" | head -n 1)" ] || continue
    : > "$mark"
    if make_it; then close_it; open_it "$@"; echo 'opened again'; fi
done
wait "$shown" || { shown=; echo 'the simulator stopped with an error (its options: work/look/surface-simulator --help)' >&2; exit 1; }
