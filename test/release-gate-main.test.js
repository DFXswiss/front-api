'use strict';
// Behaviour of the release gate (.github/workflows/release-gate-main.yml,
// CONTRIBUTING.md, Test and review protocol): arm release_gate_main of
// test/test-a38-guard.sh. It runs the gate's step, as written in the workflow,
// against a fake `gh` and checks which check run it writes on the head:
// success only when the head is this repository's staging, the newest counted
// release review record and Cloudflare security review record of that head
// say pass (counted: an unedited comment, not posted through an App, of a
// human user on the recorder list of the default branch with write access),
// and the newest completed Full-stack E2E run that resolved front-api to that
// head succeeded; failure in every other case, an evaluation error included;
// nothing for a pull request whose base is not main. The job conditions,
// triggers, the sweep and the groups are checked in test/ci-start-rule.test.js.
//
// Run directly, it also proves every condition with a mutation matrix: each
// mutation alone, applied to a copy of the workflow, must make a case fail
// (`RELEASE_GATE_MATRIX=1 node test/release-gate-main.test.js` prints it).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const YAML = require('yaml');

const repoRoot = path.resolve(__dirname, '..');
const WORKFLOW = path.join(repoRoot, '.github', 'workflows', 'release-gate-main.yml');
const REPO = 'DFXswiss/front-api';
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const APP_SHA = 'c'.repeat(40);
const MARKER = 'A38-RELEASE-RECORD:v1';

const record = (kind, { head = HEAD, result = 'pass', extra = '' } = {}) =>
  `Release record\n\n<!-- ${MARKER} {"kind":"${kind}","head":"${head}","result":"${result}"${extra}} -->`;
const releaseReview = (o) => record('release-review', o);
const securityReview = (o) => record('cloudflare-security-review', o);
let nextId = 100;
const comment = (body, { association = 'MEMBER', login = 'alice', type = 'User', created = null, edited = false, app = null } = {}) => {
  nextId += 1;
  const createdAt = created ?? `2026-12-12T10:${String(nextId % 60).padStart(2, '0')}:00Z`;
  return {
    id: nextId,
    body,
    author_association: association,
    user: { login, type },
    created_at: createdAt,
    // an edited comment has a later updated_at; a comment posted through an App names it
    updated_at: edited ? '2026-12-12T23:59:00Z' : createdAt,
    performed_via_github_app: app,
  };
};
const prJson = ({ state = 'open', base = 'main', ref = 'staging', repo = REPO, sha = HEAD } = {}) => ({
  number: 5,
  state,
  base: { ref: base },
  head: { sha, ref, repo: repo === null ? null : { full_name: repo } },
});
const PERM = {
  write: { permission: 'write' },
  maintain: { permission: 'maintain' },
  admin: { permission: 'admin' },
  read: { permission: 'read' },
};
// A run of Full-stack E2E and the log of its job "Resolve heads".
const run = ({ id = 9001, conclusion = 'success', branch = 'develop', repo = 'DFXswiss/app', frontApi = HEAD, resolve = 'success', target = 'staging' } = {}) => ({
  // created_at follows the id: a higher id is a newer run
  run: { id, conclusion, created_at: `2026-12-12T11:${String(id % 60).padStart(2, '0')}:00Z`, head_branch: branch, head_repository: { full_name: repo }, html_url: `https://github.com/DFXswiss/app/actions/runs/${id}` },
  jobs: [
    { id: id * 10, name: 'Resolve heads', conclusion: resolve },
    { id: id * 10 + 1, name: 'Full-stack E2E', conclusion: 'success' },
  ],
  log: [
    `2026-12-12T11:00:00.0000000Z ##[group]Run set -euo pipefail`,
    '2026-12-12T11:00:00.0000000Z echo "Branch ${BRANCH}: app ${app}, API ${api}, wallet-api ${wallet_api}, front-api ${front_api}"',
    `2026-12-12T11:00:05.0000000Z Branch ${target}: app ${APP_SHA}, API ${APP_SHA}, wallet-api ${APP_SHA}, front-api ${frontApi}\r`,
  ].join('\n'),
});

const ALL = () => [comment(releaseReview()), comment(securityReview())];
const SUCCESS = { conclusion: 'success' };
const FAILURE = { conclusion: 'failure' };

