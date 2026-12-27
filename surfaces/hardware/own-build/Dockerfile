# The Linux machine an SM-T380 or SM-T385 image is built in (hardware/own-build/build.sh).
# The same base image the project's own build used (hardware/sm-t385/build/first-image/manifest.json),
# and pmbootstrap 3.13.1: 3.13.0, which that build used, can't read Alpine 3.25's list of packages.
# A build from saved packages doesn't use this file. It has the December machine itself.
FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
# The package list is the one that build machine had.
RUN apk add --no-cache bash ca-certificates coreutils e2fsprogs git multipath-tools musl-utils openssl patch procps \
        python3 sudo tar util-linux xz zstd
RUN git clone --quiet https://gitlab.nura.eco/nura/pmbootstrap.git /opt/pmbootstrap \
 && git -C /opt/pmbootstrap checkout --quiet --detach 1766d7e3661764f159cc9d9dc01f9ea8747582e0 \
 && ln -s /opt/pmbootstrap/pmbootstrap.py /usr/local/bin/pmbootstrap
CMD ["sleep", "infinity"]
