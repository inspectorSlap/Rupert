# Images for tools/test-all.sh. Nothing from the repository is copied in: every test run pipes
# a snapshot of the working tree into a fresh container started with --network none, so an
# image holds packages only. Build with no context (tools/test-all.sh does this):
#
#   docker build --target shell -t rupert-surfaces-test:shell - < tools/docker/test-all.Dockerfile
#   docker build --target qt    -t rupert-surfaces-test:qt    - < tools/docker/test-all.Dockerfile
#
# The tablet runs postmarketOS (Alpine) with Qt 6.12.0; Alpine 3.25 carries Qt 6.12.x. The
# release bundle is still built by runtime/appliance/build-bundle.sh, which checks the
# exact Qt version; these images are for tests only.
ARG ALPINE=alpine:3.25

# Shell installer tests: root, POSIX sh (busybox), python3 for the fake hosts, openssl for
# test certificates.
FROM ${ALPINE} AS shell
RUN apk add --no-cache python3 openssl

# The runtime's CMake build and ctest, offscreen, with the desktop simulator and pack tests.
FROM shell AS qt
RUN apk add --no-cache build-base cmake samurai qt6-qtbase-dev qt6-qtdeclarative-dev font-dejavu
