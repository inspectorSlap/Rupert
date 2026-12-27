#!/bin/sh
set -eu
container=$(docker run --rm -d -p 127.0.0.1::9050 ghcr.io/goccy/bigquery-emulator@sha256:f4e428d265a93dc5ce36c294e1c584c7c9b384117d47ab8ddbb63d8d50b7f393 --project=demo-work --dataset=reports)
trap 'docker stop "$container" >/dev/null' EXIT
export RUPERT_BQ_EMULATOR="http://$(docker port "$container" 9050)"
curl -s -o /dev/null --retry 40 --retry-delay 1 --retry-all-errors --max-time 60 "$RUPERT_BQ_EMULATOR/bigquery/v2/projects/demo-work/datasets"
firebase emulators:exec --only firestore --project demo-rupert-local 'node --test agents/life/test/pm-emulator.cjs agents/life/test/transient-lens.cjs'
