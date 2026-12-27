#!/bin/sh
# Build the ARM64 (musl) runtime from one committed revision in a throwaway Alpine container,
# run the tests against that build, and assemble staging directories: tablet/ for
# upgrade-runtime.sh (and its old name upgrade-bedroom-runtime.sh), upgrade-bedroom-tv.sh,
# upgrade-bedroom-room.sh and set-unit.sh,
# with the surface-lib.sh they source and unit.py; gateway/ for
# install_tv_gateway.sh, install_light_groups_gateway.sh, install_light_room_gateway.sh,
# install_light_pacing_gateway.sh (the bedroom's migration installers, history:
# gateway/home-assistant/migrations) and refresh_gateway.sh (every module refresh_gateway.sh can
# replace or add is staged, or the build stops); cync-group/ for the Home Assistant light that
# addresses the lamps as one Cync group; cync/ for the session trace; unit/ for a new unit
# (install-unit.sh, and the SM-T380 image's surface stage), without the deployment's
# startup.json and ca.pem and never a credential or a room. Each installer takes only the files
# it names from its directory. Nothing here touches a tablet or the gateway, and the gateway's
# private tv.json is never part of a bundle.
#
# Tests (the bundle must test what it ships). Every suite is found, not
# listed. First, through tools/test-all.sh on this revision: the installer sandboxes (each
# test_*.sh in its own fresh container with no network) and the Home Assistant-side tests (in
# the Home Assistant image). Then in the build container: ctest on the device build, the QML
# pack tests from a simulator build, every runtime/appliance test, the whole gateway suite with
# RUPERT_PROBE set to this build's transport-probe, and the gateway/home-assistant tests that
# need no Home Assistant. Any failure stops the build before a bundle is assembled.
#
#   sh runtime/appliance/build-bundle.sh <revision> <empty output directory>
#
# The container sees only a `git archive` of the revision: no working tree, no credentials,
# no Docker socket. The tablet runs postmarketOS edge with Qt 6.12.0, so the build uses
# Alpine edge and stops if the Qt it finds is a different version.
#
# Alpine edge moves on. When its Qt is newer than the tablet's, name the tablet's Qt packages
# exactly and they are fetched by file name from the same repository and installed in place
# of the current ones; apk checks their signatures as for any package:
#
#   RUPERT_QT_PACKAGES="$(grep -E '^qt6-' <earlier bundle>/BUILD-PACKAGES.txt | tr '\n' ' ')" \
#     sh runtime/appliance/build-bundle.sh <revision> <empty output directory>
#
# The version check below still runs on what was installed.
set -eu
revision=${1:?revision required}
out=${2:?output directory required}
image=${RUPERT_BUILD_IMAGE:-alpine:edge}
qt=${RUPERT_QT_VERSION:-6.12.0}
qt_packages=${RUPERT_QT_PACKAGES:-}
case "$qt_packages" in *[!abcdefghijklmnopqrstuvwxyz0123456789._\ -]*) echo 'RUPERT_QT_PACKAGES: package names with versions, separated by spaces' >&2; exit 2 ;; esac
# This folder, whether it is a repository or a folder of one.
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
commit=$(git -C "$repo" rev-parse --verify "$revision^{commit}")
mkdir -p "$out"
test -z "$(ls -A "$out")" || { echo "output directory is not empty: $out" >&2; exit 1; }
out=$(cd "$out" && pwd)
# The installer sandboxes and the Home Assistant-side tests, on this revision, before the build.
host_logs=$(mktemp -d "${TMPDIR:-/tmp}/rupert-bundle-tests.XXXXXX")
# The room setup test takes ten minutes and concerns only adding or re-configuring a room, so it
# runs when the script or its test changed since it last passed here (the stamp in the Git
# directory), or when asked: RUPERT_TEST_ROOM_SETUP=1, always before a room is added.
room_test=gateway/test_install_room_instance.sh
room_now=$(git -C "$repo" rev-parse "$commit:./gateway/install_room_instance.sh" "$commit:./$room_test" | tr '\n' ' ')
room_stamp=$(cd "$repo" && cd "$(git rev-parse --git-common-dir)" && pwd)/rupert-room-setup-tested
skip=
if [ "${RUPERT_TEST_ROOM_SETUP:-}" != 1 ] && [ "$(cat "$room_stamp" 2>/dev/null)" = "$room_now" ]; then skip=$room_test; fi
if RUPERT_TEST_SKIP="$skip" RUPERT_TEST_REVISION="$commit" RUPERT_TEST_LOGS="$host_logs" sh "$repo/tools/test-all.sh" shell ha > "$host_logs/run.txt" 2>&1; then host=passed; else host=FAILED; fi
{ echo "== host-side, tools/test-all.sh shell ha: $host"; cat "$host_logs/SUMMARY.txt"; } | tee "$out/TESTS.txt"
if [ -n "$skip" ]; then echo "SKIPPED $skip: unchanged since it last passed (RUPERT_TEST_ROOM_SETUP=1 runs it)" | tee -a "$out/TESTS.txt"; fi
[ "$host" = passed ] || { tail -n 60 "$host_logs/run.txt" >&2; echo "a test suite failed: no bundle (logs: $host_logs)" >&2; exit 1; }
[ -n "$skip" ] || echo "$room_now" > "$room_stamp"
docker pull -q --platform linux/arm64 "$image" >/dev/null
digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$image")
# tar.umask: git archive makes files group-writable by default; the gateway refuses a
# configuration file others may write, so its tests need the modes a checkout has.
git -C "$repo" -c tar.umask=0022 archive "$commit" runtime protocol/schemas/generated protocol/home-data protocol/groceries gateway comms recipes hardware/sm-t385/fixes/local-gateway-mdns.sh | docker run -i --rm --platform linux/arm64 \
    -e COMMIT="$commit" -e QT="$qt" -e QT_PACKAGES="$qt_packages" -e IMAGE="$digest" -v "$out":/out "$image" sh -euc '
    if [ -n "$QT_PACKAGES" ]; then
        # The named Qt packages, by exact file name, from the repository this image uses.
        repository=$(grep -m1 "/community\$" /etc/apk/repositories)
        mkdir /qt
        for package in $QT_PACKAGES; do wget -q -O "/qt/$package.apk" "$repository/$(apk --print-arch)/$package.apk"; done
        apk add --no-cache -q build-base cmake samurai python3 openssl font-dejavu /qt/*.apk
    else
        apk add --no-cache -q build-base cmake samurai qt6-qtbase-dev qt6-qtdeclarative-dev python3 openssl font-dejavu
    fi
    found=$(/usr/lib/qt6/bin/qmake -query QT_VERSION)
    [ "$found" = "$QT" ] || { echo "container has Qt $found, the tablet has $QT" >&2; exit 1; }
    [ "$(uname -m)" = aarch64 ]
    mkdir /src && tar -x -C /src
    cmake -S /src/runtime -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null
    cmake --build /b >/dev/null
    # The QML pack tests need the fixture-backed simulator, which is never part of the device
    # build above: a second tree with it on builds only the pack test binary.
    cmake -S /src/runtime -B /s -G Ninja -DCMAKE_BUILD_TYPE=Release -DSURFACE_SIMULATOR=ON >/dev/null
    cmake --build /s --target surface-pack-tests >/dev/null
    export QT_QPA_PLATFORM=offscreen
    # Each suite runs to the end and is summarized in TESTS.txt, after the host-side suites.
    # Any failure is named there and stops the build before a bundle is assembled.
    failed=
    suite() {
        name=$1; shift
        if "$@" > "/tmp/$name.log" 2>&1; then result=passed; else result=FAILED; failed=1; fi
        echo "== $name: $result" | tee -a /out/TESTS.txt
        grep -E "^(FAIL|ERROR): |\*\*\*Failed|^FAIL!|^Ran [0-9]+ tests|tests passed|sandbox: OK" "/tmp/$name.log" | tee -a /out/TESTS.txt || true
        if [ "$result" = FAILED ]; then grep -v -e "^{" -e "Executing <Task" "/tmp/$name.log" | tail -n 40; fi
    }
    suite ctest ctest --test-dir /b --output-on-failure
    suite packs sh -c "ctest --test-dir /s -N | grep -q surface-packs && ctest --test-dir /s -R \"^surface-packs\$\" --output-on-failure"
    suite appliance sh -c "cd /src/runtime/appliance && python3 -B -m unittest discover -s . -p \"test_*.py\""
    suite gateway sh -c "cd /src/gateway && RUPERT_PROBE=/b/transport-probe python3 -B -m unittest discover -s . -p \"test_*.py\""
    # The gateway/home-assistant tests that import Home Assistant or pycync ran in its image.
    suite gateway-home-assistant sh -c "cd /src/gateway/home-assistant && python3 -B -m unittest \$(grep -L -E \"^[[:space:]]*(import|from)[[:space:]]+(homeassistant|pycync)([. ]|\$)\" test_*.py | sed \"s/[.]py\$//\")"
    [ -z "$failed" ] || { echo "a test suite failed: no bundle" >&2; exit 1; }
    mkdir /out/tablet /out/gateway /out/unit
    tablet_files="rupert-surface session.sh upgrade-runtime.sh upgrade-bedroom-runtime.sh upgrade-bedroom-tv.sh upgrade-bedroom-room.sh surface-lib.sh unit.py set-unit.sh power.py"
    cp /b/rupert-surface /out/tablet/
    for f in $tablet_files; do [ "$f" = rupert-surface ] || cp "/src/runtime/appliance/$f" /out/tablet/; done
    gateway_code="protocol_validators.py network.py display_cache.py rupertlife.py lighting.py room.py server.py tv.py tv_text.py tv_power.py tv-titles/launch-table.json tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py comms_client.py capabilities/comms.py home_data_topics.py home_data.py capabilities/home_data.py groceries_house.py groceries.py capabilities/groceries.py house.py capabilities/house.py capabilities/tv_titles.py light_groups.py doorbell_call.py light_actions.py light_trace.py room_lights.py saved_scenes.py doorbell.py capabilities/__init__.py capabilities/transport.py capabilities/lights.py capabilities/light_groups.py capabilities/room_lights.py capabilities/tv.py capabilities/rupertlife.py capabilities/doorbell.py capabilities/tv_text.py capabilities/scene_save.py capabilities/recipes.py"
    mkdir /out/gateway/capabilities /out/gateway/tv-titles
    gateway_code="$gateway_code $(cd /src/gateway && ls catalogue_*.py 2>/dev/null || true)"     # another source of titles, where there is one
    for f in $gateway_code; do cp "/src/gateway/$f" "/out/gateway/$f"; done
    cp /src/gateway/home-assistant/migrations/install_tv_gateway.sh /src/gateway/home-assistant/migrations/install_light_groups_gateway.sh /src/gateway/home-assistant/migrations/install_light_pacing_gateway.sh /src/gateway/home-assistant/migrations/install_light_room_gateway.sh /src/gateway/home-assistant/refresh_gateway.sh /src/gateway/examples/tv.example.json /out/gateway/
    # Every module refresh_gateway.sh may replace or add is in the bundle: a gateway deploy
    # never needs a file staged by hand.
    refreshed=$(sed -n "s/^known=.\(.*[.]py\).\$/\1/p" /src/gateway/home-assistant/refresh_gateway.sh)
    [ -n "$refreshed" ] || { echo "cannot read the module list of refresh_gateway.sh" >&2; exit 1; }
    for f in $refreshed; do [ -f "/out/gateway/$f" ] || { echo "refresh_gateway.sh takes $f, which this bundle does not stage" >&2; exit 1; }; done
    # A new unit: what install-unit.sh takes and the SM-T380 image stages, apart from the
    # deployment-specific startup.json and ca.pem. Never client.json or words.
    unit_files="rupert-surface session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml power.json rupert-surface-watchdog.service rupert-surface-power.service install-unit.sh accept-unit.sh local-gateway-mdns.sh"
    cp /b/rupert-surface /out/unit/
    for f in session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml power.json rupert-surface-watchdog.service rupert-surface-power.service install-unit.sh accept-unit.sh; do cp "/src/runtime/appliance/$f" /out/unit/; done
    cp /src/hardware/sm-t385/fixes/local-gateway-mdns.sh /out/unit/
    (cd /out/unit && sha256sum $unit_files > SHA256SUMS)
    # The Home Assistant side of the room entity. Its own tests need Home Assistant itself and
    # run in that image (gateway/home-assistant/test_rupert_cync_groups.py), not here.
    mkdir -p /out/cync-group/rupert_cync_groups
    for f in __init__.py light.py manifest.json; do cp "/src/gateway/home-assistant/custom_components/rupert_cync_groups/$f" /out/cync-group/rupert_cync_groups/; done
    cp /src/gateway/home-assistant/install_cync_group_light.sh /src/gateway/home-assistant/update_cync_group_light.sh /out/cync-group/
    (cd /out/cync-group && sha256sum rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json install_cync_group_light.sh update_cync_group_light.sh > SHA256SUMS)
    mkdir /out/cync
    cp /src/gateway/home-assistant/cync_session_trace.py /src/gateway/home-assistant/cync_trace_report.py /src/gateway/home-assistant/install_cync_session_trace.sh /out/cync/
    (cd /out/cync && sha256sum cync_session_trace.py cync_trace_report.py install_cync_session_trace.sh > SHA256SUMS)
    cp /b/surface-binding-tests /out/
    (cd /out/tablet && sha256sum $tablet_files > SHA256SUMS)
    (cd /out/gateway && sha256sum $gateway_code install_tv_gateway.sh install_light_groups_gateway.sh install_light_pacing_gateway.sh install_light_room_gateway.sh refresh_gateway.sh tv.example.json > SHA256SUMS)
    {
        echo "bundle: bedroom-controls (TV keys; room level, tone, scenes and power as one group command; optional lamp pacing; Cync group light; Cync session trace; every gateway module refresh_gateway.sh takes; new-unit stage)"
        echo "watchdog.py: in unit/ for a new unit; the upgrade installers in tablet/ do not replace it. power.py: upgrade-runtime.sh installs the one in tablet/ with the runtime"
        echo "unit/ lacks startup.json and ca.pem (deployment-specific): add them, and their lines in unit/SHA256SUMS, when staging"
        echo "source revision: $COMMIT"
        echo "architecture: $(uname -m), musl"
        echo "qt: $found$([ -z "$QT_PACKAGES" ] || echo " (packages named by RUPERT_QT_PACKAGES; see BUILD-PACKAGES.txt)")"
        echo "build image: $IMAGE"
        echo "build type: Release, not stripped, SURFACE_SIMULATOR=OFF (pack tests from a separate SURFACE_SIMULATOR=ON tree)"
    } > /out/MANIFEST.txt
    apk info -v 2>/dev/null | grep -E "^(qt6-|musl-|gcc-|g\+\+-|cmake-|samurai-|libstdc\+\+-|mesa-|openssl-|python3-[0-9])" | sort > /out/BUILD-PACKAGES.txt
    cd /out && sha256sum tablet/* gateway/*.* gateway/capabilities/* gateway/tv-titles/* unit/* cync/* cync-group/SHA256SUMS cync-group/*.sh cync-group/rupert_cync_groups/* surface-binding-tests MANIFEST.txt BUILD-PACKAGES.txt TESTS.txt > SHA256SUMS
'
(cd "$out" && shasum -a 256 -c SHA256SUMS >/dev/null)
echo "bundle: $out"
cat "$out/MANIFEST.txt"
