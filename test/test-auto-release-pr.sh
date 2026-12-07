#!/usr/bin/env bash
# Pin test for .github/workflows/auto-release-pr.yaml (release directions and PR body form)
#
# Arms:
#   push to develop and staging opens release PRs     trigger
#   one queued run per branch, never cancelled        concurrency
#   develop -> staging and staging -> main only       direction
#   any other ref refuses                             other_ref
#   tree comparison decides whether to open a PR      tree_diff
#   EN/DE block and details form of the body          body_form
#   who merges each release PR, no approval step      merge_rule
#   fork PRs never count as the release PR            same_repo
#   draft PR with the selected base and head          create
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf="$repo_root/.github/workflows/auto-release-pr.yaml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$wf" ] || fail "trigger: missing: $wf"
grep -Fq 'branches: [develop, staging]' "$wf" || fail "trigger: push to develop and staging missing"
if grep -E '^  pull_request' "$wf"; then
  fail "trigger: pull_request trigger must not be present"
fi

grep -Fq 'group: auto-release-pr-${{ github.ref_name }}' "$wf" || fail "concurrency: per-branch group auto-release-pr-<ref> missing"
grep -Fq 'cancel-in-progress: false' "$wf" || fail "concurrency: cancel-in-progress false missing"

grep -Fq 'REF_NAME: ${{ github.ref_name }}' "$wf" || fail "direction: REF_NAME from github.ref_name missing"
dev_block=$(grep -A3 '^            develop)$' "$wf" || true)
echo "$dev_block" | grep -Fq 'echo "head=develop"' || fail "direction: develop must be the head of its release PR"
echo "$dev_block" | grep -Fq 'echo "base=staging"' || fail "direction: develop must release onto staging"
stg_block=$(grep -A3 '^            staging)$' "$wf" || true)
echo "$stg_block" | grep -Fq 'echo "head=staging"' || fail "direction: staging must be the head of its release PR"
echo "$stg_block" | grep -Fq 'echo "base=main"' || fail "direction: staging must release onto main"
if grep -Fq 'base=develop' "$wf"; then
  fail "direction: develop is never the base of a release PR"
fi
if grep -Fq -- '--base main' "$wf"; then
  fail "direction: the base must come from the selected direction, not a fixed main"
fi

other_block=$(grep -A3 '^            \*)$' "$wf" || true)
echo "$other_block" | grep -Fq 'Release PRs start only from develop or staging' || fail "other_ref: refusal message missing"
echo "$other_block" | grep -Fq 'exit 1' || fail "other_ref: other refs must exit 1"

grep -Fq 'git diff --quiet "origin/${BASE_BRANCH}" "origin/${HEAD_BRANCH}"' "$wf" || fail "tree_diff: tree comparison missing"
grep -Fq 'git fetch --no-tags origin "${HEAD_BRANCH}" "${BASE_BRANCH}"' "$wf" || fail "tree_diff: both release branches must be fetched"
grep -Fq 'fetch-depth: 0' "$wf" || fail "tree_diff: full history missing"

grep -q '^            "EN:" \\$' "$wf" || fail "body_form: EN: label missing"
grep -q '^            "DE:" \\$' "$wf" || fail "body_form: DE: label missing"
en_block=$(grep -A3 '^            "EN:" \\$' "$wf" || true)
echo "$en_block" | grep -q '^            "" \\$' || fail "body_form: blank line between EN and DE missing"
echo "$en_block" | grep -q '^            "DE:" \\$' || fail "body_form: DE: not in the EN block"
grep -q '<details>' "$wf" || fail "body_form: details missing"
grep -q '<summary>Details</summary>' "$wf" || fail "body_form: summary missing"
grep -q '</details>' "$wf" || fail "body_form: closing details missing"
grep -A1 '<summary>Details</summary>' "$wf" | grep -q '^            "" \\$' || fail "body_form: blank line after </summary> missing"
grep -Fq 'Automatic release PR from develop onto staging. Merging deploys this state to STG as the release candidate for main.' "$wf" || fail "body_form: develop -> staging summary missing"
grep -Fq 'Automatic release PR from staging onto main. Merging publishes the production image tag; only the owner merges it.' "$wf" || fail "body_form: staging -> main summary missing"
grep -Fq 'CHECK_LINE="Do not merge until the \`staging\` head was checked on STG, which deploys from staging."' "$wf" || fail "body_form: staging -> main check line missing"
grep -Fq 'CHECK_LINE="Do not merge until the \`develop\` head was checked on DEV, which deploys from develop."' "$wf" || fail "body_form: develop -> staging check line missing"
grep -Fq '            "${CHECK_LINE}" \' "$wf" || fail "body_form: the body must use the check line of its direction"
if grep -Fq 'Do not merge until ${HEAD_BRANCH}' "$wf"; then
  fail "body_form: a shared check line would name the wrong environment"
fi

# merge_rule: an AI agent or a person merges develop -> staging when every
# merge condition is met; only the owner merges staging -> main. Nothing in
# the body leaves the staging step to a person alone or asks for an approval.
grep -Fq 'MERGE_LINE="Only the owner merges this PR; no AI agent merges into main."' "$wf" || fail "merge_rule: staging -> main merge line missing"
grep -Fq 'MERGE_LINE="An AI agent or a person merges this PR once every merge condition of CONTRIBUTING.md (Git & PRs) is met on its head."' "$wf" || fail "merge_rule: develop -> staging merge line missing"
grep -Fq '            "${MERGE_LINE}" \' "$wf" || fail "merge_rule: the body must use the merge line of its direction"
grep -Fq 'only this workflow opens its release PRs.' "$wf" || fail "merge_rule: release PRs come only from this workflow"
if grep -Eq 'human decision|a person merges\.|Approve and merge' "$wf"; then
  fail "merge_rule: the body must not reserve the staging merge for a person or ask for an approval"
fi

grep -q 'isCrossRepository' "$wf" || fail "same_repo: same-repo filter missing on existing-PR search"
grep -Fq 'select(.isCrossRepository == false)' "$wf" || fail "same_repo: fork PRs must not count as the release PR"

grep -q 'gh pr create' "$wf" || fail "create: gh pr create missing"
grep -q -- '--draft' "$wf" || fail "create: draft flag missing"
grep -Fq -- '--base "${BASE_BRANCH}"' "$wf" || fail "create: selected base missing"
grep -Fq -- '--head "${HEAD_BRANCH}"' "$wf" || fail "create: selected head missing"
grep -Fq -- '--title "Release: ${HEAD_BRANCH} -> ${BASE_BRANCH}"' "$wf" || fail "create: release title missing"

echo "ok front-api auto-release-pr"
