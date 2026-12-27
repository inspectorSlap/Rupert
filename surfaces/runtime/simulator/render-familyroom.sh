#!/bin/sh
# Kept for the evidence READMEs and habits that name it: runtime/simulator/render.sh familyroom.
# Usage: render-familyroom.sh <path to surface-simulator> <output directory> [scale]
exec sh "$(dirname "$0")/render.sh" familyroom "$@"
