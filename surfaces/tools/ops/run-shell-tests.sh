#!/bin/sh
# Run every gateway shell test, each in its own throwaway container with no network and the
# source mounted read-only, then the Home Assistant side's Python tests.
#
#   tools/ops/run-shell-tests.sh [--dry-run] [SRC_ROOT] [OUT_FILE]
#
# SRC_ROOT defaults to this checkout, OUT_FILE to a new temporary file; one PASS/FAIL line per
# test goes there and to stdout, full logs beside it as OUT_FILE.<test>.log. The image is
# built from tools/docker/test.Dockerfile and tagged with the Dockerfile's hash, so a changed
# Dockerfile gives a new image; it replaces the bare image id the scratchpad runner used.
# --dry-run prints the image and the tests and runs nothing. Exit status: 1 if any test failed.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo=$(CDPATH= cd -- "$here/../.." && pwd)
dry=no
if [ "${1:-}" = --dry-run ]; then dry=yes; shift; fi
src=$(CDPATH= cd -- "${1:-$repo}" && pwd)
out=${2:-$(mktemp "${TMPDIR:-/tmp}/rupert-shell-tests.XXXXXX")}
dockerfile=$repo/tools/docker/test.Dockerfile
hash=$( (sha256sum "$dockerfile" 2>/dev/null || shasum -a 256 "$dockerfile") | cut -c1-12)
image=rupert-surfaces-shell-test:$hash
tests=$(cd "$src" && ls gateway/home-assistant/test_*.sh gateway/home-assistant/migrations/test_*.sh gateway/test_*.sh 2>/dev/null || true)
[ -n "$tests" ] || { echo "no shell tests under $src/gateway" >&2; exit 2; }
if [ "$dry" = yes ]; then
  echo "image: $image (from tools/docker/test.Dockerfile)"
  for t in $tests; do echo "test: $t"; done
  echo "test: gateway/home-assistant python3 -m unittest discover -p 'test_*.py'"
  exit 0
fi
if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker build -q -t "$image" -f "$dockerfile" "$repo/tools/docker" >/dev/null
fi
: > "$out"
failed=0
for t in $tests; do
  log="$out.$(basename "$t").log"
  if docker run --rm --network none -v "$src":/src:ro "$image" sh -c "cd /src && sh $t" > "$log" 2>&1; then
    echo "PASS $t: $(tail -n1 "$log")" >> "$out"
  else
    echo "FAIL $t: $(tail -n2 "$log" | tr '\n' ' ')" >> "$out"; failed=1
  fi
done
log="$out.home-assistant-python.log"
if docker run --rm --network none -v "$src":/src:ro "$image" sh -c \
    "cd /src/gateway/home-assistant && python3 -B -m unittest discover -p 'test_*.py'" > "$log" 2>&1; then
  echo "PASS gateway/home-assistant python: $(grep -E '^Ran ' "$log" | tail -n1)" >> "$out"
else
  echo "FAIL gateway/home-assistant python: $(grep -E '^(Ran|FAILED|FAIL:|ERROR:)' "$log" | tr '\n' ' ')" >> "$out"; failed=1
fi
cat "$out"
exit $failed
