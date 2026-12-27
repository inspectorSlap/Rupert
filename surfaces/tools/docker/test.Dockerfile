# The image the gateway's shell installer tests and the Home Assistant component tests run in:
# Home Assistant 2026.12.0, pinned by digest. It gives the tests busybox sh, python3 and Home Assistant
# itself for test_rupert_cync_groups.py. Used by tools/ops/run-shell-tests.sh, which runs each
# test with no network and the repository mounted read-only.
FROM ghcr.io/home-assistant/home-assistant:2026.12.0@sha256:c9919da0a62f34530d1c640e15c4ec145e86360e22c30d6c55fb59304824f6b6
ENTRYPOINT []
WORKDIR /src
CMD ["sh"]
