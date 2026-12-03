#!/usr/bin/env bash
set -euo pipefail

REPO="${REPO:-}"
APPLY_REPO_SETTINGS="${APPLY_REPO_SETTINGS:-false}"
APPLY_BRANCH_PROTECTION="${APPLY_BRANCH_PROTECTION:-false}"

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI is required. Install it first." >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "gh is not authenticated. Run: gh auth login" >&2
  exit 1
fi

if [ -z "$REPO" ]; then
  REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
fi

echo "Configuring repository: $REPO"

create_label() {
  local name="$1"
  local color="$2"
  local description="$3"
  gh label create "$name" \
    --color "$color" \
    --description "$description" \
    --repo "$REPO" \
    --force >/dev/null
}

create_milestone() {
  local title="$1"
  local description="$2"
  if gh api "repos/$REPO/milestones?state=all&per_page=100" \
    --jq '.[].title' | grep -Fxq "$title"; then
    echo "  milestone exists: $title"
  else
    gh api -X POST "repos/$REPO/milestones" \
      -f title="$title" \
      -f description="$description" \
      -f state="open" >/dev/null
    echo "  milestone created: $title"
  fi
}

echo "Creating labels..."
create_label "type/feat" "1D76DB" "New capability"
create_label "type/fix" "D73A4A" "Bug fix"
create_label "type/chore" "FBCA04" "Maintenance, dependencies, cleanup"
create_label "type/docs" "0075CA" "Documentation"
create_label "type/test" "5319E7" "Tests only"
create_label "type/bench" "0E8A16" "Benchmark implementation or results"
create_label "type/security" "B60205" "Security fix or hardening"

create_label "area/api" "C5DEF5" "HTTP handlers, routing, validation"
create_label "area/auth" "C5DEF5" "Authentication, sessions, RBAC"
create_label "area/catalog" "C5DEF5" "Products, categories, media"
create_label "area/orders" "C5DEF5" "Cart, checkout, payments, stock"
create_label "area/infra" "C5DEF5" "Docker, Compose, server, Caddy"
create_label "area/bench" "C5DEF5" "Benchmark apps, k6, results"
create_label "area/ci" "C5DEF5" "GitHub Actions, tooling, release"
create_label "area/docs" "C5DEF5" "Documentation and ADRs"

create_label "priority/p0" "B60205" "Blocks the milestone or production"
create_label "priority/p1" "D93F0B" "Required for the milestone"
create_label "priority/p2" "FBCA04" "Nice to have; can be deferred"

create_label "size/s" "C2E0C6" "Up to 2 hours"
create_label "size/m" "FEF2C0" "Up to 1 working day"
create_label "size/l" "F9D0C4" "Up to 2 working days"

create_label "status/blocked" "B60205" "Cannot proceed; blocker must be written"
create_label "status/needs-info" "D4C5F9" "Missing information; do not start"

echo "Creating milestones..."
create_milestone "M0 Contract & reset" "API contract, ERD, benchmark protocol, ADRs, repo reset"
create_milestone "M1 Infra & schema" "Monorepo skeleton, Docker Compose, Drizzle schema, seed"
create_milestone "M2 Auth & platform" "Config, errors, logging, rate limit, JWT, RBAC, OpenAPI"
create_milestone "M3 Catalog & media" "Products, categories, cache, MinIO presigned upload"
create_milestone "M4 Commerce core" "Cart, coupons, checkout, Stripe, webhook idempotency, outbox"
create_milestone "M5 Async & observability" "BullMQ, cron, email, Pino, metrics, basic Grafana"
create_milestone "M6 Test & CI" "Unit/integration/contract tests, coverage, GitHub Actions"
create_milestone "M7 Benchmark" "FastAPI, Axum, shared contract, k6, results, analysis"
create_milestone "M8 Docs & deploy" "README, article draft, VPS, Caddy, backup, release"

if [ "$APPLY_REPO_SETTINGS" = "true" ]; then
  echo "Applying repository settings..."
  gh api -X PATCH "repos/$REPO" \
    -F has_issues=true \
    -F has_projects=true \
    -F has_discussions=true \
    -F allow_squash_merge=true \
    -F allow_merge_commit=false \
    -F allow_rebase_merge=false \
    -F delete_branch_on_merge=true \
    -F allow_auto_merge=true >/dev/null
  echo "  repository settings updated"
else
  echo "Skipping repository settings. Set APPLY_REPO_SETTINGS=true to apply."
fi

if [ "$APPLY_BRANCH_PROTECTION" = "true" ]; then
  echo "Applying main branch ruleset..."
  existing_id="$(gh api "repos/$REPO/rulesets" \
    --jq '.[] | select(.name == "main protection") | .id' | head -n1)"

  payload="$(cat <<'JSON'
{
  "name": "main protection",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "CI required" }
        ]
      }
    }
  ]
}
JSON
)"

  if [ -n "$existing_id" ]; then
    printf '%s\n' "$payload" | gh api -X PUT "repos/$REPO/rulesets/$existing_id" --input - >/dev/null
    echo "  ruleset updated: main protection"
  else
    printf '%s\n' "$payload" | gh api -X POST "repos/$REPO/rulesets" --input - >/dev/null
    echo "  ruleset created: main protection"
  fi
else
  echo "Skipping branch protection. Set APPLY_BRANCH_PROTECTION=true after CI is on main."
fi

cat <<'EOF'

Manual steps that require repository admin or project scope:

1. Create a Project v2 named "niche-ecommerce-rest-api".
2. Add fields: Status, Milestone, Area, Size, Priority.
3. Enable the built-in workflows described in docs/02-ISSUES.md.
4. Enable secret scanning, push protection, Dependabot alerts, and private
   vulnerability reporting in repository settings.
5. Create the production Environment and add secrets VPS_HOST, VPS_USER,
   VPS_SSH_KEY, VPS_KNOWN_HOSTS, plus the variable DOMAIN.

EOF

echo "Bootstrap complete."
