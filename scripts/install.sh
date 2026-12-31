#!/bin/bash
# Builds Easyfix and runs it as a service. Run this inside the main Sprite. Its name has to start with "easyfix".
set -euo pipefail
cd "$(dirname "$0")/.."
command -v pnpm >/dev/null || npm install --global --silent pnpm@10
pnpm install --frozen-lockfile --silent
pnpm build
mkdir -p "$HOME/easyfix/data" && chmod 700 "$HOME/easyfix/data"
if [ ! -f "$HOME/easyfix/data/.env" ]; then
  (umask 077; sed "s/^EASYFIX_CODE=$/EASYFIX_CODE=$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')/" .env.example > "$HOME/easyfix/data/.env")
fi
cp dist/easyfix.mjs "$HOME/easyfix/easyfix.mjs"
echo "Testing the connectors..."
node "$HOME/easyfix/easyfix.mjs" --doctor || true
scripts/service.sh
echo "Settings, including your access code: $HOME/easyfix/data/.env"
grep -q "^EASYFIX_SPRITES_TOKEN=." "$HOME/easyfix/data/.env" || echo "No Sprites token yet, so each job runs inside this Sprite instead of its own. See README."
