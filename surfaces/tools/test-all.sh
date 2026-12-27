#!/bin/sh
# Every test in the repository, one command. Exits non-zero if any suite fails, or if a part
# cannot run (no Docker, for instance): a part that did not run is not a pass.
#
#   tools/test-all.sh                 # every part: python shell ctest ha checks
#   tools/test-all.sh python shell    # only the parts named
#   make test                         # the same as the first line
#
# Parts:
#   python  Every test_*.py in Git, one unittest run per directory, on this machine's python3
#           (PYTHON overrides). Files that import homeassistant or pycync are left to `ha`; a
#           test file that does not use unittest is run as a script. runtime/tests/*_test.py
#           are run by ctest. The gateway's files run side by side: they mostly wait.
#   shell   Every test_*.sh in Git (the installer sandboxes), each in its own fresh root
#           container started with --network none (tools/docker/test-all.Dockerfile, target shell),
#           four at a time (RUPERT_TEST_AT_ONCE), the longest first.
#   ctest   The runtime's CMake build with -DSURFACE_SIMULATOR=ON and ctest offscreen (model,
#           bindings, startup, pack load, QML pack tests), in one --network none Alpine
#           container (target qt), as runtime/appliance/build-bundle.sh does on ARM64;
#           then the whole gateway suite again with RUPERT_PROBE set to the transport-probe
#           that build made, so the Qt client checks run instead of skipping; then
#           tools/codegen's runtime equivalence test with the protocol-frames-check it made.
#   ha      The test files that mention homeassistant or pycync, inside the Home Assistant
#           image, --network none. RUPERT_HA_IMAGE overrides the pinned image.
#   checks  tools/codegen/generate.py --check, provisioning/inventory.py --check,
#           `git diff --check HEAD`, tools/checks/private-data.py (no home-network address,
#           MAC, serial, key or private file name in a tracked file) and tools/checks/references.py
#           (no file of the public copy points to one that is not in it).
#
# Containers see a tar of the Git-tracked files as they are in the working tree (uncommitted
# edits included; `git add` a new file for it to be seen), piped in on stdin: no bind mount of
# the tree, no credentials, no Docker socket, no network. RUPERT_TEST_REVISION=<commit> tests
# that commit instead (`git archive`), as the bundle builder does; `checks` then refuses.
# Each container gets only the files its suite is known to read (tools/checks/affected.py), so
# that a suite reading anywhere else fails here, before that list lets a change skip it.
# RUPERT_TEST_LEAVE_OUT, the list that script makes for one change, is for GitHub's run of a
# pull request; SUMMARY.txt says what was left out. Without it nothing is.
# Nothing here touches the Pi, a tablet or the home network. Off-screen Qt tests use the
# software renderer: never evidence about a tablet's GPU path.
#
# Logs go to RUPERT_TEST_LOGS (default: a new temporary directory), with SUMMARY.txt.
set -u
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
all='python shell ctest ha checks'
parts=${*:-$all}
for part in $parts; do
    case " $all " in *" $part "*) ;; *) echo "unknown part: $part (parts: $all)" >&2; exit 2 ;; esac
done
python=${PYTHON:-python3}
ha_image=${RUPERT_HA_IMAGE:-ghcr.io/home-assistant/home-assistant@sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6}
revision=${RUPERT_TEST_REVISION:-}
logs=${RUPERT_TEST_LOGS:-$(mktemp -d "${TMPDIR:-/tmp}/rupert-tests.XXXXXX")}
mkdir -p "$logs"
logs=$(cd "$logs" && pwd)
summary=$logs/SUMMARY.txt
: > "$summary"
failed=0
snapshot=$logs/tree.tar
rm -f "$snapshot"

