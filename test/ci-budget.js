'use strict';
// The default CI budget (CONTRIBUTING.md, "Default CI budget"; docs/ci-runner-budget.md): all automatic CI that one
// push to develop, staging or main, or one update of a pull request into one of them, starts may use at most 600
// runner-seconds, summed over every job of every run it starts, release pull request runs and automatic follow-ups
// included. Its test is test/ci-budget.test.js (arm ci_budget of test/test-a38-guard.sh).
//
// CHANGES records real changes of those branches with every run GitHub started for them. Method (docs/ci-runner-
// budget.md, "Reproduce a total"): GitHub REST API, read on 2026-12-19. GET /repos/DFXswiss/front-api/actions/runs?
// head_sha=<sha> gives the runs of the commit; a run belongs to the change by its event, branch, time and pull request
// (a run of the same commit on another branch or from another event is not counted). GET /actions/runs/<id>/attempts/1/
// jobs?per_page=100 gives the jobs of the first attempt; a job counts completed_at - started_at when a runner took it,
// a skipped job or one without a runner counts 0, and each job ID counts once. Queue time, re-runs (attempt 2 and
// later) and runs a person started by hand are not counted. A job is [job ID, seconds]; seconds null means the job did
// not run yet (a held run) or was not measured, and such a change has no total.
//
// `missing` names the workflows the current workflow files start for the change (WORKFLOWS of test/ci-workflows.js)
// that have no run in the recording, with the reason. A change with a missing workflow, a held run or an unmeasured job
// is `unknown`: its recorded seconds prove nothing about the budget. A value is the measurement of one run, never a
// limit: runner speed varies and a run's work depends on its change.
const { WORKFLOWS } = require('./ci-workflows.js');

const BUDGET_SECONDS = 600;
const BRANCHES = ['develop', 'staging', 'main'];
// The release pull request a push to a branch opens or updates (Auto Release PR keeps it open).
const RELEASE_TARGET = { develop: 'staging', staging: 'main' };

const CHANGES = [
  {
    id: 'develop-6160330f',
    kind: 'push',
    branch: 'develop',
    sha: '6160330f258efc1f1516395db8a1fbc0771e44c1',
    at: '2026-12-18T17:55:32Z',
    what: 'push to develop; release pull request #92 (develop -> staging) synchronize',
    runs: [
      { run: 50354719739, file: 'test.yml', event: 'push', jobs: [[155340911405, 84]] },
      { run: 50354719807, file: 'front-api-dev.yaml', event: 'push', jobs: [[155340911339, 26]] },
      { run: 50354719816, file: 'auto-release-pr.yaml', event: 'push', jobs: [[155340911269, 6]] },
      { run: 50354727055, file: 'test.yml', event: 'pull_request', pr: 92, jobs: [[155340938016, 93]] },
      { run: 50354727107, file: 'release-source-branch.yml', event: 'pull_request', pr: 92, jobs: [[155340938600, 6]] },
    ],
    missing: [],
  },
  {
    id: 'staging-60bf5b40',
    kind: 'push',
    branch: 'staging',
    sha: '60bf5b4031eab8843ce0e6c61d931d0b44a7da93',
    at: '2026-12-19T08:55:06Z',
    what: 'merge of release pull request #92 into staging; release pull request #99 (staging -> main) opened',
    runs: [
      { run: 50467757888, file: 'test.yml', event: 'push', jobs: [[155721642531, 95]] },
      { run: 50467757942, file: 'front-api-stg.yaml', event: 'push', jobs: [[155721642892, 18]] },
      { run: 50467757948, file: 'auto-release-pr.yaml', event: 'push', jobs: [[155721642910, 7]] },
      // Opened with GITHUB_TOKEN: GitHub holds both runs for approval (action_required, no job yet).
      { run: 50467782076, file: 'test.yml', event: 'pull_request', pr: 99, held: true, jobs: [] },
      { run: 50467782027, file: 'release-source-branch.yml', event: 'pull_request', pr: 99, held: true, jobs: [] },
    ],
    missing: [],
  },
  {
    id: 'main-c757eb92',
    kind: 'push',
    branch: 'main',
    sha: 'c757eb92829b55e1fb9aaa251878bb36d2e666ea',
    at: '2026-12-15T03:37:30Z',
    what: 'merge of the release into main, before core-publish.yaml reached main',
    runs: [
      { run: 49456488566, file: 'test.yml', event: 'push', jobs: [[152242697819, 159]] },
      { run: 49456488734, file: 'front-api-prd.yaml', event: 'push', jobs: [[152242698121, 21]] },
    ],
    missing: [
      {
        file: 'core-publish.yaml',
        why: 'not on main at this push; it has no run yet, so its first push to main (release pull request #99) measures it',
      },
    ],
  },
  {
    id: 'develop-pr-68899f3d',
    kind: 'PR after Review 1',
    branch: 'develop',
    sha: '68899f3d3db3cd3018cb245a4251e573ea12efba',
    at: '2026-12-15T13:58:07Z',
    what: 'pull request #82 into develop, one head; two dispatches of the retired in-repository gate (github-actions[bot])',
    runs: [
      { run: 49556991418, file: 'test.yml', event: 'workflow_dispatch', pr: 82, jobs: [[152586149364, 131]] },
      { run: 49557718727, file: 'test.yml', event: 'workflow_dispatch', pr: 82, jobs: [[152588698358, 156]] },
    ],
    missing: [],
  },
  {
    id: 'develop-pr-3ee196d1',
    kind: 'PR after Review 1',
    branch: 'develop',
    sha: '3ee196d1cd9f996330e39455cba360b9764da84b',
    at: '2026-12-18T19:38:53Z',
    what: 'pull request #98 into develop (not a draft), defect-free Review 1 of this head; no run of test.yml since',
    runs: [],
    missing: [
      {
        file: 'test.yml',
        why: 'no dispatch since the Review 1 comment: develop has no lifecycle.light_workflows yet (#98), a blocker',
      },
    ],
  },
];

