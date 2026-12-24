#!/usr/bin/env bash
# Prints the newest commit of main staging was given, or $GITHUB_SHA when
# nothing newer was: only then may its push deploy or publish. By GitHub's
# deployments, one for each job that ran in the staging environment,
# whatever became of it. Fails when it can't tell.
set -euo pipefail
main=$(gh api "repos/$GITHUB_REPOSITORY/commits?sha=main&per_page=100" --jq '[.[].sha]')
given=$(gh api "repos/$GITHUB_REPOSITORY/deployments?environment=staging&per_page=100" --jq '[.[].sha]')
jq -enr --argjson main "$main" --argjson given "$given" 'first($main[] | select(IN(env.GITHUB_SHA, $given[])))'