if [ -n "$revision" ]; then
    case " $parts " in *" checks "*) echo 'checks look at the working tree: not with RUPERT_TEST_REVISION' >&2; exit 2 ;; esac
    commit=$(git rev-parse --verify --quiet "$revision^{commit}") || { echo "not a commit: $revision" >&2; exit 2; }
    # Every part reads the revision's files: an extracted copy, and the same tar for containers.
    # tar.umask: git archive makes files group-writable by default, and the gateway refuses a
    # configuration file that others may write, so its tests would fail on the archive alone.
    git -c tar.umask=0022 archive --format=tar "$commit" > "$snapshot"
    rm -rf "$logs/tree"; mkdir "$logs/tree"; tar -x -C "$logs/tree" -f "$snapshot"
    listing() { git -C "$repo" ls-tree -r --name-only "$commit"; }
    cd "$logs/tree"
    echo "revision: $commit"
else
    listing() { git -C "$repo" ls-files | while IFS= read -r f; do [ -f "$f" ] && echo "$f"; done; }
fi
echo "logs: $logs"

# One line per suite in SUMMARY.txt: PASS or FAIL, the suite, and its counts.
record() {
    line=$(printf '%-4s  %-44s  %s' "$1" "$2" "$3")
    echo "$line"; echo "$line" >> "$summary"
    [ "$1" = PASS ] || failed=1
}
# The tail of a failed suite's log, without the gateway's JSON lines.
show() { grep -v -e '^{' -e 'Executing <Task' "$1" | tail -n 40 | sed 's/^/    | /'; }
# The same for side_by_side.py's log: the files that failed, each with its own tail.
show_files() {
    for f in $(sed -n 's/^== \([^ ]*\) FAILED .*/\1/p' "$1"); do
        sed -n "/^== $f FAILED /,/^== /p" "$1" > "$1.part"; echo "    | == $f"; show "$1.part"; rm -f "$1.part"
    done
}
# "N tests, OK (skipped=K)" from a unittest log.
unittest_counts() {
    ran=$(sed -n 's/^Ran \([0-9]*\) tests\{0,1\} in .*/\1/p' "$1" | tail -n 1)
    result=$(grep -E '^(OK|FAILED)( \(.*\))?$' "$1" | tail -n 1)
    echo "${ran:-0} tests, ${result:-no unittest result}"
}
# Tracked test_*.py and test_*.sh files, by file name, in any directory.
py_tests() { listing | while IFS= read -r f; do case "${f##*/}" in (test_*.py) echo "$f" ;; esac; done; }
# RUPERT_TEST_SKIP: one test_*.sh path the caller leaves out (and says so: build-bundle.sh).
sh_tests() { listing | while IFS= read -r f; do case "${f##*/}" in (test_*.sh) [ "$f" = "${RUPERT_TEST_SKIP:-}" ] || echo "$f" ;; esac; done; }
in_dir() { py_tests | while IFS= read -r f; do [ "$(dirname "$f")" != "$1" ] || echo "$f"; done; }
# A test file that needs Home Assistant or pycync importable at module level.
needs_ha() { grep -q -E '^[[:space:]]*(import|from)[[:space:]]+(homeassistant|pycync)([. ]|$)' "$1"; }
# Mentions them at all: worth running inside the image too (some tests skip without pycync).
mentions_ha() { grep -q -E '(homeassistant|pycync)' "$1"; }
# A suite this change cannot affect, by name (python:gateway, ctest:screens, shell:PATH).
left_out() { case " ${RUPERT_TEST_LEAVE_OUT:-} " in *" $1 "*) echo "LEFT OUT  $1: the change touches nothing it reads" | tee -a "$summary" ;; *) return 1 ;; esac; }
modules() { for f in "$@"; do basename "$f" .py; done; }
label() { echo "$1" | tr '/' '_'; }

make_snapshot() {
    [ ! -f "$snapshot" ] || return 0
    listing | "$python" -c '
import os, sys, tarfile
names = sorted({n for n in sys.stdin.read().split("\n") if n and os.path.lexists(n)})
with tarfile.open(sys.argv[1], "w", format=tarfile.PAX_FORMAT) as tar:
    for name in names:
        tar.add(name, recursive=False)
' "$snapshot"
}
# The snapshot with only what one suite reads -> its file name.
snapshot_for() {
    cut=$logs/tree-$(label "$1" | tr ':' '_').tar
    "$python" "$repo/tools/checks/affected.py" --cut "$1" "$snapshot" "$cut" && echo "$cut"
}
docker_ready() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }
image() { # target -> tag, built from tools/docker/test-all.Dockerfile with no build context
    tag=rupert-surfaces-test:$1
    docker build -q --target "$1" -t "$tag" - < "$repo/tools/docker/test-all.Dockerfile" > "$logs/image-$1.log" 2>&1 || return 1
    echo "$tag"
}

