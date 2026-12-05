#!/usr/bin/env bash
# Pin test for .github/workflows/release-source.yml
#
# Arms:
#   job name is Release source branch                job_name
#   pull_request into staging and main               trigger_branches
#   types include edited (base retarget)             trigger_types
#   BASE_REF / HEAD_REF / HEAD_REPO / THIS_REPO      env_vars
#   empty metadata refuses to pass                   empty_meta
#   staging only from develop, main only from staging  release_path
#   any other base refuses                           other_base
#   fork identity compared (HEAD_REPO vs THIS_REPO)  fork_check
#   branch compared (HEAD_REF vs expected)           branch_check
#   mismatch exits 1                                 fail_closed
#   runs-on ubuntu-latest                            runner
#   no YAML if: key (skipped required check = pass)  no_skip_if
#   no continue-on-error (failed step still green)   no_continue
#   the old main-from-develop gate is gone           old_gate
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf="$repo_root/.github/workflows/release-source.yml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$wf" ] || fail "job_name: missing: $wf"
grep -q '^    name: Release source branch$' "$wf" || fail "job_name: Release source branch missing"
grep -q '^  release-source:$' "$wf" || fail "job_name: job id release-source missing"
grep -q 'pull_request:' "$wf" || fail "trigger_branches: pull_request missing"
grep -q '^      - staging$' "$wf" || fail "trigger_branches: branches staging missing"
grep -q '^      - main$' "$wf" || fail "trigger_branches: branches main missing"
for t in opened synchronize reopened ready_for_review edited labeled unlabeled; do
  grep -q "^      - ${t}$" "$wf" || fail "trigger_types: ${t} missing"
done
grep -Fq 'BASE_REF: ${{ github.event.pull_request.base.ref }}' "$wf" || fail "env_vars: BASE_REF missing"
grep -Fq 'HEAD_REF: ${{ github.event.pull_request.head.ref }}' "$wf" || fail "env_vars: HEAD_REF missing"
grep -Fq 'HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}' "$wf" || fail "env_vars: HEAD_REPO missing"
grep -Fq 'THIS_REPO: ${{ github.repository }}' "$wf" || fail "env_vars: THIS_REPO missing"
grep -q 'Missing pull_request metadata' "$wf" || fail "empty_meta: refusal message missing"
grep -Fq 'z "$BASE_REF" ] || [ -z "$HEAD_REF" ] || [ -z "$HEAD_REPO" ] || [ -z "$THIS_REPO"' "$wf" || fail "empty_meta: empty checks must be OR-combined"
grep -Fq 'staging) EXPECTED="develop" ;;' "$wf" || fail "release_path: staging must expect develop"
grep -Fq 'main) EXPECTED="staging" ;;' "$wf" || fail "release_path: main must expect staging"
grep -q 'This gate covers PRs into staging and main only' "$wf" || fail "other_base: refusal message missing"
grep -Fq 'HEAD_REPO" != "$THIS_REPO"' "$wf" || fail "fork_check: HEAD_REPO vs THIS_REPO missing"
grep -Fq 'not a fork' "$wf" || fail "fork_check: fork error message missing"
grep -Fq 'HEAD_REF" != "$EXPECTED"' "$wf" || fail "branch_check: HEAD_REF vs EXPECTED missing"
grep -Fq 'must come from ${EXPECTED}' "$wf" || fail "branch_check: mismatch error message missing"
exits=$(grep -c 'exit 1' "$wf" || true)
[ "$exits" -ge 4 ] || fail "fail_closed: expected >=4 exit 1 paths, got ${exits}"
grep -Fq 'set -euo pipefail' "$wf" || fail "fail_closed: strict mode missing"
grep -q 'runs-on: ubuntu-latest' "$wf" || fail "runner: ubuntu-latest missing"
if grep -E '^[[:space:]]+if:' "$wf"; then
  fail "no_skip_if: YAML if: key would skip a required check"
fi
if grep -E '^[[:space:]]+continue-on-error:' "$wf"; then
  fail "no_continue: continue-on-error would keep a failed gate green"
fi
if [ -e "$repo_root/.github/workflows/main-from-develop.yml" ]; then
  fail "old_gate: main-from-develop.yml must be removed; main now comes from staging"
fi

echo "ok front-api release-source"
