#!/usr/bin/env bash
# Pin test for .github/workflows/front-api-stg.yaml: STG (stg tag) publishes
# from staging only, DEV from develop only, and no workflow moves staging.
#
# Arms:
#   STG workflow name                                stg_name
#   staging push and manual triggers                 stg_trigger
#   STG image and tag                                stg_tag
#   STG concurrency lock                             stg_concurrency
#   STG job and runner                               stg_job
#   STG publish-branch guard on staging              stg_ref_guard
#   STG image tags and platform                      stg_tags
#   STG secrets                                      stg_secrets
#   STG infrastructure notification                  stg_notify
#   DEV publishes from develop only, not :stg        dev_branch
#   staging-from-main workflow is removed            no_staging_sync
#   no workflow pushes to staging or dispatches STG  no_staging_push
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf_dir="$repo_root/.github/workflows"
stg_wf="$wf_dir/front-api-stg.yaml"
dev_wf="$wf_dir/front-api-dev.yaml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$stg_wf" ] || fail "stg_name: missing: $stg_wf"
[ -f "$dev_wf" ] || fail "dev_branch: missing: $dev_wf"

grep -Fq 'name: front-api STG' "$stg_wf" || fail "stg_name: front-api STG missing"
grep -Fq 'branches: [staging]' "$stg_wf" || fail "stg_trigger: staging branch missing"
if grep -Fq 'branches: [develop]' "$stg_wf"; then
  fail "stg_trigger: develop must not trigger the STG build"
fi
grep -Fq 'workflow_dispatch:' "$stg_wf" || fail "stg_trigger: workflow_dispatch missing"
if grep -E '^  pull_request' "$stg_wf"; then
  fail "stg_trigger: pull_request trigger must not be present"
fi
grep -Fq 'IMAGE: dfxswiss/front-api' "$stg_wf" || fail "stg_tag: image name missing"
grep -Fq 'TAG: stg' "$stg_wf" || fail "stg_tag: stg tag missing"
grep -Fq 'group: front-api-stg' "$stg_wf" || fail "stg_concurrency: front-api-stg group missing"
grep -Fq 'cancel-in-progress: false' "$stg_wf" || fail "stg_concurrency: cancel-in-progress false missing"
grep -Fq '  build-and-push:' "$stg_wf" || fail "stg_job: build-and-push job missing"
grep -Fq 'name: Build and push Docker image (STG)' "$stg_wf" || fail "stg_job: STG job name missing"
grep -Fq 'runs-on: ubuntu-24.04-arm' "$stg_wf" || fail "stg_job: ubuntu-24.04-arm missing"
grep -Fq 'REF: ${{ github.ref }}' "$stg_wf" || fail "stg_ref_guard: REF env missing"
grep -Fq '"${REF}" != "refs/heads/staging"' "$stg_wf" || fail "stg_ref_guard: staging ref comparison missing"
grep -Fq 'The stg tag publishes only from refs/heads/staging' "$stg_wf" || fail "stg_ref_guard: refusal message missing"
if grep -Fq 'refs/heads/develop' "$stg_wf"; then
  fail "stg_ref_guard: the STG build must not accept refs/heads/develop"
fi
grep -Fq '${{ env.IMAGE }}:${{ env.TAG }}' "$stg_wf" || fail "stg_tags: channel tag missing"
grep -Fq '${{ env.IMAGE }}:${{ github.sha }}' "$stg_wf" || fail "stg_tags: SHA tag missing"
grep -Fq 'platforms: linux/arm64' "$stg_wf" || fail "stg_tags: linux/arm64 missing"
grep -Fq 'secrets.DOCKER_USERNAME' "$stg_wf" || fail "stg_secrets: Docker username secret missing"
grep -Fq 'secrets.DOCKER_PASSWORD' "$stg_wf" || fail "stg_secrets: Docker password secret missing"
grep -Fq 'secrets.DISPATCH_TOKEN' "$stg_wf" || fail "stg_secrets: dispatch token secret missing"
grep -Fq 'secrets.DISPATCH_REPO' "$stg_wf" || fail "stg_secrets: dispatch repo secret missing"
grep -Fq 'event_type=image-published' "$stg_wf" || fail "stg_notify: image-published event missing"
grep -Fq 'client_payload[image]=${IMAGE}' "$stg_wf" || fail "stg_notify: image payload missing"
grep -Fq 'client_payload[tag]=${TAG}' "$stg_wf" || fail "stg_notify: tag payload missing"
grep -Fq 'client_payload[sha]=${GITHUB_SHA}' "$stg_wf" || fail "stg_notify: SHA payload missing"

grep -Fq 'branches: [develop]' "$dev_wf" || fail "dev_branch: DEV must publish from develop"
if grep -Fq 'TAG: stg' "$dev_wf"; then
  fail "dev_branch: develop must not publish the stg tag"
fi

if [ -e "$wf_dir/staging-from-main.yml" ]; then
  fail "no_staging_sync: staging-from-main.yml must be removed; staging is moved by release PRs from develop"
fi
shopt -s nullglob
for f in "$wf_dir"/*.yml "$wf_dir"/*.yaml; do
  if grep -Fq ':refs/heads/staging' "$f" || grep -E 'git push.*staging' "$f" >/dev/null; then
    fail "no_staging_push: $(basename "$f") pushes to staging"
  fi
  if grep -Fq 'gh workflow run front-api-stg.yaml' "$f"; then
    fail "no_staging_push: $(basename "$f") dispatches the STG build"
  fi
done

echo "ok front-api stg-from-staging"