part_python() {
    for dir in $(py_tests | while IFS= read -r f; do dirname "$f"; done | sort -u); do
        files=; scripts=
        for f in $(in_dir "$dir"); do
            needs_ha "$f" && continue
            # A test file that does not use unittest is a script: it passes by exiting 0.
            if grep -q unittest "$f"; then files="$files $f"; else scripts="$scripts $f"; fi
        done
        for f in $scripts; do
            log=$logs/python-$(label "$f").log
            if (cd "$dir" && "$python" -B "${f##*/}") > "$log" 2>&1; then
                record PASS "python $f" "script: $(tail -n 1 "$log" | cut -c1-70)"
            else
                record FAIL "python $f" 'script exited non-zero'; show "$log"
            fi
        done
        [ -n "$files" ] || continue
        left_out "python:$dir" && continue
        log=$logs/python-$(label "$dir").log
        if [ "$dir" = gateway ]; then
            # shellcheck disable=SC2046,SC2086
            if "$python" -B "$repo/tools/checks/side_by_side.py" "$dir" $(modules $files) > "$log" 2>&1; then
                record PASS "python $dir" "$(unittest_counts "$log")"
            else
                record FAIL "python $dir" "$(unittest_counts "$log")"; show_files "$log"
            fi
            continue
        fi
        # shellcheck disable=SC2046,SC2086
        if (cd "$dir" && PYTHONDONTWRITEBYTECODE=1 "$python" -B -m unittest $(modules $files)) > "$log" 2>&1; then
            record PASS "python $dir" "$(unittest_counts "$log")"
        else
            record FAIL "python $dir" "$(unittest_counts "$log")"; show "$log"
        fi
    done
}

part_shell() {
    if ! docker_ready; then record FAIL shell 'Docker is not available: the installer sandboxes need a throwaway root container'; return; fi
    tag=$(image shell) || { record FAIL shell "image build failed ($logs/image-shell.log)"; show "$logs/image-shell.log"; return; }
    make_snapshot
    # The longest first, four at a time: they mostly wait for the gateways they start.
    wanted=
    for t in $(for f in $(sh_tests); do echo "$(wc -c < "$f") $f"; done | sort -rn | awk '{print $2}'); do
        left_out "shell:$t" || wanted="$wanted $t"
    done
    for t in $wanted; do
        snapshot_for "shell:$t" > /dev/null || { record FAIL "shell $t" 'could not make its copy of the files'; return; }
    done
    # shellcheck disable=SC2016,SC2086
    [ -z "$wanted" ] || printf '%s\n' $wanted | xargs -n 1 -P "${RUPERT_TEST_AT_ONCE:-4}" sh -c '
        name=$(echo "$3" | tr / _)
        docker run --rm -i --network none "$1" sh -euc '\''mkdir /src && tar -x -C /src && cd /src && exec sh "/src/$1"'\'' sh "$3" \
            < "$2/tree-shell_$name.tar" > "$2/shell-$name.log" 2>&1
        echo $? > "$2/shell-$name.status"' sh "$tag" "$logs"
    for t in $wanted; do
        log=$logs/shell-$(label "$t").log; status=$(cat "$logs/shell-$(label "$t").status" 2>/dev/null || echo 'none: it did not run')
        if [ "$status" = 0 ]; then record PASS "shell $t" "$(tail -n 1 "$log" | cut -c1-80)"
        else record FAIL "shell $t" "exit status $status"; [ ! -f "$log" ] || show "$log"; fi
        rm -f "$logs/shell-$(label "$t").status" "$logs/tree-shell_$(label "$t").tar"
    done
}

