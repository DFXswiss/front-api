#!/usr/bin/env bash
# Pin test for .github/workflows/auto-release-pr.yaml
#
# Arms:
#   push to develop and staging, and by hand          triggers
#   pairs develop:staging and staging:main            pairs
#   a missing branch skips the pair                   missing_branch
#   only a same-repo open PR counts as the release PR open_pr
#   a head without new commits skips the pair         nothing_ahead
#   draft PR with title Release: head -> base         create
#   EN/DE summary and details body form               body_form
#   wording per base (STG, production image)          wording
#   the loop opens the right PRs                      loop_run
#   failing ancestry check: pair skipped, run fails   ancestry
#
# The patterns below are literal workflow text, not shell expansions.
# shellcheck disable=SC2016
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf="$repo_root/.github/workflows/auto-release-pr.yaml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$wf" ] || fail "triggers: missing: $wf"
grep -Fxq '    branches: [develop, staging]' "$wf" || fail "triggers: push to develop and staging missing"
grep -Fxq '  workflow_dispatch:' "$wf" || fail "triggers: workflow_dispatch missing"
grep -Fq "PAIRS: 'develop:staging staging:main'" "$wf" || fail "pairs: PAIRS missing"
grep -Fq 'a branch of the pair is missing' "$wf" || fail "missing_branch: skip missing"
grep -Fq 'git rev-parse --verify --quiet "origin/$head"' "$wf" || fail "missing_branch: head check missing"
grep -Fq 'git rev-parse --verify --quiet "origin/$base"' "$wf" || fail "missing_branch: base check missing"
grep -Fq 'gh pr list --base "$base" --head "$head" --state open --json isCrossRepository' "$wf" || fail "open_pr: same-pair search missing"
grep -Fq 'select(.isCrossRepository == false)' "$wf" || fail "open_pr: fork PRs must not count as the release PR"
grep -Fq 'git rev-list --count "origin/$base..origin/$head"' "$wf" || fail "nothing_ahead: ahead count missing"
grep -Fq 'gh pr create' "$wf" || fail "create: gh pr create missing"
grep -Fq -- '--draft' "$wf" || fail "create: draft flag missing"
grep -Fq -- '--base "$base"' "$wf" || fail "create: base missing"
grep -Fq -- '--head "$head"' "$wf" || fail "create: head missing"
grep -Fq -- '--title "Release: $head -> $base"' "$wf" || fail "create: title missing"

grep -q '^              "EN:" \\$' "$wf" || fail "body_form: EN: label missing"
grep -q '^              "DE:" \\$' "$wf" || fail "body_form: DE: label missing"
en_block=$(grep -A3 '^              "EN:" \\$' "$wf" || true)
echo "$en_block" | grep -q '^              "" \\$' || fail "body_form: blank line between EN and DE missing"
echo "$en_block" | grep -q '^              "DE:" \\$' || fail "body_form: DE: not in the EN block"
grep -q '"<details>"' "$wf" || fail "body_form: details missing"
grep -q '"<summary>Details</summary>"' "$wf" || fail "body_form: summary missing"
grep -q '"</details>"' "$wf" || fail "body_form: closing details missing"
grep -A1 '<summary>Details</summary>' "$wf" | grep -q '^              "" \\$' || fail "body_form: blank line after </summary> missing"
grep -Fq 'Merging publishes the production image tag and is a human decision.' "$wf" || fail "wording: production wording missing"
grep -Fq 'Merging publishes the STG image tag and deploys STG.' "$wf" || fail "wording: STG wording missing"

# loop_run: run the step's shell with stub git and gh.
script=$(awk '
  /^      - name: Open the missing release pull requests$/ { step = 1; next }
  step && /^        run: \|$/ { inside = 1; next }
  inside && /^      - / { exit }
  inside { sub(/^          /, ""); print }
' "$wf")
[ -n "$script" ] || fail "loop_run: step shell not found"
stub=$(mktemp -d)
trap 'rm -rf "$stub"' EXIT
cat >"$stub/git" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  rev-parse)
    for b in $STUB_BRANCHES; do [ "${*: -1}" = "origin/$b" ] && exit 0; done
    exit 1 ;;
  rev-list)
    case "${*: -1}" in
      origin/staging..origin/develop) echo "$STUB_AHEAD_DS" ;;
      origin/main..origin/staging) echo "$STUB_AHEAD_SM" ;;
      *) echo 0 ;;
    esac ;;
