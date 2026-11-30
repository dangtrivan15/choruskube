#!/bin/bash
# Runs the repo-session runner's node tests; explicit file list so Node 22 and 25 behave alike.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node --test "$DIR"/repo-session/*.test.mjs
