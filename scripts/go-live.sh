#!/bin/bash
# Gives Easyfix a Sprites token, so each job gets its own Sprite, and makes this Sprite's page public.
# Run this inside the main Sprite, after install.sh. What you paste isn't shown or sent anywhere but Fly.io.
set -euo pipefail
cd "$(dirname "$0")/.."
env="$HOME/easyfix/data/.env"
name="$(sprite-env info | node -p 'JSON.parse(require("fs").readFileSync(0)).name')"
read -rsp "Paste your Sprites token, then press Enter: " token; echo
[[ "$token" =~ ^[A-Za-z0-9_.,=+/|:\ -]+$ ]] || { echo "That doesn't look like a token."; exit 1; }
# The token goes through a file descriptor, so it never shows up in the list of running programs.
api() { curl -sS --fail-with-body -K <(printf 'header = "Authorization: Bearer %s"\n' "$token") -H 'Sprites-Api-Version: 2026-12-01' -H 'Content-Type: application/json' "$@"; }
url="$(api -X PUT "https://api.sprites.dev/v1/sprites/$name" -d '{"url_settings":{"auth":"public"}}' | node -p 'JSON.parse(require("fs").readFileSync(0)).url')" ||
  { echo "Fly.io refused that token. Nothing was changed."; exit 1; }
(umask 077; grep -v '^EASYFIX_SPRITES_TOKEN=' "$env" > "$env.new"; printf 'EASYFIX_SPRITES_TOKEN="%s"\n' "$token" >> "$env.new"; mv "$env.new" "$env")
scripts/service.sh > /dev/null
echo "Easyfix is live: $url"
echo "Access code: $(sed -n 's/^EASYFIX_CODE=//p' "$env")"
