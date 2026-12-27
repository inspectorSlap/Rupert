#!/bin/sh
# rupert-provision: sample-panel
# Is the sample's panel already on this tablet? Reads only.
if [ -e /opt/rupert-surface/rupert-surface ] && [ -e /etc/rupert-surface/client.json ]; then echo panel=on; else echo panel=off; fi
