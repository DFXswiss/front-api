#!/usr/bin/env bash
# Pin test: publishing secrets are bound to protected environments.
#
# Every job in .github/workflows that reads a secret other than GITHUB_TOKEN
# must name an environment (production, staging or development) and must start
# with a "Check publish branch" step that refuses every ref except the branch
# of that environment, before any step reads a secret. The environments'
# deployment branch policies and the secrets themselves are GitHub settings;
# README.md lists them for the admin.
#
# Arms:
#   every secret-using job names a known environment   job_environment
#   first step refuses refs other than its branch      job_ref_guard
#   guard runs before the first secret is read         guard_first
#   no secret form that hides from this check          secret_forms
#   no secret read outside jobs (workflow-level env)   workflow_secrets
#   prd, stg and dev publish from main, staging, develop  image_workflows
#   the checker catches unbound fixtures               self_check
#   README lists the admin settings                    admin_docs
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
wf_dir="$repo_root/.github/workflows"
readme="$repo_root/README.md"
contrib="$repo_root/CONTRIBUTING.md"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# branch_for_environment ENV: the only branch that may publish with ENV.
branch_for_environment() {
  case "$1" in
    production) echo main ;;
    staging) echo staging ;;
    development) echo develop ;;
    *) echo "" ;;
  esac
}

