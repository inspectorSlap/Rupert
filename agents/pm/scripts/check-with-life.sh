#!/bin/sh
# Runs PM, Life and both Exchanges together on emulators. Build all four and rupert-life-compute:local first.
set -eu
cd "$(dirname "$0")/.."
container=$(docker run --rm -d -p 127.0.0.1::9050 ghcr.io/goccy/bigquery-emulator@sha256:f4e428d265a93dc5ce36c294e1c584c7c9b384117d47ab8ddbb63d8d50b7f393 --project=demo-work --dataset=reports)
trap 'docker stop "$container" >/dev/null' EXIT
export RUPERT_BQ_EMULATOR="http://$(docker port "$container" 9050)"
RUPERT_PM_PROFILE=pm-profile.example.json node scripts/render-installation.cjs
firebase emulators:exec --config firebase.cross-test.json --only firestore --project demo-exchange 'node --test functions/test/cross/life-requests.cjs'