const CASES = [
  { name: 'all three conditions on the head pass', comments: ALL(), runs: [run()], expect: SUCCESS, summary: /release review pass, Cloudflare security review pass, Full-stack E2E https:\/\/github\.com\/DFXswiss\/app\/actions\/runs\/9001/ },
  // only a human GitHub user (type User) counts: a bot or App record is refused,
  // also with a trusted association and a write permission on file
  // (on the recorder list, so only the account type decides)
  { name: 'records of the platform App dfx-agent[bot] are refused', recorders: ['alice', 'dfx-agent[bot]'], comments: [comment(releaseReview(), { association: 'CONTRIBUTOR', login: 'dfx-agent[bot]', type: 'Bot' }), comment(securityReview(), { association: 'MEMBER', login: 'dfx-agent[bot]', type: 'Bot' })], perms: { 'dfx-agent[bot]': PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: no record; Cloudflare security review of a+: no record/ },
  { name: 'a later App record does not override a human pass', recorders: ['alice', 'dfx-agent[bot]'], comments: [...ALL(), comment(releaseReview({ result: 'fail' }), { association: 'MEMBER', login: 'dfx-agent[bot]', type: 'Bot' })], perms: { alice: PERM.write, 'dfx-agent[bot]': PERM.write }, runs: [run()], expect: SUCCESS },
  { name: 'an Organization account is refused', recorders: ['alice', 'some-org'], comments: [comment(releaseReview(), { login: 'some-org', type: 'Organization' }), comment(securityReview())], perms: { alice: PERM.write, 'some-org': PERM.write }, runs: [run()], expect: FAILURE },
  { name: 'a private member (CONTRIBUTOR) with write counts', recorders: ['bob'], comments: [comment(releaseReview(), { association: 'CONTRIBUTOR', login: 'bob' }), comment(securityReview(), { association: 'CONTRIBUTOR', login: 'bob' })], perms: { bob: PERM.write }, runs: [run()], expect: SUCCESS },
  // the recorder list of the default branch (.github/release-recorders.json)
  { name: 'a writer who is not on the recorder list does not count and says why', recorders: ['bob'], comments: ALL(), perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, stdout: /The release-review record of alice does not count: alice is not on \.github\/release-recorders\.json of develop/ },
  { name: 'the recorder list is matched without case', recorders: ['ALICE'], comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'an empty recorder list lets no record count', recorders: [], comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'a missing recorder list lets no record count', recorders: null, comments: ALL(), runs: [run()], expect: FAILURE, stdout: /develop has no \.github\/release-recorders\.json; no release record counts/ },
  { name: 'a recorder list that is no list lets no record count', recordersRaw: '{"recorders":"alice"}', comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'a recorder file that is no JSON fails closed', recordersRaw: 'alice', comments: ALL(), runs: [run()], expect: FAILURE, exit: 1 },
  { name: 'a recorder list on the pull request head does not count', recorders: [], headRecorders: ['alice'], comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'a failed read of the recorder list fails closed', comments: ALL(), runs: [run()], fake: 'recorders-down', expect: FAILURE, exit: 1 },
  // edited records and records posted through an App
  { name: 'an edited record does not count (a correction is a new comment)', comments: [comment(releaseReview(), { edited: true }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: no record/ },
  { name: 'a later new record corrects an edited one', comments: [comment(releaseReview({ result: 'fail' }), { edited: true }), comment(securityReview()), comment(releaseReview())], runs: [run()], expect: SUCCESS },
  { name: 'a record posted through an App does not count', comments: [comment(releaseReview(), { app: { slug: 'some-app' } }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: no record/ },
  { name: 'a maintainer counts', comments: ALL(), perms: { alice: PERM.maintain }, runs: [run()], expect: SUCCESS },
  { name: 'an admin counts', comments: ALL(), perms: { alice: PERM.admin }, runs: [run()], expect: SUCCESS },
  { name: 'spaced record JSON counts', comments: [comment(releaseReview().replace('{"kind":', '{ "kind": ')), comment(securityReview())], runs: [run()], expect: SUCCESS },
  { name: 'an E2E run from staging of the app with target branch main counts', comments: ALL(), runs: [run({ branch: 'staging', target: 'main' })], expect: SUCCESS },
  { name: 'the matching run is found among others', comments: ALL(), runs: [run({ id: 1, frontApi: OTHER }), run({ id: 2 })], expect: SUCCESS, summary: /runs\/2\./ },
  // the release review
  { name: 'no release review fails', comments: [comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: no record/ },
  { name: 'a failed release review fails', comments: [comment(releaseReview({ result: 'fail' })), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: fail/ },
  { name: 'a release review of an older head fails', comments: [comment(releaseReview({ head: OTHER })), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: no record/ },
  { name: 'a later fail overrides an earlier pass', comments: [comment(releaseReview()), comment(securityReview()), comment(releaseReview({ result: 'fail' }))], runs: [run()], expect: FAILURE },
  { name: 'a later pass overrides an earlier fail', comments: [comment(releaseReview({ result: 'fail' })), comment(securityReview()), comment(releaseReview())], runs: [run()], expect: SUCCESS },
  { name: 'the newest record decides by time, not by list order', comments: [comment(releaseReview({ result: 'fail' }), { created: '2026-12-12T12:00:00Z' }), comment(releaseReview(), { created: '2026-12-12T09:00:00Z' }), comment(securityReview())], runs: [run()], expect: FAILURE },
  // the Cloudflare security review
  { name: 'no Cloudflare security review fails', comments: [comment(releaseReview())], runs: [run()], expect: FAILURE, summary: /Cloudflare security review of a+: no record/ },
  { name: 'a failed Cloudflare security review fails', comments: [comment(releaseReview()), comment(securityReview({ result: 'fail' }))], runs: [run()], expect: FAILURE, summary: /Cloudflare security review of a+: fail/ },
  { name: 'a Cloudflare security review of an older head fails', comments: [comment(releaseReview()), comment(securityReview({ head: OTHER }))], runs: [run()], expect: FAILURE },
  { name: 'two release reviews do not stand for a security review', comments: [comment(releaseReview()), comment(releaseReview())], runs: [run()], expect: FAILURE },
  // who may post a record
  { name: 'a recorder with read permission does not count and says why', recorders: ['alice', 'carol'], comments: [comment(releaseReview(), { login: 'carol' }), comment(securityReview())], perms: { alice: PERM.write, carol: PERM.read }, runs: [run()], expect: FAILURE, stdout: /The release-review record of carol has no write, maintain or admin permission behind it/ },
  { name: 'an author association NONE does not count', comments: [comment(releaseReview(), { association: 'NONE' }), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'another App does not count', recorders: ['alice', 'other-app[bot]'], comments: [comment(releaseReview(), { association: 'NONE', login: 'other-app[bot]', type: 'Bot' }), comment(securityReview())], runs: [run()], expect: FAILURE },
  ...['github-actions[bot]', 'renovate[bot]', 'dependabot[bot]'].map((login) => ({ name: `${login} with association MEMBER does not count`, recorders: ['alice', login], comments: [comment(releaseReview(), { login, type: 'Bot' }), comment(securityReview())], perms: { alice: PERM.write, [login]: PERM.write }, runs: [run()], expect: FAILURE })),
  { name: 'a failed permission read fails closed', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, runs: [run()], expect: FAILURE, exit: 1, summary: /stopped with exit/ },
  // the record format
  { name: 'a record without the marker does not count', comments: [comment(releaseReview().replace(MARKER, 'A38-RELEASE:v1')), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'two markers in one comment do not count', comments: [comment(`${releaseReview()}\n${releaseReview()}`), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'an extra key does not count', comments: [comment(releaseReview({ extra: ',"note":"x"' })), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'an unknown kind does not count', comments: [comment(releaseReview()), comment(record('code-review'))], runs: [run()], expect: FAILURE, summary: /Cloudflare security review of a+: no record/ },
  { name: 'a newest record with another result than pass fails', comments: [comment(releaseReview()), comment(securityReview()), comment(releaseReview({ result: 'passed' }))], runs: [run()], expect: FAILURE, summary: /release review of a+: passed/ },
  { name: 'a short head does not count', comments: [comment(releaseReview({ head: 'a'.repeat(39) })), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'broken JSON does not count', comments: [comment(releaseReview().replace('"result"', 'result')), comment(securityReview())], runs: [run()], expect: FAILURE },
  // the heavy suite
  { name: 'no E2E run fails', comments: ALL(), runs: [], expect: FAILURE, summary: /Full-stack E2E of DFXswiss\/app with front-api at a+: no completed run/ },
  { name: 'an E2E run of another front-api commit fails', comments: ALL(), runs: [run({ frontApi: OTHER })], expect: FAILURE },
  { name: 'a failed E2E run fails', comments: ALL(), runs: [run({ conclusion: 'failure' })], expect: FAILURE, summary: /the newest run https:\/\/github\.com\/DFXswiss\/app\/actions\/runs\/9001 ended failure/ },
  // the newest completed run for the head decides (listed oldest first here;
  // the gate sorts by time): a later failure withdraws a success
  { name: 'a newer failed E2E run withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure' })], expect: FAILURE, summary: /runs\/20 ended failure/ },
  { name: 'a newer successful E2E run replaces an older failure', comments: ALL(), runs: [run({ id: 10, conclusion: 'failure' }), run({ id: 20 })], expect: SUCCESS, summary: /runs\/20\./ },
  { name: 'a newer cancelled E2E run withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'cancelled' })], expect: FAILURE },
  { name: 'a newer failed E2E run of another front-api commit does not matter', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure', frontApi: OTHER })], expect: SUCCESS },
  { name: 'an E2E run from a feature branch of the app fails', comments: ALL(), runs: [run({ branch: 'feature-x' })], expect: FAILURE },
  { name: 'an E2E run of a fork fails', comments: ALL(), runs: [run({ repo: 'someone/app' })], expect: FAILURE },
  { name: 'an E2E run whose Resolve heads did not succeed fails', comments: ALL(), runs: [run({ resolve: 'failure' })], expect: FAILURE },
  { name: 'a failed read of the E2E runs fails closed', comments: ALL(), runs: [run()], fake: 'runs-down', expect: FAILURE, exit: 1 },
  { name: 'a failed read of the E2E log fails closed', comments: ALL(), runs: [run()], fake: 'log-down', expect: FAILURE, exit: 1 },
  // the pull request
  { name: 'a head other than staging fails', pr: prJson({ ref: 'feature-x' }), comments: ALL(), runs: [run()], expect: FAILURE, summary: /not DFXswiss\/front-api:staging/ },
  { name: 'a head Staging (case variant) fails', pr: prJson({ ref: 'Staging' }), comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'a fork head staging fails', pr: prJson({ repo: 'someone/front-api' }), comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'a pull request into develop gets no check run', pr: prJson({ base: 'develop', ref: 'feature-x' }), comments: ALL(), runs: [run()], expect: null, stdout: /targets develop, not main/ },
  { name: 'a release pull request into staging gets no check run', pr: prJson({ base: 'staging', ref: 'develop' }), comments: ALL(), runs: [run()], expect: null },
  { name: 'a closed pull request gets no check run', pr: prJson({ state: 'closed' }), comments: ALL(), runs: [run()], expect: null },
  { name: 'a pull request number that is no number fails without a check run', prNumber: '5;x', comments: ALL(), runs: [run()], expect: null, exit: 1 },
  { name: 'a head that is no SHA fails without a check run', pr: prJson({ sha: 'nope' }), comments: ALL(), runs: [run()], expect: null, exit: 1 },
];

// The fake gh: answers the API reads from files, records the check-run writes.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
[ "$1" = api ] || { echo "unexpected gh $*" >&2; exit 2; }
shift
method=GET jq_expr="" paginate="" path="" fields=()
while [ $# -gt 0 ]; do
  case "$1" in
    -X | --method) method=$2; shift 2 ;;
    --jq | -q) jq_expr=$2; shift 2 ;;
    --paginate) paginate=1; shift ;;
    -f | -F) fields+=("$2"); shift 2 ;;
    -*) echo "unexpected flag $1" >&2; exit 2 ;;
    *) path=$1; shift ;;
  esac
done
out() { if [ -n "$jq_expr" ]; then jq -r "$jq_expr" "$1"; else cat "$1"; fi; }
case "$method:$path" in
  POST:repos/DFXswiss/front-api/check-runs)
    printf '%s\\n' "POST \${fields[*]}" >>"$FAKE_DIR/checks.log"
    echo '{"id":4242}' >"$FAKE_DIR/created.json"
    out "$FAKE_DIR/created.json" ;;
  PATCH:repos/DFXswiss/front-api/check-runs/4242)
    for f in "\${fields[@]}"; do printf '%s\\n' "$f"; done | jq -R 'capture("^(?<k>[^=]+)=(?<v>.*)$")' | jq -sc 'map({(.k): .v}) | add' >>"$FAKE_DIR/patches.log" ;;
  GET:repos/DFXswiss/front-api/pulls/5) out "$FAKE_DIR/pr.json" ;;
  GET:repos/DFXswiss/front-api/issues/5/comments) [ -n "$paginate" ] || exit 3; cat "$FAKE_DIR/comments.json" ;;
  GET:repos/DFXswiss/front-api/collaborators/*/permission)
    login=\${path#repos/DFXswiss/front-api/collaborators/}
    login=\${login%/permission}
    [ -f "$FAKE_DIR/perm-$login.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/perm-$login.json" ;;
  GET:repos/DFXswiss/front-api) echo '{"default_branch":"develop"}' >"$FAKE_DIR/repo.json"; out "$FAKE_DIR/repo.json" ;;
  # the recorder list: of the default branch, or (any other ref or none) of the head
  GET:"repos/DFXswiss/front-api/contents/.github/release-recorders.json?ref=develop")
    [ "\${FAKE_MODE:-}" != recorders-down ] || { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    [ -f "$FAKE_DIR/recorders.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/recorders.json" ;;
  GET:repos/DFXswiss/front-api/contents/.github/release-recorders.json*)
    [ -f "$FAKE_DIR/recorders-head.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/recorders-head.json" ;;
  GET:repos/DFXswiss/front-api/commits/$FAKE_HEAD) echo '{"commit":{"committer":{"date":"2026-12-12T09:00:00Z"}}}' >"$FAKE_DIR/commit.json"; out "$FAKE_DIR/commit.json" ;;
  GET:"repos/DFXswiss/app/actions/workflows/full-stack-e2e.yml/runs?event=workflow_dispatch&status=completed&created=%3E%3D2026-12-12T09:00:00Z&per_page=30")
    [ "\${FAKE_MODE:-}" != runs-down ] || { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    out "$FAKE_DIR/runs.json" ;;
  GET:repos/DFXswiss/app/actions/runs/*/jobs?per_page=100)
    id=\${path#repos/DFXswiss/app/actions/runs/}
    id=\${id%/jobs?per_page=100}
    out "$FAKE_DIR/jobs-$id.json" ;;
  GET:repos/DFXswiss/app/actions/jobs/*/logs)
    [ "\${FAKE_MODE:-}" != log-down ] || { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    id=\${path#repos/DFXswiss/app/actions/jobs/}
    id=\${id%/logs}
    cat "$FAKE_DIR/log-$id.txt" ;;
  *) echo "unexpected gh api $method $path" >&2; exit 2 ;;
esac
`;

function gateStep(workflowText) {
  const workflow = YAML.parse(workflowText);
  const step = workflow.jobs['release-gate'].steps[0];
  return { script: String(step.run), env: step.env };
}

function runCases(workflowText) {
  const failures = [];
  const { script, env } = gateStep(workflowText);
  for (const c of CASES) {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-'));
    fs.mkdirSync(path.join(fake, 'bin'));
    fs.writeFileSync(path.join(fake, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    fs.writeFileSync(path.join(fake, 'pr.json'), JSON.stringify(c.pr ?? prJson()));
    // the paginated answer comes as one array per page
    fs.writeFileSync(path.join(fake, 'comments.json'), c.comments.map((x) => JSON.stringify([x])).join('\n'));
    for (const [login, answer] of Object.entries(c.perms ?? { alice: PERM.write })) {
      fs.writeFileSync(path.join(fake, `perm-${login}.json`), JSON.stringify(answer));
    }
    // the recorder list of the default branch (default: alice; null: no file;
    // recordersRaw: the file text as is) and, where a case sets it, of the head;
    // the contents API answers base64 with line breaks, like GitHub
    const encode = (text) => JSON.stringify({ encoding: 'base64', content: Buffer.from(text).toString('base64').replace(/(.{60})/g, '$1\n') });
    const recorders = c.recordersRaw ?? (c.recorders === null ? null : JSON.stringify({ recorders: c.recorders ?? ['alice'] }));
    if (recorders !== null) fs.writeFileSync(path.join(fake, 'recorders.json'), encode(recorders));
    if (c.headRecorders) fs.writeFileSync(path.join(fake, 'recorders-head.json'), encode(JSON.stringify({ recorders: c.headRecorders })));
    // like GitHub's filter status=completed, the list holds runs of every
    // conclusion, in the order a case gives
    fs.writeFileSync(path.join(fake, 'runs.json'), JSON.stringify({ workflow_runs: c.runs.map((r) => r.run) }));
    for (const r of c.runs) {
      fs.writeFileSync(path.join(fake, `jobs-${r.run.id}.json`), JSON.stringify({ jobs: r.jobs }));
      fs.writeFileSync(path.join(fake, `log-${r.run.id * 10}.txt`), r.log);
    }
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${path.join(fake, 'bin')}:${process.env.PATH}`,
        FAKE_DIR: fake,
        FAKE_HEAD: HEAD,
        FAKE_MODE: c.fake ?? '',
        GH_TOKEN: 'x',
        REPO,
        PR: c.prNumber ?? '5',
        CHECK_NAME: env.CHECK_NAME,
        E2E_REPO: env.E2E_REPO,
        E2E_WORKFLOW: env.E2E_WORKFLOW,
        RECORDERS_FILE: env.RECORDERS_FILE,
      },
    });
    const read = (f) => (fs.existsSync(path.join(fake, f)) ? fs.readFileSync(path.join(fake, f), 'utf8').trim() : '');
    const created = read('checks.log');
    const patches = read('patches.log').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const exit = c.exit ?? 0;
    const why = `(exit ${result.status}; ${result.stderr.trim().split('\n').slice(-2).join(' | ')})`;
    if (result.status !== exit) failures.push(`${c.name}: exit ${result.status}, expected ${exit} ${why}`);
    if (c.stdout && !c.stdout.test(result.stdout)) failures.push(`${c.name}: output lacks ${c.stdout}`);
    if (c.expect === null) {
      if (created || patches.length > 0) failures.push(`${c.name}: wrote a check run, expected none`);
    } else {
      // first the check run in progress on exactly the head, then exactly one completion
      if (created !== `POST name=Release gate (main) head_sha=${HEAD} status=in_progress`) failures.push(`${c.name}: the check run in progress was ${JSON.stringify(created)} ${why}`);
      if (patches.length !== 1) {
        failures.push(`${c.name}: ${patches.length} completions of the check run, expected 1 ${why}`);
      } else {
        const [p] = patches;
        if (p.status !== 'completed' || p.conclusion !== c.expect.conclusion) failures.push(`${c.name}: completed ${p.status}/${p.conclusion}, expected completed/${c.expect.conclusion} (${p['output[summary]']}) ${why}`);
        if (c.summary && !c.summary.test(p['output[summary]'] ?? '')) failures.push(`${c.name}: summary lacks ${c.summary} (${p['output[summary]']})`);
      }
    }
    fs.rmSync(fake, { recursive: true, force: true });
  }
  return failures;
}

// Each condition of the gate removed or weakened alone must make a case fail.
const MUTATIONS = [
  { id: 'no-head-ref-check', from: '[ "$head_ref" != "staging" ] || ', to: '' },
  { id: 'no-head-repo-check', from: ' || [ "$head_repo" != "$REPO" ]', to: '' },
  { id: 'no-release-review', from: 'if [ "$release_review" != "pass" ]; then', to: 'if false; then' },
  { id: 'no-security-review', from: 'if [ "$security_review" != "pass" ]; then', to: 'if false; then' },
  { id: 'no-heavy-suite', from: 'missing+=("Full-stack E2E of ${E2E_REPO} with front-api at ${head_sha}: no completed run")', to: 'true' },
  // the recorder list of the default branch
  { id: 'recorders-any', from: 'if [[ "$recorders" != *" ${login,,} "* ]]; then', to: 'if false; then' },
  { id: 'recorders-empty-open', from: 'if [[ "$recorders" != *" ${login,,} "* ]]; then', to: 'if [ "$recorders" != " " ] && [[ "$recorders" != *" ${login,,} "* ]]; then' },
  { id: 'recorders-case-sensitive', from: 'recorders="${recorders}${recorder,,} "', to: 'recorders="${recorders}${recorder} "' },
  { id: 'recorders-from-head', from: '?ref=${default_branch}"', to: '"' },
  { id: 'recorders-read-error-ignored', from: '            cat "$workdir/recorders.err" >&2\n            exit 1\n', to: '            true\n' },
  // edited records and records posted through an App
  { id: 'record-edited-counts', from: 'select(.updated_at == .created_at and ', to: 'select(' },
  { id: 'record-app-posted-counts', from: ' and .performed_via_github_app == null)', to: ')' },
  { id: 'record-any-head', from: '[ "$head" = "$head_sha" ] || continue', to: 'true' },
  { id: 'record-any-association', from: ' and (.author_association == "OWNER" or .author_association == "MEMBER" or .author_association == "COLLABORATOR" or .author_association == "CONTRIBUTOR"))', to: ')' },
  { id: 'record-bot-counts', from: 'select(.user.type == "User" and ', to: 'select((.user.type == "User" or .user.type == "Bot") and ' },
  { id: 'record-app-allowlisted', from: 'select(.user.type == "User" and ', to: 'select((.user.type == "User" or .user.login == "dfx-agent[bot]") and ' },
  { id: 'record-not-bot-only', from: 'select(.user.type == "User" and ', to: 'select(.user.type != "Bot" and ' },
  { id: 'record-no-permission-read', from: '[ "$permission" -eq 0 ]', to: 'false' },
  { id: 'record-read-permission-counts', from: 'select(. == "admin" or . == "maintain" or . == "write")', to: 'select(. != "none")' },
  { id: 'record-first-wins', from: 'release-review) release_review=$result ;;', to: 'release-review) release_review=${release_review:-$result} ;;' },
  { id: 'record-list-order', from: 'sort_by(.created_at, .id) | .[]', to: '.[]' },
  { id: 'record-several-markers', from: 'select(length == 1)', to: 'select(length >= 1)' },
  { id: 'record-extra-keys', from: ' and (keys == ["head", "kind", "result"])', to: '' },
  { id: 'record-any-kind', from: 'cloudflare-security-review) security_review=$result ;;', to: '*) security_review=$result ;;' },
  { id: 'record-pass-like', from: 'if [ "$release_review" != "pass" ]; then', to: 'if [[ "$release_review" != pass* ]]; then' },
  { id: 'e2e-any-front-api', from: 'front-api ${head_sha}\\$', to: 'front-api [0-9a-f]{40}\\$' },
  { id: 'e2e-any-conclusion', from: 'elif [ "$e2e_conclusion" != "success" ]; then', to: 'elif false; then' },
  { id: 'e2e-oldest-decides', from: '.workflow_runs | sort_by(.created_at) | reverse | .[]', to: '.workflow_runs | .[]' },
  { id: 'e2e-any-success-counts', from: '.workflow_runs | sort_by(.created_at) | reverse | .[]', to: '.workflow_runs | sort_by(.conclusion != "success") | .[]' },
  { id: 'e2e-any-branch', from: ' and (.head_branch == "develop" or .head_branch == "staging" or .head_branch == "main")', to: '' },
  { id: 'e2e-any-repo', from: 'select(.head_repository.full_name == $repo and ', to: 'select(true and ' },
  { id: 'e2e-resolve-any-conclusion', from: 'select(.name == "Resolve heads" and .conclusion == "success")', to: 'select(.name == "Resolve heads")' },
  { id: 'no-in-progress-first', from: '-f status=in_progress', to: '-f status=completed -f conclusion=success' },
  { id: 'error-leaves-pass', from: 'finish failure "The evaluation stopped"', to: 'finish success "The evaluation stopped"' },
  { id: 'no-exit-trap', from: 'trap on_exit EXIT', to: 'true' },
  { id: 'base-any', from: 'if [ "$base_ref" != "main" ]; then', to: 'if false; then' },
  { id: 'closed-judged', from: 'if [ "$state" != "open" ]; then', to: 'if false; then' },
];

function runMutations(text) {
  const failures = [];
  const rows = [];
  for (const m of MUTATIONS) {
    if (!text.includes(m.from)) {
      failures.push(`mutation ${m.id} not applied: '${m.from}' is not in the workflow`);
      continue;
    }
    const caught = runCases(text.replace(m.from, m.to));
    rows.push(`${m.id}: ${caught[0] ?? 'NOT CAUGHT'}`);
    if (caught.length === 0) failures.push(`mutation ${m.id} makes no case fail`);
  }
  return { failures, rows };
}

module.exports = { runCases, runMutations, CASES, MUTATIONS };

if (require.main === module) {
  const text = fs.readFileSync(process.argv[2] ?? WORKFLOW, 'utf8');
  const problems = runCases(text).map((p) => `release_gate_main: ${p}`);
  if (problems.length === 0 && process.argv[2] === undefined) {
    const { failures, rows } = runMutations(text);
    problems.push(...failures.map((p) => `release_gate_main: ${p}`));
    if (process.env.RELEASE_GATE_MATRIX) for (const row of rows) console.log(row);
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL: ${p}`);
    process.exit(1);
  }
  console.log('ok front-api release gate (main)');
}
