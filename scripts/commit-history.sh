#!/usr/bin/env bash
#
# One-time history reconstruction for phase 1a.
#
# The work was completed and verified before this script existed, so these
# commits are grouped by concern, not replayed chronologically. Each commit is
# one coherent unit; full verification (typecheck + 97 tests) was run against
# the final tree.
#
# Usage:
#   bash scripts/commit-history.sh --dry-run   # show the grouping
#   bash scripts/commit-history.sh             # create the commits
#
set -euo pipefail
cd "$(dirname "$0")/.."

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

git rev-parse --git-dir >/dev/null 2>&1 || {
  echo "not a git repository" >&2
  exit 1
}

if ! git config user.email >/dev/null 2>&1; then
  echo "git user.email is not configured; set it before running this script" >&2
  exit 1
fi

commit() {
  local message="$1"
  shift
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "── ${message}"
    printf '   %s\n' "$@"
    return 0
  fi
  git add -- "$@"
  git commit -q -m "${message}"
  echo "committed: ${message}"
}

commit "docs: establish platform context and S1 specification (email phase 1a)" \
  README.md context systems docs/adr docs/plans docs/working-agreements.md

commit "chore: Node 24 + local PostgreSQL toolchain" \
  package.json package-lock.json tsconfig.json .env.example docker-compose.yml \
  scripts/init-test-db.sql .gitignore

commit "feat(db): forward-only migrations and database access layer" \
  migrations src/platform/state scripts/migrate.ts

commit "feat(platform): configuration, tenancy, audit, and deterministic helpers" \
  src/platform/config.ts src/platform/__tests__ src/platform/tenancy src/shared

commit "feat(email): inbound adapter (IMAP + fixtures) and SMTP sender" \
  src/platform/adapters/email fixtures/email

commit "feat(orchestration): durable runs, retry policy, and HITL queue" \
  src/platform/orchestration src/platform/hitl

commit "feat(s1): deterministic domain rules" \
  src/systems/s1-maintenance/domain src/systems/s1-maintenance/prompts \
  src/systems/s1-maintenance/services

commit "feat(s1): email ingest and request-to-resolution pipeline" \
  src/systems/s1-maintenance/steps src/systems/s1-maintenance/state \
  src/systems/s1-maintenance/__tests__ src/platform/llm

commit "feat(http): internal coordinator queue" \
  src/platform/http src/systems/s1-maintenance/http

commit "feat(obs): structured logs, KPI queries, and alerts" \
  src/platform/observability

commit "chore(scripts): worker, poller, server, seed, demo, evaluation" \
  scripts fixtures/golden

commit "docs: operations runbook and implementation report" \
  docs/runbooks docs/reports

if [[ "$DRY_RUN" -eq 0 ]]; then
  echo
  git log --oneline
  echo
  git status --short
fi