part_ctest() {
    if ! docker_ready; then record FAIL ctest 'Docker is not available'; return; fi
    tag=$(image qt) || { record FAIL ctest "image build failed ($logs/image-qt.log)"; show "$logs/image-qt.log"; return; }
    make_snapshot
    out=$logs/ctest
    rm -rf "$out"; mkdir -p "$out"
    copy=$(snapshot_for ctest) || { record FAIL ctest 'could not make its copy of the files'; return; }
    screens=yes; steps='build ctest screens gateway-probe codegen-runtime'
    if left_out ctest:screens; then screens=; steps='build gateway-probe codegen-runtime'; fi
    # One container: build, ctest, the QML pack tests two files at once, then the gateway suite
    # against the probe just built, three files at once: they mostly wait. No more than that, and
    # not the two together: some of these measure hundredths of a second, and on a busy machine
    # some of them failed (2026-12-25). Each step leaves its log and exit status in $out.
    # shellcheck disable=SC2016
    docker run --rm -i --network none -v "$out":/out "$tag" sh -uc '
        screens=$1
        mkdir /src && tar -x -C /src || exit 1
        step() { name=$1; shift; "$@" > "/out/$name.log" 2>&1; echo $? > "/out/$name.status"; }
        build() {
            if [ -n "$screens" ]; then
                cmake -S /src/runtime -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release -DSURFACE_SIMULATOR=ON && cmake --build /b
            else
                cmake -S /src/runtime -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release && cmake --build /b --target transport-probe protocol-frames-check
            fi && /usr/lib/qt6/bin/qmake -query QT_VERSION
        }
        tests() {
            # The QML pack tests exist only when the simulator and QuickTest were found. They are the next step.
            ctest --test-dir /b -N | grep -q "surface-packs" || { echo "surface-packs is not registered: no QML pack tests"; return 1; }
            QT_QPA_PLATFORM=offscreen ctest --test-dir /b --output-on-failure -j 2 -E "^surface-packs\$"
        }
        packs() {
            # surface-packs, one tst_*.qml to a process: what one process does with them in turn.
            find /src/runtime/tests -name "tst_*.qml" | sort > /tmp/files
            [ -s /tmp/files ] || { echo "no tst_*.qml"; return 1; }
            xargs -n 1 -P 2 sh -c "QT_QPA_PLATFORM=offscreen /b/surface-pack-tests -input \"\$1\" > /tmp/\$(basename \"\$1\").log 2>&1; echo \$? > /tmp/\$(basename \"\$1\").status" sh < /tmp/files
            bad=0
            while IFS= read -r f; do
                f=/tmp/$(basename "$f"); cat "$f.log"
                if [ "$(cat "$f.status")" != 0 ] || ! grep -q "^Totals: [1-9][0-9]* passed, 0 failed" "$f.log"; then echo "FAILED: $f"; bad=1; fi
            done < /tmp/files
            awk "/^Totals:/ { p += \$2; f += \$4; s += \$6 } END { print p \" passed, \" f \" failed, \" s \" skipped\" }" /tmp/tst_*.log
            return $bad
        }
        step build build
        [ "$(cat /out/build.status)" = 0 ] || exit 0
        if [ -n "$screens" ]; then step ctest tests; step screens packs; fi
        step gateway-probe env RUPERT_PROBE=/b/transport-probe python3 -B /src/tools/checks/side_by_side.py --at-once 3 /src/gateway
        # The protocol schemas against the frame checks this runtime build made (the
        # python part skips this test where no Qt is found).
        step codegen-runtime sh -c "cd /src && RUPERT_FRAMES_CHECK=/b/protocol-frames-check python3 -B -m unittest discover -s tools/codegen/tests -p test_runtime_equivalence.py"
    ' sh "$screens" < "$copy" > "$out/container.log" 2>&1
    rm -f "$copy"
    for step in $steps; do
        log=$out/$step.log
        if [ ! -f "$out/$step.status" ]; then
            record FAIL "ctest $step" 'did not run'
            if [ -f "$log" ]; then show "$log"; else show "$out/container.log"; fi
            continue
        fi
        case $step in
            build) detail="Qt $(tail -n 1 "$log")" ;;
            ctest) detail=$(grep -E 'tests passed|tests failed' "$log" | tail -n 1) ;;
            screens) detail="QML pack tests: $(tail -n 1 "$log")" ;;
            gateway-probe) detail="$(unittest_counts "$log"), RUPERT_PROBE set" ;;
            codegen-runtime) detail="$(unittest_counts "$log"), this build's protocol-frames-check" ;;
        esac
        if [ "$(cat "$out/$step.status")" = 0 ]; then record PASS "ctest $step" "$detail"
        else record FAIL "ctest $step" "$detail"; if [ "$step" = gateway-probe ]; then show_files "$log"; else show "$log"; fi; fi
    done
}

