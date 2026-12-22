#!/bin/sh
# Runs the database tests against a throwaway PostgreSQL.
set -eu
cd "$(dirname "$0")/.."
. test/postgres.sh
node --test --test-concurrency=1 "dist/test/db/*.test.js"
