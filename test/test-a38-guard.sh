#!/usr/bin/env bash
# Pin test for the A38 guard workflow and its repository configuration.
#
# Arms:
#   guard workflow exists and is named dfx pr guard     workflow_name
#   action pin is a 40-hex SHA and matches the guide   action_pin
#   no checkout and no run step                         no_checkout_no_run
#   documented events and permissions                   events_permissions
#   pr event workflow: pull_request, no rights, no code pr_event
#   no workflow uses pull_request_target                no_pull_request_target
#   runner ubuntu-latest and job id guard              runner_job
#   manifest classifies test and excludes the guard    manifest
#   pr-guard enforces develop and leaves draft         pr_guard
#   contributing pointer names the config files        contributing
#   the standard document is not copied into this repo no_copy
#   every test/test-*.sh runs in CI, npm, A38, docs    suite_wiring
#   every declared arm has a fail labelled with it     arms_asserted
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf="$repo_root/.github/workflows/a38-guard.yml"
event_wf="$repo_root/.github/workflows/a38-pr-event.yml"
test_wf="$repo_root/.github/workflows/test.yml"
manifest="$repo_root/.github/a38.json"
guard_cfg="$repo_root/.github/pr-guard.json"
contrib="$repo_root/CONTRIBUTING.md"
review="$repo_root/REVIEW.md"
pkg="$repo_root/package.json"
sha="3528240c62d72e8f50f8ec5ddda0c4d213f0f04a"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$wf" ] || fail "workflow_name: missing a38-guard.yml"
grep -Fq 'name: dfx pr guard' "$wf" || fail "workflow_name: dfx pr guard missing"
grep -Fq "uses: DFXswiss/agent/.github/actions/a38-guard@${sha}" "$wf" || fail "action_pin: pinned action missing"
grep -Eq 'a38-guard@[0-9a-f]{40}$' "$wf" || fail "action_pin: uses ref is not a 40-hex SHA"
if grep -q 'actions/checkout' "$wf"; then
  fail "no_checkout_no_run: the guard must not check out the pull request"
fi
if grep -E '^[[:space:]]+run:' "$wf"; then
  fail "no_checkout_no_run: the guard must not have a run step"
fi
if grep -E '^[[:space:]]+if:' "$wf"; then
  fail "no_checkout_no_run: a YAML if: key would skip the guard"
fi
if grep -E '^  pull_request(_target)?:$' "$wf"; then
  fail "events_permissions: the guard listens to pull requests only through workflow_run"
fi
grep -Fq 'issue_comment:' "$wf" || fail "events_permissions: issue_comment missing"
grep -Fq 'types: [created, edited, deleted]' "$wf" || fail "events_permissions: issue_comment types missing"
grep -Fq "cron: '17,47 * * * *'" "$wf" || fail "events_permissions: schedule missing"
grep -Fq 'workflow_dispatch:' "$wf" || fail "events_permissions: workflow_dispatch missing"
if grep -Fq 'github.event.pull_request' "$wf"; then
  fail "events_permissions: the guard must not read github.event.pull_request; pull requests arrive through workflow_run"
fi
grep -Fq "github.event.workflow_run.head_sha || github.event.issue.number || github.event.inputs.pr || github.run_id" "$wf" || fail "events_permissions: concurrency key must start with github.event.workflow_run.head_sha || github.event.issue.number"
grep -Fq 'workflows: ["test", "a38 pr event"]' "$wf" || fail "events_permissions: workflow_run must name the test and a38 pr event workflows"
grep -Fq 'types: [completed]' "$wf" || fail "events_permissions: workflow_run completed missing"
grep -Fq 'contents: write' "$wf" || fail "events_permissions: contents write missing"
grep -Fq 'issues: write' "$wf" || fail "events_permissions: issues write missing"
grep -Fq 'pull-requests: write' "$wf" || fail "events_permissions: pull-requests write missing"
grep -Fq 'statuses: write' "$wf" || fail "events_permissions: statuses write missing"
grep -Fq 'actions: write' "$wf" || fail "events_permissions: actions write missing"
grep -Fq 'checks: read' "$wf" || fail "events_permissions: checks read missing"
grep -Fq 'runs-on: ubuntu-latest' "$wf" || fail "runner_job: ubuntu-latest missing"
grep -Fq "inputs.all_open)) && 45 || 4 }}" "$wf" || fail "runner_job: event runs need timeout 4 (wait plus run under ten minutes), the sweep 45"
grep -Fq '  guard:' "$wf" || fail "runner_job: job id guard missing"
grep -Fq 'token: ${{ secrets.GITHUB_TOKEN }}' "$wf" || fail "runner_job: token must be GITHUB_TOKEN"

