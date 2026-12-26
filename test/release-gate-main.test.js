'use strict';
// The release gate of main: the workflow release-gate-main.yml, and scripts/release-gate-main.sh against recorded
// answers of GitHub through a stand-in `gh` (arm release_gate of test/test-release-source-branch.sh). It needs bash and
// jq, as the GitHub runner has them.

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const YAML = require('yaml');

const root = path.resolve(__dirname, '..');
const HEAD = 'a'.repeat(40);
const RUN_URL = 'https://example.com/run';
const RUNS = 'release gate / heavy test runs';
const TIMES = 'release gate / response times';
const HOUR = 3_600_000;
const at = (ms) => `${new Date(Date.now() + ms).toISOString().slice(0, 19)}Z`;

// gh api: the pull requests, the archive of a head, the statuses of a commit, and the statuses it posts.
const GH = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const data = (name) => process.env.GH_DATA + '/' + name;
const url = args.find((arg) => arg.startsWith('repos/'));
if (args.includes('POST')) fs.appendFileSync(data('posted'), JSON.stringify([url, ...args.filter((arg) => arg.includes('=')).sort()]) + '\\n');
else if (url === 'repos/o/r/pulls?state=open&base=main&per_page=100') process.stdout.write(fs.readFileSync(data('pulls')));
else if (url === 'repos/o/r/tarball/${HEAD}') process.stdout.write(fs.readFileSync(data('head.tgz')));
else if (url === 'repos/o/r/commits/${HEAD}/status?per_page=100') process.stdout.write(fs.readFileSync(data('statuses')));
else process.exit(1);
`;

// Every row of the list with these values, the first one with `first`.
function rows(file, values, first = values) {
  const [header, ...lines] = fs.readFileSync(path.join(root, file), 'utf8').trimEnd().split('\n');
  return `${[header, ...lines.map((line, index) => `${line.split(',')[0]},${index ? values : first}`)].join('\n')}\n`;
}
const runs = (first) => rows('docs/test-results.csv', `${at(-HOUR)},9.0,1,pass,`, first);
const times = (first) => rows('docs/response-times.csv', `5.0,${at(-HOUR)},`, first);

// Runs the gate for a head with these lists; the statuses it posted, by context: [state, description].
function gate(t, { results = runs(), response = times(), statuses = [], pulls = [HEAD], change = () => undefined } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const head = path.join(dir, 'files', 'head');
  for (const name of ['src', 'docs', 'test']) fs.cpSync(path.join(root, name), path.join(head, name), { recursive: true });
  fs.writeFileSync(path.join(head, 'docs/test-results.csv'), results);
  fs.writeFileSync(path.join(head, 'docs/response-times.csv'), response);
  change(head);
  assert.equal(spawnSync('tar', ['-czf', path.join(dir, 'head.tgz'), '-C', path.join(dir, 'files'), 'head']).status, 0);
  change(dir);
  fs.writeFileSync(path.join(dir, 'pulls'), JSON.stringify(pulls.map((sha) => ({ head: { sha } }))));
  fs.writeFileSync(path.join(dir, 'statuses'), JSON.stringify({ statuses }));
  fs.writeFileSync(path.join(dir, 'gh'), GH, { mode: 0o755 });
  const { status, stdout, stderr } = spawnSync('bash', ['scripts/release-gate-main.sh'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GH_DATA: dir, REPO: 'o/r', RUN_URL },
  });
  assert.equal(status, 0, `${stdout}\n${stderr}`);
  const file = path.join(dir, 'posted');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n') : [];
  return Object.fromEntries(
    lines.map(JSON.parse).map(([url, context, description, state, target]) => {
      assert.equal(url, `repos/o/r/statuses/${HEAD}`);
      assert.equal(target, `target_url=${RUN_URL}`);
      assert.ok(description.length <= 'description='.length + 140, description);
      return [context.replace('context=', ''), [state.replace('state=', ''), description.replace('description=', '')]];
    }),
  );
}

test('passes a head whose rows are all green and younger than 72 hours', (t) => {
  const posted = gate(t);
  assert.deepEqual(Object.keys(posted), [TIMES, RUNS, 'release gate']);
  assert.deepEqual(posted['release gate'], ['success', `Every item of the release gate passes on ${HEAD.slice(0, 12)}.`]);
  assert.equal(posted[RUNS][0], 'success');
  assert.match(posted[TIMES][1], /^0 of \d+ endpoints due; 0 over 100 ms; 0 ignored$/);
});

test('refuses a red, a missing and an old row of either list', (t) => {
  for (const [context, lists] of [
    [RUNS, { results: runs(`${at(-HOUR)},9.0,1,fail,`) }],
    [RUNS, { results: runs('0,0,0,,') }],
    [RUNS, { results: runs(`${at(-73 * HOUR)},9.0,1,pass,`) }],
    [TIMES, { response: times('0,0,') }],
    [TIMES, { response: times(`5.0,${at(-73 * HOUR)},`) }],
  ]) {
    const posted = gate(t, lists);
    assert.equal(posted[context][0], 'failure');
    assert.match(posted[context][1], /^1 of \d+ (heavy test runs|endpoints) due/);
    assert.equal(posted[context === RUNS ? TIMES : RUNS][0], 'success');
    assert.deepEqual(posted['release gate'], [
      'failure',
      `${context.replace('release gate / ', '')}: ${posted[context][1]}`.slice(0, 140),
    ]);
  }
});

test('an ignored row holds nothing back until its time, and counts again from then on', (t) => {
  const until = at(HOUR);
  const ignored = gate(t, { results: runs(`${at(-HOUR)},9.0,1,fail,${until}`), response: times(`0,0,${until}`) });
  assert.equal(ignored['release gate'][0], 'success');
  for (const context of [RUNS, TIMES]) assert.ok(ignored[context][1].endsWith(`; 1 ignored, the first until ${until}`));

  const over = gate(t, { results: runs(`${at(-HOUR)},9.0,1,fail,${at(-1000)}`), response: times(`0,0,${at(-1000)}`) });
  for (const context of [RUNS, TIMES, 'release gate']) assert.equal(over[context][0], 'failure');
});

test('withdraws a success once a row is too old, and posts nothing that already stands', (t) => {
  const statusesOf = (posted) =>
    Object.entries(posted).map(([context, [state, description]]) => ({ context, state, description }));
  const statuses = statusesOf(gate(t));
  assert.deepEqual(gate(t, { statuses }), {});
  const posted = gate(t, { statuses, response: times(`5.0,${at(-73 * HOUR)},`) });
  assert.deepEqual(Object.keys(posted), [TIMES, 'release gate']);
  assert.equal(posted['release gate'][0], 'failure');
});

test('never passes what it cannot read', (t) => {
  const inHead = (action) => (dir) => fs.existsSync(path.join(dir, 'docs')) && action(dir);
  for (const [change, note, contexts] of [
    [inHead((dir) => fs.rmSync(path.join(dir, 'docs/test-results.csv'))), /^not judged: /, [RUNS]],
    [inHead((dir) => fs.writeFileSync(path.join(dir, 'test/heavy-runs.json'), '{')), /^not judged: /, [RUNS]],
    [inHead((dir) => fs.rmSync(path.join(dir, 'src'), { recursive: true })), /could not be read$/, [RUNS, TIMES]],
    [inHead((dir) => fs.symlinkSync('/etc/hostname', path.join(dir, 'docs/link'))), /could not be read$/, [RUNS, TIMES]],
    [(dir) => fs.rmSync(path.join(dir, 'head.tgz'), { force: true }), /could not be read$/, [RUNS, TIMES]],
  ]) {
    const posted = gate(t, { change });
    for (const context of contexts) {
      assert.equal(posted[context][0], 'failure');
      assert.match(posted[context][1], note);
    }
    assert.equal(posted['release gate'][0], 'failure');
  }
});

test('judges a head once, and nothing without a pull request into main', (t) => {
  assert.equal(Object.keys(gate(t, { pulls: [HEAD, HEAD] })).length, 3);
  assert.deepEqual(gate(t, { pulls: [] }), {});
});

test('the workflow runs the script of the default branch on a schedule and by hand', () => {
  const file = path.join(root, '.github/workflows/release-gate-main.yml');
  const workflow = YAML.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(workflow.on, { schedule: [{ cron: '*/10 * * * *' }], workflow_dispatch: null });
  assert.deepEqual(workflow.permissions, {});
  const { judge, ...others } = workflow.jobs;
  assert.deepEqual(others, {});
  assert.deepEqual(judge.permissions, { contents: 'read', 'pull-requests': 'read', statuses: 'write' });
  assert.equal(judge.if, undefined);
  assert.ok(!judge.name.toLowerCase().startsWith('release gate'));
  const [checkout, script] = judge.steps;
  assert.deepEqual(checkout.with, { ref: '${{ github.event.repository.default_branch }}', 'persist-credentials': false });
  assert.equal(script.run, 'bash scripts/release-gate-main.sh');
});
