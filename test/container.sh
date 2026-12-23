#!/bin/sh
# Run the integration suite inside test/Dockerfile. The repo is bind-mounted,
# so node_modules/, out/ and the .vscode-test/ download cache persist between
# runs exactly as they do for a host run. VSCODE_VERSION and CI pass through.
set -eu

cd "$(dirname "$0")/.."
image=dtach-sessions-test

docker build -q -t "$image" test >/dev/null

# Run as the invoking user: files written into the mount stay theirs, and
# Electron refuses to start as root without --no-sandbox. --init reaps the
# dtach processes the suite kills; Chromium needs more /dev/shm than the
# 64 MB default.
exec docker run --rm --init --shm-size=1g \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/home \
  -e VSCODE_VERSION="${VSCODE_VERSION:-stable}" \
  ${CI:+-e CI} \
  -v "$PWD:/repo" \
  "$image" \
  sh -c 'mkdir -p "$HOME" && npm ci --no-audit --no-fund && xvfb-run -a npm test'