// The workflow files the current WORKFLOWS start for a change: on a push the files with `push` in the branch cell and
// the files with `PR` or `release PR` in the cell of the release target; after Review 1 the files with
// `PR after Review 1` in the develop cell.
function expectedFiles(change, workflows = WORKFLOWS) {
  const has = (branch, labels) =>
    Object.keys(workflows)
      .filter((file) => (workflows[file][branch] ?? '').split(' + ').some((l) => labels.includes(l)))
      .sort();
  if (change.kind === 'PR after Review 1') return has(change.branch, ['PR after Review 1']);
  const target = RELEASE_TARGET[change.branch];
  const files = new Set(has(change.branch, ['push']));
  if (target) for (const file of has(target, ['PR', 'release PR'])) files.add(file);
  return [...files].sort();
}

// The errors of the recording against the workflow files: a workflow the files start that the change neither ran nor
// names in `missing`, or a run or `missing` entry of a workflow the files no longer start for it.
function coverageErrors(change, workflows = WORKFLOWS) {
  const want = expectedFiles(change, workflows);
  const recorded = [...new Set([...change.runs.map((r) => r.file), ...change.missing.map((m) => m.file)])].sort();
  const errors = [];
  for (const file of want) if (!recorded.includes(file)) errors.push(`${change.id}: ${file} starts but is not recorded`);
  for (const file of recorded) if (!want.includes(file)) errors.push(`${change.id}: ${file} is recorded but no longer starts`);
  return errors;
}

// The status of a change: { status: 'ok' | 'over', seconds } when every job is measured and nothing is missing, else
// { status: 'unknown', seconds: the measured part, reasons }. An unknown time is never zero.
function statusOf(change, budget = BUDGET_SECONDS) {
  const reasons = [];
  const ids = new Set();
  let seconds = 0;
  for (const run of change.runs) {
    if (run.held) reasons.push(`run ${run.run} is held for approval`);
    for (const job of run.jobs) {
      const [id, s] = Array.isArray(job) ? job : [];
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`run ${run.run} of ${change.id} has an invalid job ${JSON.stringify(job)}`);
      if (ids.has(id)) throw new Error(`job ${id} of ${change.id} is counted twice`);
      ids.add(id);
      if (s === null) reasons.push(`job ${id} has no measured runner time`);
      else if (!Number.isSafeInteger(s) || s < 0) throw new Error(`job ${id} of ${change.id} has an invalid time ${JSON.stringify(s)}`);
      else seconds += s;
    }
  }
  for (const m of change.missing) reasons.push(`${m.file} has no run: ${m.why}`);
  if (reasons.length > 0) return { status: 'unknown', seconds, reasons };
  return { status: seconds > budget ? 'over' : 'ok', seconds };
}

module.exports = { BRANCHES, BUDGET_SECONDS, CHANGES, RELEASE_TARGET, coverageErrors, expectedFiles, statusOf };
