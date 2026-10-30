#!/usr/bin/env bash
#
# Commit batch 2: operator identity, enforceable data promises, worker heartbeat.
#
# Same honesty note as the first batch: the work was finished and verified
# before this script existed, so these are grouped by concern rather than
# replayed chronologically. `npm run verify` was run against the final tree.
#
# Usage:
#   bash scripts/commit-history-hardening.sh --dry-run
#   bash scripts/commit-history-hardening.sh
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

commit "test(platform): cover configuration validation" \
  src/platform/__tests__

commit "fix(scripts): include platform tests in history grouping" \
  scripts/commit-history.sh

commit "chore: verification shortcut and operator commands" \
  package.json

commit "feat(auth): per-operator tokens and per-token rate limiting" \
  migrations/006_platform_security_data.sql \
  src/platform/http/auth.ts \
  src/platform/http/server.ts \
  src/platform/http/__tests__/auth.test.ts \
  src/systems/s1-maintenance/http/routes.ts \
  src/systems/s1-maintenance/__tests__/http.test.ts \
  src/platform/state/__tests__/test-db.ts \
  scripts/create-token.ts

commit "feat(data): enforceable retention and tenant erasure" \
  src/platform/state/retention.ts \
  src/platform/state/erasure.ts \
  src/platform/state/__tests__/retention.test.ts \
  src/platform/state/__tests__/erasure.test.ts \
  src/platform/config.ts \
  scripts/retention.ts \
  scripts/erase-tenant.ts \
  .env.example

commit "feat(obs): worker heartbeat and stale-worker alert" \
  src/platform/orchestration/heartbeat.ts \
  src/platform/orchestration/worker.ts \
  src/platform/observability/metrics.ts \
  src/platform/observability/__tests__/metrics.test.ts

commit "docs: English entry points and reconciled repository status" \
  docs/README.md \
  docs/architecture-overview.md \
  docs/decisions-summary.md \
  systems/s1-maintenance/README.md \
  context/design.md \
  context/prd.md \
  systems/s1-maintenance/context/prd.md \
  docs/working-agreements.md \
  README.md

commit "docs: record tokens, retention, erasure, and heartbeat" \
  context/schema.md \
  docs/runbooks/s1-email-operations.md \
  docs/reports/s1-hardening-identitas-data-heartbeat.md \
  docs/plans/s1-hardening-to-pilot.md

if [[ "$DRY_RUN" -eq 0 ]]; then
  echo
  git log --oneline | head -8
  echo
  git status --short
fi