esac
EOF
cat >"$stub/gh" <<'EOF'
#!/usr/bin/env bash
if [ "$1 $2" = "pr list" ]; then
  [ "$4" = "$STUB_OPEN_BASE" ] && echo 1 || echo 0
  exit 0
fi
if [ "$1 $2" = "pr create" ]; then
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in --title) echo "CREATE $2" >>"$STUB_LOG"; shift ;; --body-file) cp "$2" "$STUB_LOG.body.$(wc -l <"$STUB_LOG")"; shift ;; esac
    shift
  done
fi
EOF
# The ancestry script, replaced: it fails for the bases in STUB_ANCESTRY_FAIL and logs every call.
mkdir -p "$stub/root/scripts"
cat >"$stub/root/scripts/release-ancestry.sh" <<'EOF'
#!/usr/bin/env bash
echo "ANCESTRY $*" >>"$STUB_LOG.ancestry"
case " $STUB_ANCESTRY_FAIL " in *" $1 "*) exit 1 ;; esac
EOF
chmod +x "$stub/git" "$stub/gh"
grep -Fq 'if ! bash scripts/release-ancestry.sh "$base" "origin/$base" "origin/$head"; then' "$wf" || fail "ancestry: script call missing"
[ -f "$repo_root/scripts/release-ancestry.sh" ] || fail "ancestry: scripts/release-ancestry.sh missing"
# run_loop <branches> <ahead develop:staging> <ahead staging:main> <open base> [<ancestry failing bases>]
# prints the created pull requests; the exit status of the loop is in $loop_status
run_loop() {
  : >"$stub/log"
  : >"$stub/log.ancestry"
  loop_status=0
  (cd "$stub/root" && PATH="$stub:$PATH" PAIRS='develop:staging staging:main' STUB_LOG="$stub/log" \
    STUB_BRANCHES=$1 STUB_AHEAD_DS=$2 STUB_AHEAD_SM=$3 STUB_OPEN_BASE=$4 STUB_ANCESTRY_FAIL=${5:-} \
    bash -c "$script" >/dev/null 2>&1) || loop_status=$?
}
run_loop 'develop staging main' 2 1 none
out=$(cat "$stub/log")
[ "$out" = $'CREATE Release: develop -> staging\nCREATE Release: staging -> main' ] || fail "loop_run: both PRs expected, got: ${out}"
[ "$loop_status" -eq 0 ] || fail "loop_run: exit ${loop_status}, expected 0"
grep -Fq 'STG image tag' "$stub/log.body.1" || fail "wording: develop -> staging body must name STG"
grep -Fq 'production image tag' "$stub/log.body.2" || fail "wording: staging -> main body must name the production image"
[ "$(cat "$stub/log.ancestry")" = $'ANCESTRY staging origin/staging origin/develop\nANCESTRY main origin/main origin/staging' ] ||
  fail "ancestry: both pairs must be checked, got: $(cat "$stub/log.ancestry")"
run_loop 'develop main' 2 1 none
out=$(cat "$stub/log")
[ -z "$out" ] || fail "missing_branch: no PR expected without staging, got: ${out}"
[ ! -s "$stub/log.ancestry" ] || fail "missing_branch: no ancestry check without staging"
run_loop 'develop staging main' 2 1 staging
out=$(cat "$stub/log")
[ "$out" = 'CREATE Release: staging -> main' ] || fail "open_pr: an open develop -> staging PR must be kept, got: ${out}"
run_loop 'develop staging main' 0 3 none
out=$(cat "$stub/log")
[ "$out" = 'CREATE Release: staging -> main' ] || fail "nothing_ahead: develop without new commits must be skipped, got: ${out}"
run_loop 'develop staging main' 2 1 none main
out=$(cat "$stub/log")
[ "$out" = 'CREATE Release: develop -> staging' ] || fail "ancestry: only develop -> staging expected, got: ${out}"
[ "$loop_status" -eq 1 ] || fail "ancestry: a failing check must fail the run, got exit ${loop_status}"
# also while the release pull request is open: the check runs before the open PR is kept
run_loop 'develop staging main' 2 1 main main
[ "$loop_status" -eq 1 ] || fail "ancestry: an open release PR must not hide a failing check, got exit ${loop_status}"
run_loop 'develop staging main' 2 1 none 'staging main'
out=$(cat "$stub/log")
[ -z "$out" ] || fail "ancestry: no PR expected when both checks fail, got: ${out}"
[ "$loop_status" -eq 1 ] || fail "ancestry: both failing must fail the run, got exit ${loop_status}"

echo "ok front-api auto-release-pr"
