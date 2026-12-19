# CI runner budget

The [budget](../CONTRIBUTING.md#default-ci-budget) is 10 runner-minutes (600 seconds) per push to `develop`,
`staging` or `main`, and per update of a pull request into one of them. Count **all automatic jobs** it starts: the
push runs, the runs of the release pull request the push opens or updates, and their follow-ups. Two jobs running side
by side for one minute each spend two runner-minutes. The [workflow table](ci-workflows.md) shows which workflows can
start; its `Ø mm:ss` column is a per-workflow mean and is no budget evidence.

The recorded changes and their check are in [test/ci-budget.js](../test/ci-budget.js) (arm `ci_budget` of
`test/test-a38-guard.sh`). The check fails when a recorded change has more than 600 seconds, when a job time is
missing or invalid, and when the workflow files start a workflow for a change that its recording does not name (a new
or changed trigger needs a new measurement). A held run, an unmeasured job or a workflow without a run makes a change
unknown: its measured part proves nothing.

## Recorded changes (read 2026-12-19)

| Branch  | Change                                                                                              | Runs                                                                                                              | Runner time       |
| ------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------- |
| develop | push `6160330`, release PR [#92](https://github.com/DFXswiss/front-api/pull/92) synchronize          | push: test 84, front-api DEV 26, Auto Release PR 6; release PR: test 93, Release source branch 6                  | **215 s**         |
| staging | push `60bf5b4`, release PR [#99](https://github.com/DFXswiss/front-api/pull/99) opened              | push: test 95, front-api STG 18, Auto Release PR 7; release PR: test and Release source branch held for approval | unknown (≥ 120 s) |
| main    | push `c757eb9` (2026-12-15)                                                                         | test 159, front-api PRD 21; `core publish` was not on `main` yet and has never run                                | unknown (≥ 180 s) |
| develop | PR [#82](https://github.com/DFXswiss/front-api/pull/82) after Review 1, head `68899f3`              | two dispatches of `test` by the retired in-repository gate: 131 + 156                                             | **287 s**         |
| develop | PR [#98](https://github.com/DFXswiss/front-api/pull/98) after Review 1, head `3ee196d`              | no run of `test` since its defect-free Review 1 comment                                                           | blocker           |

No measured change is over budget. Three are open:

- **staging**: the release pull request into `main` is opened with `GITHUB_TOKEN`, so GitHub holds its `test` and
  `Release source branch` runs until a maintainer approves them. They belong to the staging push and are counted when
  they ran.
- **main**: `core-publish.yaml` (`build`, then `publish`) starts on every push to `main` and has no run yet. The next
  push to `main` (the merge of the release pull request) is its first measurement.
- **PR into develop after Review 1**: since the in-repository gate is retired, the Hub dispatches `test.yml` only once
  `lifecycle.light_workflows` of `.github/pr-guard.json` lists it ([#98](https://github.com/DFXswiss/front-api/pull/98)).
  A head that meets the CI start rule and has no `test` run created since its Review 1 comment is a blocker of that
  head's light checks, not evidence that the budget is met. A missing run adds no runner time.

An edit, a label or the readiness of a release pull request starts only `Release source branch` (6 s for #92 on
2026-12-19). A push to `develop` tests the pushed commit, and the release pull request tests its merge with `staging`:
the inputs differ, so both runs stay.

## Reproduce a total

1. Identify the change by branch, SHA and time. Include the runs of the release pull request it opens or updates and
   every automatic follow-up, matched by event, pull request number, head, base and time. A SHA alone can include runs
   of other branches and events. For a dispatch after Review 1, read the first attempt's `triggering_actor` and count
   a person's dispatch separately as manual.
2. Fetch all pages of jobs of the first attempt of each automatic run. Count each job ID once. Include failures and
   time spent before cancellation. Queue time, skipped jobs and jobs without a runner contribute zero. Report
   unfinished or held work as partial. List manual runs and re-runs (attempt 2 and later) separately.
3. Sum each assigned job's `completed_at - started_at` in seconds, including overlaps, and compare the sum with 600.

```bash
set -euo pipefail
for run in 50354719739 50354719807 50354719816 50354727055 50354727107; do
  gh api --paginate "repos/DFXswiss/front-api/actions/runs/$run/attempts/1/jobs?per_page=100" --jq '.jobs[]' || exit 1
done | jq -s '
  unique_by(.id)
  | if any(.status != "completed") then error("incomplete jobs") else . end
  | map(select(.conclusion != "skipped" and (.runner_id // 0) > 0))
  | map((.completed_at | fromdateiso8601) - (.started_at | fromdateiso8601))
  | add'
```

The result is 215 runner-seconds, the develop push above. A new measurement replaces its entry in
`test/ci-budget.js` and its row here together.