# pr_event: the pull request side runs untrusted context with no rights and
# no code; its completion is what starts the privileged guard.
[ -f "$event_wf" ] || fail "pr_event: missing a38-pr-event.yml"
event_code=$(grep -v '^[[:space:]]*#' "$event_wf")
grep -Fxq 'name: a38 pr event' "$event_wf" || fail "pr_event: name must be a38 pr event (the guard's workflow_run names it)"
grep -Fxq '  pull_request:' "$event_wf" || fail "pr_event: pull_request trigger missing"
grep -Fxq '    types: [opened, reopened, synchronize, edited, ready_for_review]' "$event_wf" || fail "pr_event: pull_request types missing"
triggers=$(awk '/^on:$/ { inside = 1; next } inside && /^[^ #]/ { exit } inside && /^  [a-z_]+:/ { print }' "$event_wf")
[ "$triggers" = '  pull_request:' ] || fail "pr_event: pull_request must be the only trigger"
grep -Fxq 'permissions: {}' "$event_wf" || fail "pr_event: permissions must be empty"
[ "$(grep -c 'permissions' <<<"$event_code")" -eq 1 ] || fail "pr_event: no job may grant permissions"
if grep -Eq 'uses:|secrets\.|github\.token|checkout' <<<"$event_code"; then
  fail "pr_event: no action, checkout, token or secret"
fi
[ "$(grep -cE '^[[:space:]]+(- )?run:' "$event_wf")" -eq 1 ] || fail "pr_event: exactly one run step"
grep -Fxq '      - name: Signal the pull request event to the A38 guard' "$event_wf" || fail "pr_event: step name missing"
grep -Fxq '          PR_NUMBER: ${{ github.event.pull_request.number }}' "$event_wf" || fail "pr_event: env PR_NUMBER missing"
grep -Fxq '          ACTION: ${{ github.event.action }}' "$event_wf" || fail "pr_event: env ACTION missing"
[ "$(grep -cE '^          [A-Z_]+:' "$event_wf")" -eq 2 ] || fail "pr_event: only PR_NUMBER and ACTION in env"
grep -Fxq '        run: echo "pull request ${PR_NUMBER} ${ACTION}"' "$event_wf" || fail "pr_event: the run step is one echo of env values"
[ "$(grep -cE '^      - ' "$event_wf")" -eq 1 ] || fail "pr_event: exactly one step"
grep -Fxq '    timeout-minutes: 1' "$event_wf" || fail "pr_event: timeout 1 minute missing"
grep -Fxq '    runs-on: ubuntu-latest' "$event_wf" || fail "pr_event: GitHub-hosted ubuntu-latest missing"
grep -Fxq '  event:' "$event_wf" || fail "pr_event: job id event missing"

