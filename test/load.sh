#!/bin/sh
# Sends load, then breaks the database and the app. Uses only throwaway data.
# The full run of the spec: LOAD_SECONDS=600 OUTAGE_SECONDS=120 pnpm load
set -eu
cd "$(dirname "$0")/.."
# A fixed port and a real disk: the database must come back with its data.
export POSTGRES_PORT=${POSTGRES_PORT:-3196} POSTGRES_KEEPS=1
. test/postgres.sh
export LOAD_CONTAINER="$container"
node dist/test/load.js
