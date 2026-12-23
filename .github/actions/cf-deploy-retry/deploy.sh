#!/usr/bin/env bash
# cf prints API error codes as `[code: N]` in messages and `"code":N` in its
# JSON error line; both are matched.
set -uo pipefail
log="$(mktemp)"
if ! command -v node >/dev/null 2>&1; then
  echo "::error::node not found on PATH; cf's bin needs it."
  exit 1
fi
echo "deploy runtime: node=$(node --version) pnpm=$(pnpm --version 2>/dev/null) cf=$(pnpm exec cf --version 2>/dev/null | tail -1)"
n_startup=1; max_startup="${MAX_STARTUP_ATTEMPTS:-4}"; startup_delay="${STARTUP_BACKOFF_SECONDS:-15}"
n_rate=1; max_rate=5; rate_delay="${RATE_BACKOFF_SECONDS:-30}"
while true; do
  # --prebuilt: without it cf would build again, and without CLOUDFLARE_ENV
  # that build is the local Worker.
  if pnpm exec cf deploy --prebuilt 2>&1 | tee "$log"; then
    if grep -q 'Current Version ID:' "$log"; then
      exit 0
    fi
    echo "::error::cf exited 0 but printed no deploy confirmation (no 'Current Version ID'). The live Worker was NOT updated."
    exit 1
  fi
  if grep -qE 'exceeded startup limits|startup exceeded CPU time limit' "$log"; then
    if [ "$n_startup" -lt "$max_startup" ]; then
      echo "::warning::Startup validation failed (code 10021) on attempt $n_startup/$max_startup; retrying in ${startup_delay}s"
      sleep "$startup_delay"
      n_startup=$(( n_startup + 1 ))
      continue
    fi
    echo "::error::Worker failed Cloudflare startup validation (CPU time limit) after ${max_startup} attempts."
    exit 1
  fi
  if grep -qE '(\[code:[[:space:]]*|"code":[[:space:]]*)10021\b' "$log"; then
    echo "::error::Worker threw during startup evaluation (code 10021); not retrying."
    exit 1
  fi
  if grep -qE 'because of conflicts|active traffic split is unchanged' "$log"; then
    echo "::error::cf refused to replace remote changes or an active traffic split. The live Worker was NOT updated; see docs/RUNBOOK.md, 'What a failure means'."
    exit 1
  fi
  if ! grep -qE '(\[code:[[:space:]]*|"code":[[:space:]]*)971\b|[Tt]oo many requests|HTTP 429|"status":[[:space:]]*429\b' "$log"; then
    echo "::error::cf deploy failed with a non-rate-limit error; not retrying."
    exit 1
  fi
  if [ "$n_rate" -lt "$max_rate" ]; then
    echo "::warning::Cloudflare API rate limit (attempt $n_rate/$max_rate); backing off ${rate_delay}s"
    sleep "$rate_delay"; rate_delay=$(( rate_delay * 2 ))
    n_rate=$(( n_rate + 1 ))
    continue
  fi
  echo "::error::cf deploy still rate-limited after ${max_rate} attempts."
  exit 1
done
