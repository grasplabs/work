#!/usr/bin/env bash
# Prints the name of every secret in the account's Secrets Store
# ($SECRETS_STORE_ID), comma-separated, for scripts/deploy/cf-deploy.ts's
# STORED_SECRETS: page after page, as one holds at most 100, so a secret
# past the first hundred is never left unbound.
set -euo pipefail
names='[]'
page=1
while :; do
  batch=$(cf secrets-store secrets list --store-id "$SECRETS_STORE_ID" --per-page 100 --page "$page" | jq -c '[.[].name]')
  names=$(jq -c --argjson batch "$batch" '. + $batch' <<< "$names")
  if [ "$(jq length <<< "$batch")" -lt 100 ]; then
    break
  fi
  page=$((page + 1))
done
jq -r 'join(",")' <<< "$names"
