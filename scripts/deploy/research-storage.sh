#!/usr/bin/env bash
# Run from the repository root with the platform account selected. The
# recording store has no public domain. The interview alarm owns earlier
# expiry and withdrawal. Bound even an orphan left by a failed cleanup,
# and abort a multipart upload left unfinished after 7 days.
set -euo pipefail
bucket=$(node scripts/deploy/platform-names.ts "$STAGE" researchAudioBucket)
found=$(cf r2 buckets list --cf-r2-jurisdiction eu --name-contains "$bucket" | jq -r --arg bucket "$bucket" '[.. | objects | select(.name? == $bucket)] | length')
if [ "$found" -eq 0 ]; then
  cf r2 buckets create --name "$bucket" --cf-r2-jurisdiction eu > /dev/null
fi
cf r2 buckets lifecycle update "$bucket" --cf-r2-jurisdiction eu --force --rules '[{"id":"expire-research-recordings","enabled":true,"conditions":{"prefix":""},"deleteObjectsTransition":{"condition":{"type":"Age","maxAge":157680000}}},{"id":"abort-incomplete-uploads","enabled":true,"conditions":{"prefix":""},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}]' > /dev/null
