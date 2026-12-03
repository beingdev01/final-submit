#!/usr/bin/env bash
# Build and migrate Final Submit in place, then check the running server.
#
#   ./deploy/deploy.sh
#
# This script never restarts anything (no sudo, no systemctl). After it
# succeeds, the operator restarts the app so it picks up the new build:
#   sudo systemctl restart final-submit
#
# IMPORTANT: before the systemd unit takes over for the first time, stop the
# M0 tmux copy (`tmux kill-session -t fs-server`), or :5090 stays busy and the
# unit will crash-loop on "port 5090 ... already in use".
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"   # system node is v20

say() { printf '\n== %s\n' "$*"; }

say "node $(node -v), npm $(npm -v)"
[[ "$(node -v)" == v24.* ]] || { echo "FATAL: need Node 24 (nvm v24.21.0)"; exit 1; }

say "git"
if [[ -z "$(git remote)" ]]; then
  echo "no git remote configured: skipping pull, deploying the local HEAD"
else
  git pull --ff-only || { echo "FATAL: git pull --ff-only failed"; exit 1; }
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "WARNING: working tree has uncommitted changes; the build SHA will end in -dirty"
fi
echo "HEAD $(git rev-parse --short=7 HEAD)"

say "npm ci"
npm ci

say "npm run build"
npm run build
built_sha="$(node -p 'require("./dist/build-info.json").sha')"

say "prisma migrate deploy"
npx prisma migrate deploy

say "healthz"
health="$(curl -fsS --max-time 5 localhost:5090/healthz)" || {
  echo "FATAL: localhost:5090/healthz did not answer 2xx. Is the server running? (sudo systemctl status final-submit)"
  exit 1
}
echo "$health"
running_sha="$(node -e 'console.log(JSON.parse(process.argv[1]).sha)' "$health")"
if [[ "$running_sha" != "$built_sha" ]]; then
  echo
  echo "Built $built_sha, but the running server is still on $running_sha."
  echo "Restart it to go live:  sudo systemctl restart final-submit"
else
  echo "Running server is on the new build $built_sha."
fi