# job_records FILE: one line per job, fields separated by \037 (a tab would
# let read collapse empty fields):
#   job, environment, guard branch, guard line, first secret line,
#   REF env present (1/0), first step name, secret names (comma list).
job_records() {
  awk '
    function flush() {
      if (job != "") {
        printf "%s\037%s\037%s\037%d\037%d\037%d\037%s\037%s\n", job, envname, guard, guard_line, secret_line, ref_env, first_step, secrets
      }
      job = ""; envname = ""; guard = ""; guard_line = 0; secret_line = 0
      ref_env = 0; first_step = ""; in_steps = 0; secrets = ""
    }
    /^jobs:[[:space:]]*$/ { in_jobs = 1; next }
    in_jobs && /^[^[:space:]#]/ { flush(); in_jobs = 0 }
    !in_jobs { next }
    /^  [A-Za-z0-9_-]+:[[:space:]]*$/ {
      flush()
      job = $1; sub(/:$/, "", job)
      next
    }
    job == "" { next }
    /^    environment:/ {
      envname = $0
      sub(/^    environment:[[:space:]]*/, "", envname)
      sub(/[[:space:]]+$/, "", envname)
    }
    /^    steps:[[:space:]]*$/ { in_steps = 1; next }
    in_steps && first_step == "" && /^      - / {
      first_step = $0
      sub(/^      - (name:[[:space:]]*)?/, "", first_step)
    }
    index($0, "REF: ${{ github.ref }}") > 0 { ref_env = 1 }
    {
      marker = "\"${REF}\" != \"refs/heads/"
      at = index($0, marker)
      if (at > 0 && guard == "") {
        rest = substr($0, at + length(marker))
        guard = substr(rest, 1, index(rest, "\"") - 1)
        guard_line = NR
      }
      line = $0
      while (match(line, /secrets\.[A-Za-z_][A-Za-z0-9_]*/)) {
        name = substr(line, RSTART + 8, RLENGTH - 8)
        line = substr(line, RSTART + RLENGTH)
        if (name == "GITHUB_TOKEN") continue
        if (secret_line == 0) secret_line = NR
        if (index("," secrets ",", "," name ",") == 0) secrets = (secrets == "" ? name : secrets "," name)
      }
    }
    END { flush() }
  ' "$1"
}

# outside_job_secrets FILE: comma list of the secrets other than GITHUB_TOKEN
# read outside jobs: (for example a workflow-level env:, which every job gets).
outside_job_secrets() {
  awk '
    /^jobs:[[:space:]]*$/ { in_jobs = 1; next }
    in_jobs && /^[^[:space:]#]/ { in_jobs = 0 }
    in_jobs { next }
    {
      line = $0
      while (match(line, /secrets\.[A-Za-z_][A-Za-z0-9_]*/)) {
        name = substr(line, RSTART + 8, RLENGTH - 8)
        line = substr(line, RSTART + RLENGTH)
        if (name == "GITHUB_TOKEN") continue
        if (index("," found ",", "," name ",") == 0) found = (found == "" ? name : found "," name)
      }
    }
    END { print found }
  ' "$1"
}

# check_dir DIR: prints one "<arm>: <problem>" line per problem; prints
# "bound <n>" last with the number of secret-using jobs that passed.
check_dir() {
  local dir=$1 file base job envname guard guard_line secret_line ref_env first_step secrets expected bound=0
  shopt -s nullglob
  for file in "$dir"/*.yml "$dir"/*.yaml; do
    base=$(basename "$file")
    if grep -Eq 'secrets:[[:space:]]*inherit|secrets\[|toJSON\(secrets\)|toJson\(secrets\)' "$file"; then
      echo "secret_forms: ${base} reads secrets in a form this check cannot bind"
    fi
    secrets=$(outside_job_secrets "$file")
    if [ -n "$secrets" ]; then
      echo "workflow_secrets: ${base} reads ${secrets} outside a job, where no environment binds them"
    fi
    while IFS=$'\037' read -r job envname guard guard_line secret_line ref_env first_step secrets; do
      [ -n "$secrets" ] || continue
      expected=$(branch_for_environment "$envname")
      if [ -z "$expected" ]; then
        echo "job_environment: ${base} job ${job} reads ${secrets} without environment production, staging or development"
        continue
      fi
      if [ "$guard" != "$expected" ] || [ "$ref_env" != 1 ]; then
        echo "job_ref_guard: ${base} job ${job} (environment ${envname}) must refuse every ref except refs/heads/${expected}"
        continue
      fi
      if [ "$first_step" != "Check publish branch" ]; then
        echo "guard_first: ${base} job ${job} must start with the step Check publish branch"
        continue
      fi
      if [ "$guard_line" -ge "$secret_line" ]; then
        echo "guard_first: ${base} job ${job} reads a secret before the branch check"
        continue
      fi
      bound=$((bound + 1))
    done < <(job_records "$file")
  done
  echo "bound ${bound}"
}

[ -d "$wf_dir" ] || fail "job_environment: missing $wf_dir"
result=$(check_dir "$wf_dir")
problems_for() {
  printf '%s\n' "$result" | grep "^$1: " | sed "s/^$1: //" | tr '\n' ' ' || true
}
problems=$(problems_for secret_forms)
[ -z "$problems" ] || fail "secret_forms: ${problems}"
problems=$(problems_for workflow_secrets)
[ -z "$problems" ] || fail "workflow_secrets: ${problems}"
problems=$(problems_for job_environment)
[ -z "$problems" ] || fail "job_environment: ${problems}"
problems=$(problems_for job_ref_guard)
[ -z "$problems" ] || fail "job_ref_guard: ${problems}"
problems=$(problems_for guard_first)
[ -z "$problems" ] || fail "guard_first: ${problems}"
if printf '%s\n' "$result" | grep -Ev '^(bound [0-9]+|(secret_forms|workflow_secrets|job_environment|job_ref_guard|guard_first): .*)$'; then
  fail "job_environment: unexpected checker output"
fi
bound=$(printf '%s\n' "$result" | sed -n 's/^bound //p')
[ "$bound" -ge 3 ] || fail "job_environment: expected at least 3 bound publishing jobs, found ${bound}"

# image_workflows: each image workflow is bound to its own environment and branch.
check_image() {
  local file=$1 envname=$2 branch=$3 tag=$4
  [ -f "$wf_dir/$file" ] || fail "image_workflows: missing $file"
  grep -Fxq "    environment: ${envname}" "$wf_dir/$file" || fail "image_workflows: $file must use environment ${envname}"
  grep -Fq "branches: [${branch}]" "$wf_dir/$file" || fail "image_workflows: $file must publish on push to ${branch}"
  grep -Fq "\"\${REF}\" != \"refs/heads/${branch}\"" "$wf_dir/$file" || fail "image_workflows: $file must refuse refs other than ${branch}"
  grep -Fq "The ${tag} tag publishes only from refs/heads/${branch}" "$wf_dir/$file" || fail "image_workflows: $file refusal message missing"
  grep -Fq "TAG: ${tag}" "$wf_dir/$file" || fail "image_workflows: $file must publish the ${tag} tag"
  if grep -E '^    environment:' "$wf_dir/$file" | grep -Fvxq "    environment: ${envname}"; then
    fail "image_workflows: $file names another environment"
  fi
}
check_image front-api-prd.yaml production main latest
check_image front-api-stg.yaml staging staging stg
check_image front-api-dev.yaml development develop beta

# self_check: the checker must report each way a job can be unbound.
fixtures=$(mktemp -d)
trap 'rm -rf "$fixtures"' EXIT

write_fixture() {
  # write_fixture NAME ENVIRONMENT_LINE GUARD_BRANCH ORDER
  local name=$1 env_line=$2 branch=$3 order=$4
  local guard login
  guard=$(cat <<EOF
      - name: Check publish branch
        env:
          REF: \${{ github.ref }}
        run: |
          set -euo pipefail
          if [ "\${REF}" != "refs/heads/${branch}" ]; then
            exit 1
          fi
EOF
)
  login=$(cat <<'EOF'
      - name: Log in
        uses: docker/login-action@v3
        with:
          password: ${{ secrets.DOCKER_PASSWORD }}
EOF
)
  {
    printf 'name: fixture\non:\n  workflow_dispatch:\njobs:\n  publish:\n    runs-on: ubuntu-latest\n'
    [ -z "$env_line" ] || printf '%s\n' "$env_line"
    printf '    steps:\n'
    if [ "$order" = guard-first ]; then
      printf '%s\n%s\n' "$guard" "$login"
    else
      printf '%s\n%s\n' "$login" "$guard"
    fi
  } >"$fixtures/$name"
}

expect_problem() {
  local name=$1 arm=$2 out
  out=$(check_dir "$fixtures")
  printf '%s\n' "$out" | grep -q "^${arm}: ${name} " || fail "self_check: ${name} must be reported as ${arm}, got: ${out}"
  rm -f "$fixtures/$name"
}

write_fixture no-env.yml '' main guard-first
expect_problem no-env.yml job_environment
write_fixture unknown-env.yml '    environment: preview' main guard-first
expect_problem unknown-env.yml job_environment
write_fixture wrong-branch.yml '    environment: production' develop guard-first
expect_problem wrong-branch.yml job_ref_guard
write_fixture late-guard.yml '    environment: production' main secret-first
expect_problem late-guard.yml guard_first
printf 'name: fixture\non:\n  workflow_dispatch:\njobs:\n  call:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit\n' >"$fixtures/inherit.yml"
expect_problem inherit.yml secret_forms
write_fixture workflow-env.yml '    environment: production' main guard-first
# shellcheck disable=SC2016
sed -i 's/^jobs:$/env:\n  LEAK: ${{ secrets.DOCKER_PASSWORD }}\njobs:/' "$fixtures/workflow-env.yml"
expect_problem workflow-env.yml workflow_secrets
write_fixture good.yml '    environment: production' main guard-first
[ "$(check_dir "$fixtures")" = "bound 1" ] || fail "self_check: a bound fixture must pass"

# admin_docs: the GitHub settings an admin applies are written down. The
# backticks below are literal Markdown, not command substitution.
grep -Fq '## Release environments' "$readme" || fail "admin_docs: README Release environments section missing"
# shellcheck disable=SC2016
for row in '`production`: deployment branch `main`' '`staging`: deployment branch `staging`' '`development`: deployment branch `develop`'; do
  grep -Fq "$row" "$readme" || fail "admin_docs: README must list ${row}"
done
for secret in DOCKER_USERNAME DOCKER_PASSWORD DISPATCH_TOKEN DISPATCH_REPO; do
  awk '/^## Release environments/,/^## Contributing/' "$readme" | grep -Fq "\`${secret}\`" || fail "admin_docs: README must name ${secret}"
done
# shellcheck disable=SC2016
grep -Fq 'Delete `DOCKER_USERNAME`, `DOCKER_PASSWORD`, `DISPATCH_TOKEN` and `DISPATCH_REPO` from the repository secrets' "$readme" || fail "admin_docs: README must say to remove the repository-level secrets"
grep -Fq 'README.md (Release environments)' "$contrib" || fail "admin_docs: CONTRIBUTING must point to the release environments"

echo "ok front-api release-environments"
