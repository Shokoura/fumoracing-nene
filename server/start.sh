#!/bin/sh
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null || { echo "Node.js is not installed. Get it from https://nodejs.org and start this again."; exit 1; }
exec node server.mjs "$@"
