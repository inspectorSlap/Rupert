#!/bin/sh
# Retired 2026-12-10. This was the first bedroom UI install (2026-12-06): it put the runtime and
# bedroom-session.sh, a fixed session with no unit manifest and no held screen orientation, over
# /opt/rupert-surface/session.sh. Run today it would replace the session that holds the panel's
# orientation and reads the unit manifest
# with that static one, on whichever tablet it was given. It refuses, changes nothing, and names
# the installer to use instead.
#
# A new runtime (and the session that goes with it) on any tablet: upgrade-runtime.sh, sent with
#   tools/ops/make-stdin-installer.py BUNDLE --upgrader runtime --label REV | tools/ops/tablet-ssh UNIT
# which backs up what it replaces and arms a reboot-proof rollback (docs/deployment.md).
# Tests: test_install_bedroom_pack.sh.
echo 'install-bedroom-pack.sh is retired: it would install a static session over the one that holds the screen orientation and reads the unit manifest.' >&2
echo 'Nothing was changed. Use upgrade-runtime.sh (tools/ops/make-stdin-installer.py BUNDLE --upgrader runtime --label REV); see docs/deployment.md.' >&2
exit 2
