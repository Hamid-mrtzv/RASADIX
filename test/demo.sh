#!/bin/sh
# Shows the pages with replayed problems. Needs no network and keeps nothing.
set -eu
cd "$(dirname "$0")/.."
. test/postgres.sh
node dist/test/demo.js
