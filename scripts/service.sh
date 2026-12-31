#!/bin/bash
# Starts ~/easyfix/easyfix.mjs as this Sprite's web service, or replaces the running one.
set -euo pipefail
node="$(command -v node)"
if sprite-env service --help >/dev/null 2>&1; then # Sprites 2
  # The changing value makes this a new definition, so new code is picked up.
  sprite-env service register http --port 8080 --protocol http --restart always \
    --env PORT=8080 --env EASYFIX_BUILD="$(date +%s)" -- "$node" "$HOME/easyfix/easyfix.mjs" "$HOME/easyfix/data"
else
  sprite-env services restart easyfix 2>/dev/null ||
    sprite-env services create easyfix --cmd "$node" --args "$HOME/easyfix/easyfix.mjs,$HOME/easyfix/data" --http-port 8080
fi