shopt -s nullglob
for workflow in "$repo_root"/.github/workflows/*.yml "$repo_root"/.github/workflows/*.yaml; do
  if grep -Eq '^[^#]*pull_request_target' "$workflow"; then
    fail "no_pull_request_target: $(basename "$workflow") uses pull_request_target, which GitHub restricts on public repositories"
  fi
done

grep -Fq '"schema": "a38/v1"' "$manifest" || fail "manifest: schema missing"
grep -Fq '"mode": "enforce"' "$manifest" || fail "manifest: mode enforce missing"
grep -Fq '"documentation": "docs/a38.md"' "$manifest" || fail "manifest: documentation token missing"
grep -Fq '"workflow": ".github/workflows/test.yml"' "$manifest" || fail "manifest: test workflow missing"
grep -Fq '"job": "test"' "$manifest" || fail "manifest: test job missing"
grep -Fq 'bash test/test-server.sh' "$manifest" || fail "manifest: test-server.sh missing from the command"
grep -Fq 'bash test/test-offered-routes.sh' "$manifest" || fail "manifest: test-offered-routes.sh missing from the command"
grep -Fq 'bash test/test-main-from-develop.sh' "$manifest" || fail "manifest: test-main-from-develop.sh missing from the command"
grep -Fq 'bash test/test-auto-release-pr.sh' "$manifest" || fail "manifest: test-auto-release-pr.sh missing from the command"
grep -Fq 'bash test/test-a38-guard.sh' "$manifest" || fail "manifest: test-a38-guard.sh missing from the command"
grep -Fq 'bash test/test-staging-from-main.sh' "$manifest" || fail "manifest: test-staging-from-main.sh missing from the command"
grep -Fq '"workflow": ".github/workflows/a38-guard.yml"' "$manifest" || fail "manifest: guard exclusion missing"
grep -Fq '"job": "guard"' "$manifest" || fail "manifest: guard job exclusion missing"
grep -Fq '"workflow": ".github/workflows/a38-pr-event.yml"' "$manifest" || fail "manifest: a38 pr event exclusion missing"
grep -Fq '"job": "event"' "$manifest" || fail "manifest: a38 pr event job exclusion missing"
grep -Fq '"workflow": ".github/workflows/auto-release-pr.yaml"' "$manifest" || fail "manifest: auto-release exclusion missing"
grep -Fq '"job": "create-release-pr"' "$manifest" || fail "manifest: create-release-pr exclusion missing"
grep -Fq '"workflow": ".github/workflows/front-api-dev.yaml"' "$manifest" || fail "manifest: dev image exclusion missing"
grep -Fq '"workflow": ".github/workflows/front-api-prd.yaml"' "$manifest" || fail "manifest: prd image exclusion missing"
grep -Fq '"job": "build-and-push"' "$manifest" || fail "manifest: build-and-push exclusion missing"
grep -Fq '"workflow": ".github/workflows/main-from-develop.yml"' "$manifest" || fail "manifest: main-from-develop exclusion missing"
grep -Fq '"job": "only-develop"' "$manifest" || fail "manifest: only-develop exclusion missing"
grep -Fq '"workflow": ".github/workflows/front-api-stg.yaml"' "$manifest" || fail "manifest: stg image exclusion missing"
grep -Fq '"workflow": ".github/workflows/staging-from-main.yml"' "$manifest" || fail "manifest: staging-from-main exclusion missing"
grep -Fq '"job": "fast-forward"' "$manifest" || fail "manifest: fast-forward exclusion missing"

grep -Fq '"schema": "pr-guard/v1"' "$guard_cfg" || fail "pr_guard: schema missing"
grep -Fq '"enforce": [' "$guard_cfg" || fail "pr_guard: enforce missing"
grep -Fq '"develop"' "$guard_cfg" || fail "pr_guard: develop missing"
grep -Fq '"exclude": [' "$guard_cfg" || fail "pr_guard: exclude missing"
grep -Fq '"main"' "$guard_cfg" || fail "pr_guard: main missing"
grep -Fq '"default": "enforce"' "$guard_cfg" || fail "pr_guard: default enforce missing"
grep -Fq '"auto_ready": true' "$guard_cfg" || fail "pr_guard: auto_ready missing"
grep -Fq '"enabled": true' "$guard_cfg" || fail "pr_guard: enabled missing"
grep -Fq '".github/workflows/test.yml"' "$guard_cfg" || fail "pr_guard: test workflow missing"
grep -Fq '".github/workflows/a38-guard.yml"' "$guard_cfg" || fail "pr_guard: guard workflow missing"
grep -Fq '".github/workflows/a38-pr-event.yml"' "$guard_cfg" || fail "pr_guard: a38 pr event must be an ignored lifecycle workflow"
grep -Fq '"test"' "$guard_cfg" || fail "pr_guard: required check test missing"
for login in davidleomay TaprootFreak TaprootFreakAI Danswar davidleomayAI Daniel-DFX; do
  grep -Fq "\"${login}\"" "$guard_cfg" || fail "pr_guard: ${login} missing from one_review_authors"
done

grep -Fq 'Pull requests in this repository follow the A38 process.' "$contrib" || fail "contributing: process sentence missing"
grep -Fq "The process is pinned at commit ${sha}." "$contrib" || fail "contributing: pin sentence missing"
grep -Fq 'The configuration is `.github/a38.json` and `.github/pr-guard.json`.' "$contrib" || fail "contributing: configuration sentence missing"
grep -Fq 'This page is a pointer to that process, not a copy of it.' "$contrib" || fail "contributing: pointer sentence missing"
grep -Fq 'The guard workflow leaves draft after the review record is valid and the required checks are green.' "$contrib" || fail "contributing: leave-draft sentence missing"
grep -Fq 'A draft that a person sets stays draft until a person marks the pull request Ready or a first-run review comment posted after that draft names the current head.' "$contrib" || fail "contributing: draft-hold sentence missing"
grep -Fq 'bash test/test-a38-guard.sh' "$contrib" || fail "contributing: suite must name this script"
grep -Fq 'the six bash commands documented below.' "$contrib" || fail "contributing: six bash commands missing"
grep -Fq 'test/test-a38-guard.sh' "$test_wf" || fail "contributing: test.yml must run this script"
grep -Fq 'test/test-a38-guard.sh' "$pkg" || fail "contributing: package.json test must run this script"
grep -Fq 'test/test-staging-from-main.sh' "$test_wf" || fail "contributing: test.yml must run the staging script"
grep -Fq 'test/test-staging-from-main.sh' "$pkg" || fail "contributing: package.json test must run the staging script"
grep -Fq 'A38 guard workflow changes have a pin in `test/test-a38-guard.sh`.' "$review" || fail "contributing: REVIEW.md pin sentence missing"

if [ -e "$repo_root/docs/a38.md" ] || [ -e "$repo_root/docs/a38-guard.md" ]; then
  fail "no_copy: do not copy the A38 standard into this repository"
fi

# suite_wiring: a test/test-*.sh that is not listed in all four places is a
# scenario that never runs in one of them.
scripts=("$repo_root"/test/test-*.sh)
[ "${#scripts[@]}" -gt 0 ] || fail "suite_wiring: no test/test-*.sh found"
for script in "${scripts[@]}"; do
  cmd="bash test/$(basename "$script")"
  grep -Fxq "      - run: ${cmd}" "$test_wf" || fail "suite_wiring: test.yml must have the step '- run: ${cmd}'"
  grep -Eq "\"test\": \".*${cmd}( &&|\")" "$pkg" || fail "suite_wiring: package.json test must run ${cmd}"
  grep -Eq "\"command\": \".*${cmd}( &&|\")" "$manifest" || fail "suite_wiring: .github/a38.json command must run ${cmd}"
  grep -Fxq "${cmd}" "$contrib" || fail "suite_wiring: the CONTRIBUTING command list must name ${cmd}"
done
run_steps=$(grep -c '^      - run: bash test/test-' "$test_wf")
[ "$run_steps" -eq "${#scripts[@]}" ] || fail "suite_wiring: test.yml runs ${run_steps} test scripts, test/ has ${#scripts[@]}"

# arms_asserted: every arm in an `# Arms:` header block is the last word of
# its line and must label at least one `fail "<arm>..."` in the same script.
for script in "${scripts[@]}"; do
  arms=$(awk '/^# Arms:$/ { inside = 1; next } inside && /^#   / { print $NF; next } inside { exit }' "$script")
  for arm in $arms; do
    [[ "$arm" =~ ^[a-z0-9_]+$ ]] || fail "arms_asserted: $(basename "$script") arm '${arm}' must be the last word of its line"
    grep -Eq "fail \"${arm}[:\" ]" "$script" || fail "arms_asserted: $(basename "$script") declares ${arm} but no fail is labelled with it"
  done
done

echo "ok front-api a38-guard"