part_ha() {
    if ! docker_ready; then record FAIL ha 'Docker is not available'; return; fi
    log=$logs/ha-image.log
    if ! docker image inspect "$ha_image" >/dev/null 2>&1; then
        docker pull -q "$ha_image" > "$log" 2>&1 || { record FAIL ha "cannot pull $ha_image"; show "$log"; return; }
    fi
    make_snapshot
    copy=$(snapshot_for ha) || { record FAIL ha 'could not make its copy of the files'; return; }
    for dir in $(py_tests | while IFS= read -r f; do if mentions_ha "$f"; then dirname "$f"; fi; done | sort -u); do
        files=
        for f in $(in_dir "$dir"); do mentions_ha "$f" && files="$files $f"; done
        log=$logs/ha-$(label "$dir").log
        # shellcheck disable=SC2046,SC2086
        if docker run --rm -i --network none --entrypoint sh "$ha_image" -euc 'mkdir /src && tar -x -C /src && cd "/src/$1" && shift && exec python3 -B -m unittest "$@"' sh "$dir" $(modules $files) < "$copy" > "$log" 2>&1; then
            record PASS "ha $dir" "$(unittest_counts "$log")"
        else
            record FAIL "ha $dir" "$(unittest_counts "$log")"; show "$log"
        fi
    done
    rm -f "$copy"
}

part_checks() {
    log=$logs/checks-codegen.log
    if "$python" tools/codegen/generate.py --check > "$log" 2>&1; then record PASS 'checks codegen' 'tools/codegen/generate.py --check'
    else record FAIL 'checks codegen' 'generated protocol files are stale: tools/codegen/generate.py'; show "$log"; fi
    log=$logs/checks-inventory.log
    if "$python" provisioning/inventory.py --check > "$log" 2>&1; then record PASS 'checks inventory' 'provisioning/inventory.py --check'
    else record FAIL 'checks inventory' "$(grep -c PROBLEM "$log") problems"; grep PROBLEM "$log" | sed 's/^/    | /'; fi
    log=$logs/checks-whitespace.log
    if git diff --check HEAD > "$log" 2>&1; then record PASS 'checks whitespace' 'git diff --check HEAD'
    else record FAIL 'checks whitespace' 'git diff --check HEAD'; show "$log"; fi
    # Home-network addresses, MACs, serials, keys, home paths, private file names, and the
    # private terms list when this machine has one. Values are masked in the log.
    log=$logs/checks-references.log
    if "$python" tools/checks/references.py > "$log" 2>&1; then record PASS 'checks references' "$(tail -n 1 "$log")"
    else record FAIL 'checks references' 'a file points to one that is not there'; sed 's/^/    | /' "$log"; fi
    log=$logs/checks-private-data.log
    if "$python" tools/checks/private-data.py > "$log" 2>&1; then record PASS 'checks private-data' "$(tail -n 1 "$log" | cut -c1-70)"
    else record FAIL 'checks private-data' "$(grep -c -v '^[0-9]* files' "$log") findings (values masked)"; grep -v '^[0-9]* files' "$log" | sed 's/^/    | /'; fi
}

for part in $parts; do
    echo "== $part"
    "part_$part"
done
echo
echo "== summary ($summary)"
cat "$summary"
if [ "$failed" = 0 ]; then echo 'all passed'; else echo 'FAILED'; fi
exit "$failed"
