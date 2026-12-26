#!/usr/bin/env bash
# The release gate of main: judges the head of every open pull request into main and posts on it one commit status per
# item and the overall status "release gate", which is success only when every item is.
#
# Items (context "release gate / <item>"):
# - "heavy test runs": scripts/heavy-runs/check.js judges docs/test-results.csv at the head;
# - "response times": scripts/response-times/check.js judges docs/response-times.csv and the routes of src/ there.
# A row that is red, never run or measured, or older than 72 hours makes its item a failure unless the row is ignored.
# A list that cannot be read or judged is a failure, never a success.
#
# It reads GitHub through the API only and starts nothing. The checks are those of the checkout (the default branch);
# the files of the head are data for them.
#
# Environment: REPO (owner/name), GH_TOKEN (for gh), RUN_URL (the target URL of the statuses). Tested by
# test/release-gate-main.test.js with a stand-in gh.

set -euo pipefail

CONTEXT='release gate'
RUNS_ITEM='heavy test runs'
TIMES_ITEM='response times'

declare -A state_of note_of

# judge_list <item> <what its rows are> <check.js> <directory of the head>: the report goes to the log with every line
# prefixed, since it may name text of the head's files; its first line holds only fixed words, counts and a time.
judge_list() {
  local report message code=0
  report=$(timeout 30 node "$3" --root "$4" 2>&1) || code=$?
  tr '\r' '\n' <<< "${report}" | sed 's/^/| /'
  message="${report%%$'\n'*}"
  # anything but the message of a finished check, also a crash of node, is no judgement
  if ! [[ "${message}" =~ ^[0-9]+\ of\ [0-9]+\ $2\ due ]] || [ "${code}" -gt 1 ]; then
    state_of[$1]=failure
    note_of[$1]='not judged: the list or the code it is compared with cannot be read'
  else
    if [ "${code}" -eq 0 ]; then state_of[$1]=success; else state_of[$1]=failure; fi
    note_of[$1]="${message}"
  fi
}

# judge <sha>: both items of one head.
judge() {
  local dir name
  dir=$(mktemp -d)
  mkdir "${dir}/head"
  # a link could name a file outside the head
  if ! gh api "repos/${REPO}/tarball/$1" > "${dir}/head.tgz" ||
    ! tar -xzf "${dir}/head.tgz" -C "${dir}/head" --strip-components=1 ||
    [ -n "$(find "${dir}/head/src" "${dir}/head/docs" "${dir}/head/test" -type l 2>&1)" ]; then
    for name in "${RUNS_ITEM}" "${TIMES_ITEM}"; do
      state_of[${name}]=failure
      note_of[${name}]='the files of the head could not be read'
    done
  else
    judge_list "${RUNS_ITEM}" 'heavy test runs' scripts/heavy-runs/check.js "${dir}/head"
    judge_list "${TIMES_ITEM}" 'endpoints' scripts/response-times/check.js "${dir}/head"
  fi
  rm -rf "${dir}"
}

# post <sha> <context> <state> <text>: posts the status unless the newest one of the context already says the same, so
# the schedule stays far below GitHub's cap of 1000 statuses per commit and context.
post() {
  local current description="${4:0:140}"
  current=$(gh api "repos/${REPO}/commits/$1/status?per_page=100" | jq -r --arg context "$2" \
    '[.statuses[] | select(.context == $context)] | first // empty | "\(.state) \(.description)"') || current=''
  echo "$1 $2: $3 (${description})"
  if [ "${current}" = "$3 ${description}" ]; then return; fi
  gh api -X POST "repos/${REPO}/statuses/$1" \
    -f state="$3" -f context="$2" -f description="${description}" -f target_url="${RUN_URL}" > /dev/null
}

heads=$(gh api --paginate "repos/${REPO}/pulls?state=open&base=main&per_page=100" | jq -r '.[].head.sha' | sort -u)
for sha in ${heads}; do
  judge "${sha}"
  overall=success
  note="Every item of the release gate passes on ${sha:0:12}."
  for name in "${TIMES_ITEM}" "${RUNS_ITEM}"; do
    post "${sha}" "${CONTEXT} / ${name}" "${state_of[${name}]}" "${note_of[${name}]}"
    if [ "${state_of[${name}]}" != success ]; then
      overall=failure
      note="${name}: ${note_of[${name}]}"
    fi
  done
  # last, so it never shows success before its items
  post "${sha}" "${CONTEXT}" "${overall}" "${note}"
done
if [ -z "${heads}" ]; then echo 'No open pull request into main.'; fi
