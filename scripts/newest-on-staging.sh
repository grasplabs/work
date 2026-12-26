#!/usr/bin/env bash
# Prints the newest commit of main staging was given, or $GITHUB_SHA when
# nothing newer was: only then may its push deploy or publish. By GitHub's
# deployments, one for each job that ran in the staging environment,
# whatever became of it. Fails when it can't tell.
set -euo pipefail
: "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
main=$(gh api "repos/$GITHUB_REPOSITORY/commits?sha=main&per_page=100" --jq '[.[].sha]')
index=$(jq -enr --argjson main "$main" '$main | index(env.GITHUB_SHA) // error("commit not among main'\''s newest 100")')
if [ "$index" -eq 0 ]; then
  printf '%s\n' "$GITHUB_SHA"
  exit 0
fi
newer=$(jq -cn --argjson main "$main" --argjson index "$index" '$main[:$index]')
given=$(gh api "repos/$GITHUB_REPOSITORY/deployments?environment=staging&per_page=100" --jq '[.[].sha]')
found=$(jq -nr --argjson newer "$newer" --argjson given "$given" 'first($newer[] | select(IN($given[]))) // empty')
if [ -n "$found" ]; then
  printf '%s\n' "$found"
  exit 0
fi
# A full page may have pushed a newer commit's deployment onto a later page
# (e.g. after many re-runs); ask GitHub directly for each newer commit.
if [ "$(jq -rn --argjson given "$given" '$given | length')" -ge 100 ]; then
  while IFS= read -r sha; do
    count=$(gh api "repos/$GITHUB_REPOSITORY/deployments?environment=staging&sha=$sha&per_page=1" --jq 'length')
    if [ "$count" -gt 0 ]; then
      printf '%s\n' "$sha"
      exit 0
    fi
  done < <(jq -rn --argjson newer "$newer" '$newer[]')
fi
printf '%s\n' "$GITHUB_SHA"
