#!/bin/sh
# Runs the database tests against a throwaway PostgreSQL: all, or the named files.
set -eu
cd "$(dirname "$0")/.."
. test/postgres.sh
[ $# -gt 0 ] || set -- "dist/test/db/*.test.js"
node --test --test-concurrency=1 --test-timeout=60000 "$@"
