'use strict';
// The default CI budget against the recorded changes of test/ci-budget.js (arm ci_budget of test/test-a38-guard.sh):
// the state of every branch is pinned, 600 s keeps the budget and 601 s breaks it, an unknown time is never zero, and
// a workflow that starts for a change without being recorded fails (trigger regression).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { WORKFLOWS } = require('./ci-workflows.js');
const { BRANCHES, BUDGET_SECONDS, CHANGES, coverageErrors, expectedFiles, statusOf } = require('./ci-budget.js');

const root = path.join(__dirname, '..');

test('the budget is 600 runner-seconds and every branch has a recorded push', () => {
  assert.equal(BUDGET_SECONDS, 600);
  const pushed = CHANGES.filter((c) => c.kind === 'push').map((c) => c.branch);
  assert.deepEqual([...pushed].sort(), [...BRANCHES].sort());
  assert.equal(new Set(CHANGES.map((c) => c.id)).size, CHANGES.length);
  const contributing = fs.readFileSync(path.join(root, 'CONTRIBUTING.md'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(contributing.includes('must use **at most 10 runner-minutes in total**'));
  assert.ok(contributing.includes('[docs/ci-runner-budget.md](docs/ci-runner-budget.md)'));
});

test('every recording matches the workflows the current files start', () => {
  for (const change of CHANGES) assert.deepEqual(coverageErrors(change), [], change.id);
});

test('the recorded state of each branch: measured, held or missing, never assumed', () => {
  const state = Object.fromEntries(CHANGES.map((c) => [c.id, statusOf(c)]));
  assert.deepEqual(state, {
    'develop-6160330f': { status: 'ok', seconds: 215 },
    'staging-60bf5b40': {
      status: 'unknown',
      seconds: 120,
      reasons: ['run 50467782076 is held for approval', 'run 50467782027 is held for approval'],
    },
    'main-c757eb92': {
      status: 'unknown',
      seconds: 180,
      reasons: [
        'core-publish.yaml has no run: not on main at this push; it has no run yet, so its first push to main (release pull request #99) measures it',
      ],
    },
    'develop-pr-68899f3d': { status: 'ok', seconds: 287 },
    'develop-pr-3ee196d1': {
      status: 'unknown',
      seconds: 0,
      reasons: [
        'test.yml has no run: no dispatch since the Review 1 comment: develop has no lifecycle.light_workflows yet (#98), a blocker',
      ],
    },
  });
  assert.equal(CHANGES.some((c) => statusOf(c).status === 'over'), false);
});

const change = (seconds, extra = {}) => ({
  id: 'x',
  kind: 'push',
  branch: 'main',
  sha: 'a'.repeat(40),
  runs: [
    { run: 1, file: 'test.yml', event: 'push', jobs: [[11, 500]] },
    { run: 2, file: 'front-api-prd.yaml', event: 'push', jobs: [[12, seconds]] },
    { run: 3, file: 'core-publish.yaml', event: 'push', jobs: [[13, 0], [14, 0]] },
  ],
  missing: [],
  ...extra,
});

test('600 s keeps the budget, 601 s breaks it; parallel jobs are summed', () => {
  assert.deepEqual(statusOf(change(100)), { status: 'ok', seconds: 600 });
  assert.deepEqual(statusOf(change(101)), { status: 'over', seconds: 601 });
  // Two jobs side by side count both: 500 + 50 + 25 + 26.
  const parallel = change(50);
  parallel.runs[2].jobs = [[13, 25], [14, 26]];
  assert.deepEqual(statusOf(parallel), { status: 'over', seconds: 601 });
});

test('an unmeasured job, a held run or a missing workflow makes the change unknown, never zero', () => {
  assert.deepEqual(statusOf(change(null)), {
    status: 'unknown',
    seconds: 500,
    reasons: ['job 12 has no measured runner time'],
  });
  const held = change(1);
  held.runs.push({ run: 4, file: 'test.yml', event: 'pull_request', held: true, jobs: [] });
  assert.equal(statusOf(held).status, 'unknown');
  const missing = change(1, { missing: [{ file: 'core-publish.yaml', why: 'not measured' }] });
  assert.deepEqual(statusOf(missing).reasons, ['core-publish.yaml has no run: not measured']);
  // An unknown part never lets an over-budget total pass either.
  assert.equal(statusOf(change(200, { missing: [{ file: 'x.yml', why: 'y' }] })).status, 'unknown');
});

test('invalid or repeated jobs are refused', () => {
  for (const bad of [-1, 1.5, '5']) assert.throws(() => statusOf(change(bad)), /invalid time/);
  const twice = change(1);
  twice.runs[1].jobs.push([11, 1]);
  assert.throws(() => statusOf(twice), /counted twice/);
  const noId = change(1);
  noId.runs[0].jobs = [[0, 1]];
  assert.throws(() => statusOf(noId), /invalid job/);
});

test('a workflow that starts for a change but is not recorded fails, and so does a stale one', () => {
  assert.deepEqual(coverageErrors(change(1)), []);
  const without = change(1);
  without.runs.pop();
  assert.deepEqual(coverageErrors(without), ['x: core-publish.yaml starts but is not recorded']);
  // A new push trigger on main (its cell after review of the YAML digest) demands a recording.
  const workflows = { ...WORKFLOWS, 'db-routes-pg.yml': { ...WORKFLOWS['db-routes-pg.yml'], main: 'push' } };
  assert.deepEqual(coverageErrors(change(1), workflows), ['x: db-routes-pg.yml starts but is not recorded']);
  // A workflow that stops starting leaves a stale recording.
  const stopped = { ...WORKFLOWS, 'core-publish.yaml': { ...WORKFLOWS['core-publish.yaml'], main: '—' } };
  assert.deepEqual(coverageErrors(change(1), stopped), ['x: core-publish.yaml is recorded but no longer starts']);
});

test('the expected workflows follow pushes, release pull requests and the Review 1 dispatch', () => {
  const of = (kind, branch) => expectedFiles({ kind, branch });
  assert.deepEqual(of('push', 'develop'), [
    'auto-release-pr.yaml',
    'front-api-dev.yaml',
    'release-source-branch.yml',
    'test.yml',
  ]);
  assert.deepEqual(of('push', 'staging'), [
    'auto-release-pr.yaml',
    'front-api-stg.yaml',
    'release-source-branch.yml',
    'test.yml',
  ]);
  assert.deepEqual(of('push', 'main'), ['core-publish.yaml', 'front-api-prd.yaml', 'test.yml']);
  assert.deepEqual(of('PR after Review 1', 'develop'), ['test.yml']);
});
