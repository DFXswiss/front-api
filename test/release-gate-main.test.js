'use strict';
// Behaviour of the release gate (.github/workflows/release-gate-main.yml,
// CONTRIBUTING.md, Test and review protocol): arm release_gate_main of
// test/test-a38-guard.sh. It runs the gate's step, as written in the workflow,
// against a fake `gh` and checks which check run it writes on the head:
// success only when the head is this repository's staging, the newest counted
// release review record and Cloudflare security review record of that head
// say pass (counted: a comment of a human user named in the admin-only
// variable A38_RELEASE_RECORDERS with write access; no comment naming that
// kind for the head was edited or posted through an App), and the newest
// completed Full-stack E2E run that resolved front-api to that head
// succeeded; failure in every other case, an evaluation error included;
// nothing for a pull request whose base is not main. A failure also fails the
// job of a pull_request run (the required workflow's verdict). The gate reads
// no repository file: the fake gh records any read of one. The job conditions,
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
  // strictly increasing with the id (one second per comment from 10:00), so
  // the list order of a case is its time order unless a case sets `created`
  const createdAt = created ?? new Date(Date.UTC(2026, 11, 12, 10, 0, 0) + nextId * 1000).toISOString().replace('.000Z', 'Z');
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
// The log shows the step's env block as GitHub prints it (inputs: BRANCH and
// the overrides; envLines false leaves the empty overrides out, as GitHub may),
// then the resolved line. Defaults: the release stack (branch staging, no
// override, front-api resolved to the head).
// compare: the status of the compare of the run's commit with
// refs/heads/<branch> (identical or ahead: the commit is on that branch;
// null: the compare API fails); sha: the run's head_sha (default from the id)
// status: the run's status (a run not completed has conclusion null); attempt:
// its newest attempt; started: the minute of run_started_at (the start of the
// newest attempt; default: none, so created_at, which follows the id, orders);
// earlier: the Resolve heads jobs of earlier attempts, each { resolve, target,
// frontApi } (attempts 1, 2, ...; listed before the newest attempt's jobs)
const run = ({ id = 9001, conclusion = 'success', status = 'completed', attempt = 1, started = null, earlier = [], branch = 'develop', repo = 'DFXswiss/app', frontApi = HEAD, resolve = 'success', target = 'staging', inputs = {}, envLines = true, noBranchEnv = false, event = 'workflow_dispatch', compare = 'identical', sha = String(id).padStart(40, '0') } = {}) => ({
  compare,
  // created_at follows the id: a higher id is a newer run
  run: { id, event, status, conclusion, run_attempt: attempt, ...(started === null ? {} : { run_started_at: `2026-12-12T12:${String(started).padStart(2, '0')}:00Z` }), created_at: `2026-12-12T11:${String(id % 60).padStart(2, '0')}:00Z`, head_branch: branch, head_sha: sha, head_repository: { full_name: repo }, html_url: `https://github.com/DFXswiss/app/actions/runs/${id}` },
  jobs: [
    ...earlier.map((e, i) => ({ id: id * 10 + 2 + i, name: 'Resolve heads', conclusion: e.resolve ?? 'success', run_attempt: i + 1 })),
    { id: id * 10, name: 'Resolve heads', conclusion: resolve, run_attempt: attempt },
    { id: id * 10 + 1, name: 'Full-stack E2E', conclusion: status === 'completed' ? 'success' : null, run_attempt: attempt },
  ],
  logs: Object.fromEntries(earlier.map((e, i) => [id * 10 + 2 + i, stackLog({ target: e.target ?? 'staging', frontApi: e.frontApi ?? HEAD })])),
  log: stackLog({ target, frontApi, inputs, envLines, noBranchEnv }),
});

function stackLog({ target, frontApi, inputs = {}, envLines = true, noBranchEnv = false }) {
  return [
    `2026-12-12T11:00:00.0000000Z ##[group]Run set -euo pipefail`,
    '2026-12-12T11:00:00.0000000Z \u001b[36;1m  app="$(resolve app https://github.com/DFXswiss/app.git "$APP" yes)"\u001b[0m',
    '2026-12-12T11:00:00.0000000Z echo "Branch ${BRANCH}: app ${app}, API ${api}, wallet-api ${wallet_api}, front-api ${front_api}"',
    '2026-12-12T11:00:00.0000000Z env:',
    ...(noBranchEnv ? [] : [`2026-12-12T11:00:00.0000000Z   BRANCH: ${inputs.BRANCH ?? target}`]),
    ...['APP', 'WALLET_API', 'FRONT_API', 'BACKEND']
      .filter((k) => envLines || inputs[k])
      .map((k) => `2026-12-12T11:00:00.0000000Z   ${k}: ${inputs[k] ?? ''}`),
    '2026-12-12T11:00:00.0000000Z   KEY: ***',
    '2026-12-12T11:00:00.0000000Z   GH_TOKEN: ***',
    '2026-12-12T11:00:00.0000000Z ##[endgroup]',
    `2026-12-12T11:00:05.0000000Z Branch ${target}: app ${APP_SHA}, API ${APP_SHA}, wallet-api ${APP_SHA}, front-api ${frontApi}\r`,
  ].join('\n');
}

const ALL = () => [comment(releaseReview()), comment(securityReview())];
const SUCCESS = { conclusion: 'success' };
const FAILURE = { conclusion: 'failure' };

const CASES = [
  { name: 'all three conditions on the head pass', comments: ALL(), runs: [run()], expect: SUCCESS, summary: /release review pass, Cloudflare security review pass, Full-stack E2E https:\/\/github\.com\/DFXswiss\/app\/actions\/runs\/9001/ },
  // only a human GitHub user (type User) counts: a bot or App record is refused,
  // also with a trusted association and a write permission on file
  // (a bot login cannot be a recorder at all: it makes the list malformed)
  { name: 'records of the platform App dfx-agent[bot] are refused', recorders: ['alice'], comments: [comment(releaseReview(), { association: 'CONTRIBUTOR', login: 'dfx-agent[bot]', type: 'Bot' }), comment(securityReview(), { association: 'MEMBER', login: 'dfx-agent[bot]', type: 'Bot' })], perms: { 'dfx-agent[bot]': PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: no record; Cloudflare security review of a+: no record/ },
  { name: 'a later App record does not override a human pass', recorders: ['alice'], comments: [...ALL(), comment(releaseReview({ result: 'fail' }), { association: 'MEMBER', login: 'dfx-agent[bot]', type: 'Bot' })], perms: { alice: PERM.write, 'dfx-agent[bot]': PERM.write }, runs: [run()], expect: SUCCESS },
  { name: 'an Organization account is refused', recorders: ['alice', 'some-org'], comments: [comment(releaseReview(), { login: 'some-org', type: 'Organization' }), comment(securityReview())], perms: { alice: PERM.write, 'some-org': PERM.write }, runs: [run()], expect: FAILURE },
  { name: 'a private member (CONTRIBUTOR) with write counts', recorders: ['bob'], comments: [comment(releaseReview(), { association: 'CONTRIBUTOR', login: 'bob' }), comment(securityReview(), { association: 'CONTRIBUTOR', login: 'bob' })], perms: { bob: PERM.write }, runs: [run()], expect: SUCCESS },
  // the recorders: only the admin-only Actions variable A38_RELEASE_RECORDERS
  // (default here: ["alice"]); every case also fails when the gate reads any
  // repository file
  { name: 'a writer who is not a recorder does not count and says why', recorders: ['bob'], comments: ALL(), perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, stdout: /A release record of alice does not count: alice is not in the variable A38_RELEASE_RECORDERS/ },
  { name: 'the recorders are matched without case', recorders: ['ALICE'], comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'comma-separated recorders count', recordersRaw: ' bob , alice ', comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'a JSON array with spaces counts', recordersRaw: ' [ "bob", "alice" ] ', comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'an empty JSON array lets no record count', recorders: [], comments: ALL(), runs: [run()], expect: FAILURE, stdout: /A38_RELEASE_RECORDERS is unset or empty; no release record counts/ },
  { name: 'an unset variable lets no record count', recordersRaw: '', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /unset or empty/ },
  { name: 'a variable of commas only lets no record count', recordersRaw: ' , ,', comments: ALL(), runs: [run()], expect: FAILURE },
  { name: 'malformed JSON lets no record count', recordersRaw: '["alice"', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /A38_RELEASE_RECORDERS is malformed; no release record counts/ },
  { name: 'a JSON array with a non-string lets no record count', recordersRaw: '["alice", 7]', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /malformed/ },
  { name: 'a JSON object lets no record count', recordersRaw: '{"recorders":["alice"]}', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /malformed/ },
  { name: 'one entry that is no login makes the whole list malformed', recordersRaw: 'alice, bob smith', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /malformed/ },
  { name: 'a bot login in the list makes it malformed', recordersRaw: 'alice,dfx-agent[bot]', comments: ALL(), runs: [run()], expect: FAILURE, stdout: /malformed/ },
  { name: 'a recorder file on any branch does not count', recordersRaw: '', recorderFile: ['alice'], comments: ALL(), runs: [run()], expect: FAILURE },
  // any edited or App-posted comment of a listed recorder blocks both kinds
  // (the API cannot show the old body); a newer clean record of a kind from a
  // listed recorder clears that kind
  { name: 'an edited record blocks its kind until a newer clean record', comments: [comment(releaseReview(), { edited: true }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; $/ },
  { name: 'a later clean record clears the block of an edited one', comments: [comment(releaseReview({ result: 'fail' }), { edited: true }), comment(securityReview()), comment(releaseReview())], runs: [run()], expect: SUCCESS },
  { name: 'an edited comment blocks both kinds', comments: [comment(releaseReview()), comment(securityReview(), { edited: true })], runs: [run()], expect: FAILURE, summary: /release review of a+: edited record - post a new record comment; Cloudflare security review of a+: edited record - post a new record comment/ },
  { name: "a recorder's newer fail edited so its marker is gone does not let an older pass count", comments: [...ALL(), comment('Release record withdrawn', { edited: true })], runs: [run()], expect: FAILURE, summary: /release review of a+: edited record.*Cloudflare security review of a+: edited record/ },
  { name: "a recorder's newer fail edited so its marker is broken does not let an older pass count", comments: [...ALL(), comment(releaseReview({ result: 'fail' }).replace('"result"', 'result'), { edited: true })], runs: [run()], expect: FAILURE },
  { name: 'an edited comment without a visible record blocks both kinds', comments: [...ALL(), comment('looks good', { edited: true })], runs: [run()], expect: FAILURE },
  { name: 'an edited record of an older head blocks both kinds (the old body is unknown)', comments: [...ALL(), comment(releaseReview({ head: OTHER }), { edited: true })], runs: [run()], expect: FAILURE },
  { name: 'a record posted through an App blocks both kinds', comments: [...ALL(), comment(releaseReview(), { app: { slug: 'some-app' } })], runs: [run()], expect: FAILURE, summary: /release review of a+: edited record.*Cloudflare security review of a+: edited record/ },
  { name: 'clean records of both kinds after the block clear it', comments: [comment('looks good', { edited: true }), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: 'clean records clear a block of an App-posted comment', comments: [comment(releaseReview(), { app: { slug: 'some-app' } }), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: 'a newer clean release review clears only its kind', comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: Cloudflare security review of a+: edited record - post a new record comment; $/ },
  { name: 'a newer clean security review clears only its kind', comments: [...ALL(), comment('x', { edited: true }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; $/ },
  { name: 'a newer clean fail record fails its kind', comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview({ result: 'fail' })), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: fail \(alice\); $/ },
  // per kind, each listed recorder's newest clean record counts; a fail is
  // never dropped (also not by a later taint) and another recorder's pass
  // never overrides it; a pass counts only when newer than the newest taint
  { name: 'an older clean fail, an unrelated edited recorder comment and a newer pass of another recorder fail', recorders: ['alice', 'bob'], comments: [comment(releaseReview({ result: 'fail' })), comment('x', { edited: true }), comment(releaseReview(), { login: 'bob' }), comment(securityReview(), { login: 'bob' })], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; Cloudflare security review of a+: edited record - post a new record comment; $/ },
  // per kind, each recorder's newest entry: a clean record, or "blocked" (for
  // both kinds) from that recorder's own edited, App-posted or malformed comment
  { name: 'A fail, B pass, A edits own fail fails', recorders: ['alice', 'bob'], comments: [comment(releaseReview({ result: 'fail' }), { edited: true }), comment(releaseReview(), { login: 'bob' }), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; $/ },
  { name: "a recorder lifts their own block with newer clean records of each kind", recorders: ['alice', 'bob'], comments: [comment(releaseReview({ result: 'fail' }), { edited: true }), comment(releaseReview(), { login: 'bob' }), comment(releaseReview()), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: "another recorder's pass does not lift a block", recorders: ['alice', 'bob'], comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview(), { login: 'bob' }), comment(securityReview(), { login: 'bob' })], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; Cloudflare security review of a+: edited record - post a new record comment; $/ },
  { name: "a block of one recorder and a fail of another are both named", recorders: ['alice', 'bob'], comments: [comment('x', { edited: true }), comment(releaseReview({ result: 'fail' }), { login: 'bob' }), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment, fail \(bob\); $/ },
  { name: 'A fail then A pass passes', comments: [comment(releaseReview({ result: 'fail' })), comment(releaseReview()), comment(securityReview())], runs: [run()], expect: SUCCESS },
  { name: 'A fail then B pass fails', recorders: ['alice', 'bob'], comments: [comment(releaseReview({ result: 'fail' })), comment(releaseReview(), { login: 'bob' }), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: fail \(alice\); $/ },
  { name: 'B pass then A fail fails', recorders: ['alice', 'bob'], comments: [comment(releaseReview(), { login: 'bob' }), comment(releaseReview({ result: 'fail' })), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: fail \(alice\)/ },
  { name: 'A fail then B pass then A pass passes', recorders: ['alice', 'bob'], comments: [comment(releaseReview({ result: 'fail' })), comment(releaseReview(), { login: 'bob' }), comment(releaseReview()), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: 'A security fail then B security pass fails', recorders: ['alice', 'bob'], comments: [comment(releaseReview()), comment(securityReview({ result: 'fail' })), comment(securityReview(), { login: 'bob' })], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: Cloudflare security review of a+: fail \(alice\); $/ },
  { name: 'an edited fail record counts only as a taint, not as a fail', comments: [...ALL(), comment(releaseReview({ result: 'fail' }), { edited: true })], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; Cloudflare security review of a+: edited record - post a new record comment; $/ },
  { name: 'passes of two recorders pass', recorders: ['alice', 'bob'], comments: [comment(releaseReview()), comment(releaseReview(), { login: 'bob' }), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: 'one pass newer than the taint is enough when no recorder failed', recorders: ['alice', 'bob'], comments: [comment(releaseReview(), { login: 'bob' }), comment('x', { edited: true }), comment(releaseReview()), comment(securityReview())], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: "a recorder's passes older than their own block do not count", recorders: ['alice', 'bob'], comments: [comment(releaseReview()), comment(securityReview()), comment('x', { edited: true }), comment(securityReview(), { login: 'bob' })], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: edited record - post a new record comment; Cloudflare security review of a+: edited record - post a new record comment; $/ },
  { name: 'the same recorder in another case of the login is one recorder', recorders: ['alice'], comments: [comment(releaseReview({ result: 'fail' })), comment(releaseReview(), { login: 'Alice' }), comment(securityReview())], perms: { alice: PERM.write, Alice: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: 'a clean record of an older head does not clear the block', comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview({ head: OTHER })), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: "a clean record of an unlisted writer does not clear the block", comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview(), { login: 'carol' }), comment(securityReview())], perms: { alice: PERM.write, carol: PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: 'a clean record of a listed recorder without write access does not clear the block', recorders: ['alice', 'carol'], comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview(), { login: 'carol' }), comment(securityReview())], perms: { alice: PERM.write, carol: PERM.read }, runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: 'a clean record of a listed Organization account does not clear the block', recorders: ['alice', 'some-org'], comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview(), { login: 'some-org', type: 'Organization' }), comment(securityReview())], perms: { alice: PERM.write, 'some-org': PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: 'a clean record with association NONE does not clear the block', comments: [...ALL(), comment('x', { edited: true }), comment(releaseReview(), { association: 'NONE' }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: 'the block follows the comment order by time, not the list order', comments: [comment('x', { edited: true, created: '2026-12-12T12:00:00Z' }), ...ALL()], runs: [run()], expect: FAILURE },
  // only a listed recorder's edited or App-posted record blocks: a stranger on
  // the public repository cannot block a release by posting and editing one
  { name: "a stranger's edited record does not block", comments: [comment(releaseReview(), { association: 'NONE', login: 'mallory', edited: true }), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: "a writer's edited record does not block when the writer is not listed", comments: [comment(releaseReview(), { login: 'carol', edited: true }), ...ALL()], perms: { alice: PERM.write, carol: PERM.write }, runs: [run()], expect: SUCCESS },
  { name: "a stranger's App-posted record does not block", comments: [comment(securityReview(), { association: 'NONE', login: 'mallory', app: { slug: 'some-app' } }), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: "another listed recorder's edited record blocks its kind", recorders: ['alice', 'bob'], comments: [...ALL(), comment(securityReview(), { login: 'bob', edited: true })], perms: { alice: PERM.write, bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /Cloudflare security review of a+: edited record/ },
  { name: "a listed recorder's edited record blocks, matched without case", recorders: ['alice', 'bob'], comments: [...ALL(), comment(releaseReview(), { login: 'Bob', edited: true })], perms: { alice: PERM.write, Bob: PERM.write }, runs: [run()], expect: FAILURE, summary: /release review of a+: edited record/ },
  { name: 'an edited record of an older head does not matter', comments: [comment(releaseReview({ head: OTHER }), { edited: true }), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: 'an edited comment without a record does not matter', comments: [comment('looks good', { edited: true }), ...ALL()], runs: [run()], expect: SUCCESS },
  // the pull_request run carries the verdict in its own result
  { name: 'a failing pull_request run fails its job', event: 'pull_request', comments: [comment(securityReview())], runs: [run()], expect: FAILURE, exit: 1 },
  { name: 'a passing pull_request run passes its job', event: 'pull_request', comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'a failing sweep run ends green (the verdict is the check run)', event: 'schedule', comments: [comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'a maintainer counts', comments: ALL(), perms: { alice: PERM.maintain }, runs: [run()], expect: SUCCESS },
  { name: 'an admin counts', comments: ALL(), perms: { alice: PERM.admin }, runs: [run()], expect: SUCCESS },
  { name: 'spaced record JSON counts', comments: [comment(releaseReview().replace('{"kind":', '{ "kind": ')), comment(securityReview())], runs: [run()], expect: SUCCESS },
  { name: 'an E2E run from staging of the app on the release stack counts', comments: ALL(), runs: [run({ branch: 'staging' })], expect: SUCCESS },
  // the accepted E2E run tested the release stack: input branch staging, no
  // override but front-api = this head, every repository resolved on staging
  { name: 'an E2E run with branch main is no evidence', comments: ALL(), runs: [run({ target: 'main' })], expect: FAILURE, summary: /on the release stack .*: no completed run/ },
  { name: 'an E2E run whose resolved line is not on staging is no evidence', comments: ALL(), runs: [run({ target: 'main', inputs: { BRANCH: 'staging' } })], expect: FAILURE },
  { name: 'an E2E run with branch develop is no evidence', comments: ALL(), runs: [run({ target: 'develop' })], expect: FAILURE },
  { name: 'an E2E run whose BRANCH input differs from its resolved line is no evidence', comments: ALL(), runs: [run({ inputs: { BRANCH: 'develop' } })], expect: FAILURE },
  { name: 'an E2E run without the BRANCH env line is no evidence (fail closed)', comments: ALL(), runs: [run({ noBranchEnv: true })], expect: FAILURE },
  { name: 'an E2E run with front_api overridden to this head counts', comments: ALL(), runs: [run({ inputs: { FRONT_API: HEAD } })], expect: SUCCESS },
  { name: 'an E2E run with front_api overridden to the branch name is no evidence', comments: ALL(), runs: [run({ inputs: { FRONT_API: 'staging' } })], expect: FAILURE },
  { name: 'an E2E run with front_api overridden to a pull request is no evidence', comments: ALL(), runs: [run({ inputs: { FRONT_API: '70' } })], expect: FAILURE },
  { name: 'an E2E run with an app override is no evidence', comments: ALL(), runs: [run({ inputs: { APP: 'feature-x' } })], expect: FAILURE },
  { name: 'an E2E run with a wallet-api override is no evidence', comments: ALL(), runs: [run({ inputs: { WALLET_API: '150' } })], expect: FAILURE },
  { name: 'an E2E run with an API override is no evidence', comments: ALL(), runs: [run({ inputs: { BACKEND: 'develop' } })], expect: FAILURE },
  { name: 'an E2E run whose log omits the empty overrides counts', comments: ALL(), runs: [run({ envLines: false })], expect: SUCCESS },
  { name: 'a newer E2E run on another stack does not withdraw a release-stack success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure', target: 'develop' })], expect: SUCCESS, summary: /runs\/10\./ },
  { name: 'a newer release-stack run with an override found first is skipped for an older clean one', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, inputs: { APP: 'feature-x' } })], expect: SUCCESS, summary: /runs\/10\./ },
  // GitHub's job condition compares without case; on pull_request the step
  // fails every pull request that is not exactly the release pull request
  { name: 'a pull_request run of a head Staging (case variant) fails without a check run', event: 'pull_request', pr: prJson({ ref: 'Staging' }), comments: ALL(), runs: [run()], expect: null, exit: 1, stdout: /Only the release pull request DFXswiss\/front-api:staging -> main runs this gate on pull_request .*case-sensitive/ },
  { name: 'a pull_request run of a base Main (case variant) fails, never green', event: 'pull_request', pr: prJson({ base: 'Main' }), comments: ALL(), runs: [run()], expect: null, exit: 1 },
  { name: 'a pull_request run of a head repository in another case fails without a check run', event: 'pull_request', pr: prJson({ repo: 'dfxswiss/front-api' }), comments: ALL(), runs: [run()], expect: null, exit: 1 },
  { name: 'a comment run on a base Main writes nothing and ends green', event: 'issue_comment', pr: prJson({ base: 'Main' }), comments: ALL(), runs: [run()], expect: null, stdout: /targets Main, not main/ },
  // a pull_request run judges exactly the head of its event
  { name: 'a pull_request run whose event head is older than the pull request head judges nothing and fails', event: 'pull_request', prHead: OTHER, comments: ALL(), runs: [run()], expect: null, exit: 1 },
  { name: 'a pull_request run of the current head judges it', event: 'pull_request', prHead: HEAD, comments: ALL(), runs: [run()], expect: SUCCESS },
  { name: 'a comment run judges the current head whatever an event head would be', event: 'issue_comment', prHead: OTHER, comments: ALL(), runs: [run()], expect: SUCCESS },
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
  { name: 'another App does not count', recorders: ['alice'], comments: [comment(releaseReview(), { association: 'NONE', login: 'other-app[bot]', type: 'Bot' }), comment(securityReview())], runs: [run()], expect: FAILURE },
  ...['github-actions[bot]', 'renovate[bot]', 'dependabot[bot]'].map((login) => ({ name: `${login} with association MEMBER does not count`, recorders: ['alice'], comments: [comment(releaseReview(), { login, type: 'Bot' }), comment(securityReview())], perms: { alice: PERM.write, [login]: PERM.write }, runs: [run()], expect: FAILURE })),
  // the permission read: exactly HTTP 404 is "not a collaborator" (the record
  // does not count); any other failure stops the evaluation (fail closed)
  { name: 'a listed recorder who is no collaborator (HTTP 404) does not count', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, runs: [run()], expect: FAILURE, stdout: /The release-review record of ghost has no write, maintain or admin permission behind it/ },
  { name: 'a failed permission read (HTTP 500) fails closed', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, permFail: { ghost: 'gh: Server Error (HTTP 500)' }, runs: [run()], expect: FAILURE, exit: 1, summary: /stopped with exit/ },
  { name: 'an HTTP 500 whose body names 404 fails closed (not taken for 404)', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, permFail: { ghost: 'gh: upstream said 404 Not Found (HTTP 404) at the proxy (HTTP 500)' }, runs: [run()], expect: FAILURE, exit: 1, summary: /stopped with exit/ },
  { name: 'an error that mentions HTTP 404 inside its text fails closed', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, permFail: { ghost: 'gh: Bad Gateway, retry of HTTP 404 page (HTTP 502)' }, runs: [run()], expect: FAILURE, exit: 1 },
  { name: 'only the last error line decides: an earlier 404 line before an HTTP 500 fails closed', recorders: ['alice', 'ghost'], comments: [comment(releaseReview(), { login: 'ghost' }), comment(securityReview())], perms: { alice: PERM.write }, permFail: { ghost: 'gh: Not Found (HTTP 404)\ngh: Server Error (HTTP 500)' }, runs: [run()], expect: FAILURE, exit: 1 },
  // a listed recorder's comment that names the marker but holds no record
  // that parses blocks both kinds until newer clean records follow
  { name: "a listed recorder's malformed record blocks both kinds", comments: [...ALL(), comment(releaseReview({ result: 'pass' }).replace('"result"', 'result'))], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; Cloudflare security review of a+: malformed record - post a new record comment; $/ },
  { name: 'a comment with two markers blocks both kinds as malformed', comments: [...ALL(), comment(`${releaseReview()}\n${securityReview()}`)], runs: [run()], expect: FAILURE, summary: /malformed record/ },
  { name: 'a marker with other keys blocks both kinds as malformed', comments: [...ALL(), comment(releaseReview({ extra: ',"note":"x"' }))], runs: [run()], expect: FAILURE, summary: /malformed record/ },
  { name: 'a comment that names the marker without its syntax blocks as malformed', comments: [...ALL(), comment('see A38-RELEASE-RECORD:v1 for the format')], runs: [run()], expect: FAILURE, summary: /malformed record/ },
  // every occurrence of the marker name must be the one exact record
  { name: 'an unmatched marker next to a valid record makes the comment malformed', comments: [...ALL(), comment(`${releaseReview()}\n<!-- A38-RELEASE-RECORD:v1 { -->`)], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; Cloudflare security review of a+: malformed record - post a new record comment; $/ },
  { name: 'a valid record whose only record names the marker again in prose is malformed', comments: [...ALL(), comment(`${releaseReview()}\nFormat: A38-RELEASE-RECORD:v1`)], runs: [run()], expect: FAILURE, summary: /malformed record/ },
  { name: 'a valid record with an unmatched marker does not count as a pass', comments: [comment(`${releaseReview()}\n<!-- A38-RELEASE-RECORD:v1 { -->`), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; $/ },
  { name: 'newer clean records clear a malformed block', comments: [comment(releaseReview().replace('"result"', 'result')), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: "a stranger's malformed record does not block", comments: [...ALL(), comment(releaseReview().replace('"result"', 'result'), { association: 'NONE', login: 'mallory' })], runs: [run()], expect: SUCCESS },
  { name: 'a clean comment without the marker does not block', comments: [...ALL(), comment('Release looks good.')], runs: [run()], expect: SUCCESS },
  // the record format
  { name: 'a record without the marker does not count', comments: [comment(releaseReview().replace(MARKER, 'A38-RELEASE:v1')), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'two markers in one comment do not count', comments: [comment(`${releaseReview()}\n${releaseReview()}`), comment(securityReview())], runs: [run()], expect: FAILURE },
  { name: 'an extra key does not count', comments: [comment(releaseReview({ extra: ',"note":"x"' })), comment(securityReview())], runs: [run()], expect: FAILURE },
  // values are validated strictly: kind one of the two, head 40-hex, result
  // pass or fail; anything else is a malformed record of its poster
  { name: 'an unknown kind is malformed', comments: [comment(releaseReview()), comment(record('code-review'))], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; Cloudflare security review of a+: malformed record - post a new record comment; $/ },
  { name: 'a result other than pass or fail is malformed', comments: [comment(releaseReview()), comment(securityReview()), comment(releaseReview({ result: 'passed' }))], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; Cloudflare security review of a+: malformed record - post a new record comment; $/ },
  { name: 'a short head is malformed', comments: [comment(releaseReview({ head: 'a'.repeat(39) })), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; $/ },
  { name: 'a numeric head is malformed, not an error', comments: [comment(`<!-- ${MARKER} {"kind":"release-review","head":123,"result":"pass"} -->`), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: malformed record - post a new record comment; $/ },
  { name: 'the internal placeholder "-" as kind is malformed', comments: [comment(record('-')), ...ALL()], runs: [run()], expect: SUCCESS },
  { name: 'the internal placeholder "-" as kind after the records blocks', comments: [...ALL(), comment(record('-'))], runs: [run()], expect: FAILURE, summary: /malformed record/ },
  // no comment text reaches the log or the check-run summary
  { name: 'a result "blocked:<text>" of a recorder is malformed and its text is never printed', comments: [...ALL(), comment(releaseReview({ result: 'blocked:EVIL-TEXT' }))], runs: [run()], expect: FAILURE, summary: /malformed record/, printedNot: /EVIL-TEXT/ },
  { name: "a stranger's value with newline and tab forges no row and is never printed", comments: [comment(record(`release-review\\nalice\\tUser\\tMEMBER\\tclean\\trelease-review\\t${HEAD}\\tpass EVIL-PAYLOAD`), { association: 'NONE', login: 'mallory' }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /^Head a+ misses: release review of a+: no record; $/, printedNot: /EVIL-PAYLOAD|alice\tUser/ },
  { name: "a stranger's value with a unit separator forges nothing and is never printed", comments: [comment(record(`release-review\\u001falice\\u001fpass EVIL-PAYLOAD`), { association: 'NONE', login: 'mallory' }), comment(securityReview())], runs: [run()], expect: FAILURE, summary: /release review of a+: no record/, printedNot: /EVIL-PAYLOAD/ },
  { name: "a recorder's kind with an escape sequence is malformed and never printed", comments: [...ALL(), comment(record('release-review%0A::error::EVIL-CMD'))], runs: [run()], expect: FAILURE, summary: /malformed record/, printedNot: /EVIL-CMD/ },
  { name: 'broken JSON does not count', comments: [comment(releaseReview().replace('"result"', 'result')), comment(securityReview())], runs: [run()], expect: FAILURE },
  // the heavy suite
  { name: 'no E2E run fails', comments: ALL(), runs: [], expect: FAILURE, summary: /Full-stack E2E of DFXswiss\/app on the release stack \(branch staging, front-api at a+, no other override\): no completed run/ },
  { name: 'an E2E run of another front-api commit fails', comments: ALL(), runs: [run({ frontApi: OTHER })], expect: FAILURE },
  { name: 'a failed E2E run fails', comments: ALL(), runs: [run({ conclusion: 'failure' })], expect: FAILURE, summary: /the newest run https:\/\/github\.com\/DFXswiss\/app\/actions\/runs\/9001 ended failure/ },
  // the newest run for the head decides (listed oldest first here;
  // the gate sorts by time): a later failure withdraws a success
  { name: 'a newer failed E2E run withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure' })], expect: FAILURE, summary: /runs\/20 ended failure/ },
  { name: 'a newer successful E2E run replaces an older failure', comments: ALL(), runs: [run({ id: 10, conclusion: 'failure' }), run({ id: 20 })], expect: SUCCESS, summary: /runs\/20\./ },
  { name: 'a newer cancelled E2E run withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'cancelled' })], expect: FAILURE },
  // runs of every status count: a newer run of the release stack that is not
  // completed withdraws an older success until it ends
  { name: 'a newer release-stack run in progress withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, status: 'in_progress', conclusion: null })], expect: FAILURE, summary: /runs\/20 is not completed yet/ },
  { name: 'a newer queued run that resolved no heads yet withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, status: 'queued', conclusion: null, resolve: null })], expect: FAILURE, summary: /runs\/20 is not completed yet/ },
  { name: 'a newer run in progress on another stack does not withdraw a success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, status: 'in_progress', conclusion: null, target: 'develop' })], expect: SUCCESS, summary: /runs\/10\./ },
  { name: 'a re-run in progress of the newest success withdraws it', comments: ALL(), runs: [run({ id: 5 }), run({ id: 10, status: 'in_progress', conclusion: null, attempt: 2, resolve: null, earlier: [{}] })], expect: FAILURE, summary: /runs\/10 is not completed yet/ },
  { name: 'a re-run of an older run that starts later is the newest run', comments: ALL(), runs: [run({ id: 10, conclusion: 'failure', attempt: 2, started: 1, earlier: [{}] }), run({ id: 20 })], expect: FAILURE, summary: /runs\/10 ended failure/ },
  { name: 'a re-run cancelled before Resolve heads still withdraws an older success', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'cancelled', attempt: 3, resolve: 'cancelled', earlier: [{ resolve: 'failure' }, {}] })], expect: FAILURE, summary: /runs\/20 ended cancelled/ },
  { name: "a run's newest attempt decides its stack, not an earlier one", comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure', attempt: 2, target: 'develop', earlier: [{}] })], expect: SUCCESS, summary: /runs\/10\./ },
  { name: 'a newer completed run that never resolved its heads tested nothing', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure', resolve: 'failure' })], expect: SUCCESS, summary: /runs\/10\./ },
  { name: 'a newer completed run with an unresolved re-run and no earlier release stack is no evidence', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'cancelled', attempt: 2, resolve: 'cancelled', earlier: [{ target: 'develop' }] })], expect: SUCCESS, summary: /runs\/10\./ },
  { name: 'a run in progress alone is no pass', comments: ALL(), runs: [run({ status: 'in_progress', conclusion: null })], expect: FAILURE, summary: /is not completed yet/ },
  { name: 'a newer failed E2E run of another front-api commit does not matter', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, conclusion: 'failure', frontApi: OTHER })], expect: SUCCESS },
  { name: 'an E2E run from a feature branch of the app fails', comments: ALL(), runs: [run({ branch: 'feature-x' })], expect: FAILURE },
  { name: 'an E2E run of a fork fails', comments: ALL(), runs: [run({ repo: 'someone/app' })], expect: FAILURE },
  // only a run started by hand (workflow_dispatch) counts, never a pull_request
  // run, whatever the list query asked for
  { name: 'an E2E run of a pull_request event is no evidence', comments: ALL(), runs: [run({ event: 'pull_request' })], expect: FAILURE },
  { name: 'an E2E run of a push event is no evidence', comments: ALL(), runs: [run({ event: 'push' })], expect: FAILURE },
  { name: 'a newer pull_request run does not stand for or withdraw a dispatched one', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, event: 'pull_request', conclusion: 'failure' })], expect: SUCCESS, summary: /runs\/10\./ },
  // the run's commit must be on the branch its head_branch names: a run
  // started with --ref refs/tags/staging reports "staging" there too
  { name: 'a run of a tag named staging (its commit not on the branch staging) is no evidence', comments: ALL(), runs: [run({ branch: 'staging', sha: 'f'.repeat(40), compare: 'diverged' })], expect: FAILURE, summary: /on the release stack .*: no completed run/ },
  { name: 'a run whose commit is behind nothing but not on the branch (behind) is no evidence', comments: ALL(), runs: [run({ compare: 'behind' })], expect: FAILURE },
  { name: 'a run whose branch compare fails is no evidence (not an error)', comments: ALL(), runs: [run({ compare: null })], expect: FAILURE, summary: /no completed run/ },
  { name: 'a run whose commit is older on its branch (ahead) counts', comments: ALL(), runs: [run({ compare: 'ahead' })], expect: SUCCESS },
  { name: 'a run without a commit SHA is no evidence', comments: ALL(), runs: [run({ sha: 'not-a-sha' })], expect: FAILURE },
  { name: 'a newer forged tag run neither stands for nor withdraws a branch run', comments: ALL(), runs: [run({ id: 10 }), run({ id: 20, branch: 'staging', compare: 'diverged', conclusion: 'failure' })], expect: SUCCESS, summary: /runs\/10\./ },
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
  // a pull_request run never ends green without judging
  { name: 'a pull_request run of a closed pull request fails without a check run', event: 'pull_request', pr: prJson({ state: 'closed' }), comments: ALL(), runs: [run()], expect: null, exit: 1, stdout: /is closed; this pull_request run judges nothing and fails/ },
  // the verdict is posted only when it differs from the newest check run
  // (conclusion and the exact posted summary), so the sweep adds no check run
  // to an unchanged head
  { name: 'an unchanged failure is not posted again', comments: [comment(securityReview())], latest: { conclusion: 'failure', summary: `Head ${HEAD} misses: release review of ${HEAD}: no record; ` }, runs: [run()], expect: FAILURE, unchanged: true, stdout: /shows this verdict already; not posted again/ },
  { name: 'an unchanged success is not posted again', comments: ALL(), latest: { conclusion: 'success', summary: `Head ${HEAD}: release review pass, Cloudflare security review pass, Full-stack E2E https://github.com/DFXswiss/app/actions/runs/9001.` }, runs: [run()], expect: SUCCESS, unchanged: true },
  { name: 'an unchanged failure of a pull_request run still fails its job', event: 'pull_request', comments: [comment(securityReview())], latest: { conclusion: 'failure', summary: `Head ${HEAD} misses: release review of ${HEAD}: no record; ` }, runs: [run()], expect: FAILURE, unchanged: true, exit: 1 },
  { name: 'the same conclusion with another summary is posted', comments: [comment(securityReview())], latest: { conclusion: 'failure', summary: `Head ${HEAD} misses: Cloudflare security review of ${HEAD}: no record; ` }, runs: [run()], expect: FAILURE, summary: /release review of a+: no record/ },
  { name: 'the same summary with another conclusion is posted', comments: ALL(), latest: { conclusion: 'failure', summary: `Head ${HEAD}: release review pass, Cloudflare security review pass, Full-stack E2E https://github.com/DFXswiss/app/actions/runs/9001.` }, runs: [run()], expect: SUCCESS },
  { name: 'a check run without a conclusion (in progress) is followed by the verdict', comments: ALL(), latest: { status: 'in_progress', conclusion: null, summary: '' }, runs: [run()], expect: SUCCESS },
  { name: 'a failed read of the newest check run posts the verdict', comments: ALL(), fake: 'latest-down', runs: [run()], expect: SUCCESS },
  { name: 'a pull request number that is no number fails without a check run', prNumber: '5;x', comments: ALL(), runs: [run()], expect: null, exit: 1 },
  // one canonical form: "070" would build another queue name than "70"
  { name: 'a pull request number with a leading zero (070) fails without a check run', prNumber: '070', comments: ALL(), runs: [run()], expect: null, exit: 1, stdout: /'070' is not a pull request number/ },
  { name: 'the pull request number 0 fails without a check run', prNumber: '0', comments: ALL(), runs: [run()], expect: null, exit: 1 },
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
  # every posted check run, one JSON object of its fields per line
  POST:repos/DFXswiss/front-api/check-runs)
    for f in "\${fields[@]}"; do printf '%s\\n' "$f"; done | jq -R 'capture("^(?<k>[^=]+)=(?<v>.*)$")' | jq -sc 'map({(.k): .v}) | add' >>"$FAKE_DIR/posts.log"
    echo '{"id":4242}' ;;
  # the newest check run of the gate's name on the head (latest.json)
  GET:"repos/DFXswiss/front-api/commits/$FAKE_HEAD/check-runs?check_name=Release%20gate%20%28main%29&filter=latest")
    [ "\${FAKE_MODE:-}" != latest-down ] || { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    out "$FAKE_DIR/latest.json" ;;
  GET:repos/DFXswiss/front-api/pulls/5) out "$FAKE_DIR/pr.json" ;;
  GET:repos/DFXswiss/front-api/issues/5/comments) [ -n "$paginate" ] || exit 3; cat "$FAKE_DIR/comments.json" ;;
  GET:repos/DFXswiss/front-api/collaborators/*/permission)
    login=\${path#repos/DFXswiss/front-api/collaborators/}
    login=\${login%/permission}
    # perm-<login>.fail: that error line (another status); no file: HTTP 404
    [ ! -f "$FAKE_DIR/perm-$login.fail" ] || { cat "$FAKE_DIR/perm-$login.fail" >&2; exit 1; }
    [ -f "$FAKE_DIR/perm-$login.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/perm-$login.json" ;;
  # any repository file, of any branch: served (a recorder list where a case
  # has one), and every read is recorded, since the gate must read none
  GET:repos/DFXswiss/front-api/contents/*)
    printf '%s\\n' "$path" >>"$FAKE_DIR/contents.log"
    [ -f "$FAKE_DIR/recorder-file.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/recorder-file.json" ;;
  GET:repos/DFXswiss/front-api/commits/$FAKE_HEAD) echo '{"commit":{"committer":{"date":"2026-12-12T09:00:00Z"}}}' >"$FAKE_DIR/commit.json"; out "$FAKE_DIR/commit.json" ;;
  GET:"repos/DFXswiss/app/actions/workflows/full-stack-e2e.yml/runs?event=workflow_dispatch&created=%3E%3D2026-12-12T09:00:00Z&per_page=100")
    [ "\${FAKE_MODE:-}" != runs-down ] || { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    out "$FAKE_DIR/runs.json" ;;
  GET:repos/DFXswiss/app/actions/runs/*"/jobs?filter=all&per_page=100")
    id=\${path#repos/DFXswiss/app/actions/runs/}
    id=\${id%%/jobs*}
    out "$FAKE_DIR/jobs-$id.json" ;;
  # the compare of a run's commit with refs/heads/<branch>: compare-<sha>-<branch>.json, else HTTP 404
  GET:repos/DFXswiss/app/compare/*...refs/heads/*)
    spec=\${path#repos/DFXswiss/app/compare/}
    sha=\${spec%%...*}
    branch=\${spec#*...refs/heads/}
    [ -f "$FAKE_DIR/compare-$sha-$branch.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
    out "$FAKE_DIR/compare-$sha-$branch.json" ;;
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
    for (const [login, line] of Object.entries(c.permFail ?? {})) fs.writeFileSync(path.join(fake, `perm-${login}.fail`), `${line}\n`);
    // the variable A38_RELEASE_RECORDERS (default: ["alice"]; recordersRaw: the
    // value as is) and, where a case sets it, a recorder file in the repository,
    // which must never count; the contents API answers base64 like GitHub
    const recorders = c.recordersRaw ?? JSON.stringify(c.recorders ?? ['alice']);
    if (c.recorderFile) {
      const content = Buffer.from(JSON.stringify({ recorders: c.recorderFile })).toString('base64').replace(/(.{60})/g, '$1\n');
      fs.writeFileSync(path.join(fake, 'recorder-file.json'), JSON.stringify({ encoding: 'base64', content }));
    }
    // the newest check run of the gate's name on the head, if a case has one
    fs.writeFileSync(path.join(fake, 'latest.json'), JSON.stringify({ check_runs: c.latest ? [{ id: 1, status: c.latest.status ?? 'completed', conclusion: c.latest.conclusion ?? null, output: { summary: c.latest.summary } }] : [] }));
    // the list holds runs of every status and conclusion, in the order a case
    // gives
    fs.writeFileSync(path.join(fake, 'runs.json'), JSON.stringify({ workflow_runs: c.runs.map((r) => r.run) }));
    for (const r of c.runs) {
      fs.writeFileSync(path.join(fake, `jobs-${r.run.id}.json`), JSON.stringify({ jobs: r.jobs }));
      fs.writeFileSync(path.join(fake, `log-${r.run.id * 10}.txt`), r.log);
      for (const [jobId, text] of Object.entries(r.logs)) fs.writeFileSync(path.join(fake, `log-${jobId}.txt`), text);
      if (r.compare !== null) fs.writeFileSync(path.join(fake, `compare-${r.run.head_sha}-${r.run.head_branch}.json`), JSON.stringify({ status: r.compare }));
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
        EVENT_NAME: c.event ?? 'issue_comment',
        // the head of a pull_request event (empty for other events, as on GitHub)
        PR_HEAD: c.prHead ?? ((c.event ?? 'issue_comment') === 'pull_request' ? HEAD : ''),
        CHECK_NAME: env.CHECK_NAME,
        RECORDERS: recorders,
        E2E_REPO: env.E2E_REPO,
        E2E_WORKFLOW: env.E2E_WORKFLOW,
      },
    });
    const read = (f) => (fs.existsSync(path.join(fake, f)) ? fs.readFileSync(path.join(fake, f), 'utf8').trim() : '');
    const posts = read('posts.log').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const exit = c.exit ?? 0;
    const why = `(exit ${result.status}; ${result.stderr.trim().split('\n').slice(-2).join(' | ')})`;
    if (result.status !== exit) failures.push(`${c.name}: exit ${result.status}, expected ${exit} ${why}`);
    if (c.stdout && !c.stdout.test(result.stdout)) failures.push(`${c.name}: output lacks ${c.stdout}`);
    // untrusted comment text must never reach the log or a check-run summary
    if (c.printedNot) {
      const printed = `${result.stdout}\n${result.stderr}\n${read('posts.log')}`;
      if (c.printedNot.test(printed)) failures.push(`${c.name}: printed untrusted text matching ${c.printedNot}`);
    }
    // the recorders come only from the variable: the gate reads no repository file
    if (read('contents.log')) failures.push(`${c.name}: the gate read a repository file (${read('contents.log')})`);
    if (c.expect === null || c.unchanged) {
      // no verdict, or the verdict the newest check run shows already
      if (posts.length > 0) failures.push(`${c.name}: posted ${posts.length} check run(s), expected none (${JSON.stringify(posts[0])})`);
    } else if (posts.length !== 1) {
      failures.push(`${c.name}: posted ${posts.length} check runs, expected exactly 1 ${why}`);
    } else {
      // exactly one completed check run of the gate's name on exactly the head
      const [p] = posts;
      if (p.name !== 'Release gate (main)' || p.head_sha !== HEAD || p.status !== 'completed' || p.conclusion !== c.expect.conclusion) {
        failures.push(`${c.name}: posted ${p.name}/${p.head_sha}/${p.status}/${p.conclusion}, expected Release gate (main)/${HEAD}/completed/${c.expect.conclusion} (${p['output[summary]']}) ${why}`);
      }
      if (c.summary && !c.summary.test(p['output[summary]'] ?? '')) failures.push(`${c.name}: summary lacks ${c.summary} (${p['output[summary]']})`);
    }
    fs.rmSync(fake, { recursive: true, force: true });
  }
  return failures;
}

// Each condition of the gate removed or weakened alone must make a case fail.
const MUTATIONS = [
  { id: 'no-head-ref-check', from: '[ "$head_ref" != "staging" ] || ', to: '' },
  { id: 'no-head-repo-check', from: ' || [ "$head_repo" != "$REPO" ]', to: '' },
  { id: 'no-release-review', from: 'if [ "$release_verdict" != "pass" ]; then', to: 'if false; then' },
  { id: 'no-security-review', from: 'if [ "$security_verdict" != "pass" ]; then', to: 'if false; then' },
  { id: 'no-heavy-suite', from: 'missing+=("Full-stack E2E of ${E2E_REPO} on the release stack (branch staging, front-api at ${head_sha}, no other override): no completed run")', to: 'true' },
  // the accepted E2E run tested the release stack
  { id: 'e2e-any-branch-line', from: 'grep -Eq "Branch staging: app', to: 'grep -Eq "Branch (develop|staging|main): app' },
  { id: 'e2e-branch-env-unchecked', from: "            grep -Eq '^[^ ]+ +BRANCH: staging$' \"$1\" || return 1\n", to: '' },
  { id: 'e2e-overrides-unchecked', from: "if grep -Eq '^[^ ]+ +(APP|WALLET_API|BACKEND): *[^ ]' \"$1\"; then", to: 'if false; then' },
  { id: 'e2e-api-override-unchecked', from: '(APP|WALLET_API|BACKEND)', to: '(APP|WALLET_API)' },
  { id: 'e2e-wallet-override-unchecked', from: '(APP|WALLET_API|BACKEND)', to: '(APP|BACKEND)' },
  { id: 'e2e-front-api-input-any', from: '[ -z "$front_api_input" ] || [ "$front_api_input" = "$head_sha" ] || return 1', to: 'true' },
  // on pull_request only the exact release pull request, case-sensitively
  { id: 'pr-release-check-removed', from: 'if [ "$base_ref" != "main" ] || [ "$head_ref" != "staging" ] || [ "$head_repo" != "$REPO" ]; then', to: 'if false; then' },
  { id: 'pr-release-check-case-insensitive', from: 'if [ "$base_ref" != "main" ] || [ "$head_ref" != "staging" ] || [ "$head_repo" != "$REPO" ]; then', to: 'if [ "${base_ref,,}" != "main" ] || [ "${head_ref,,}" != "staging" ] || [ "${head_repo,,}" != "${REPO,,}" ]; then' },
  { id: 'pr-release-check-any-head', from: ' || [ "$head_ref" != "staging" ] || [ "$head_repo" != "$REPO" ]; then', to: ' || [ "$head_repo" != "$REPO" ]; then' },
  { id: 'pr-release-check-any-repo', from: ' || [ "$head_ref" != "staging" ] || [ "$head_repo" != "$REPO" ]; then', to: ' || [ "$head_ref" != "staging" ]; then' },
  // a pull_request run judges exactly the head of its event
  { id: 'pr-head-unchecked', from: 'if [ "$EVENT_NAME" = "pull_request" ] && [ "$head_sha" != "$PR_HEAD" ]; then', to: 'if false; then' },
  { id: 'pr-head-checked-on-every-event', from: 'if [ "$EVENT_NAME" = "pull_request" ] && [ "$head_sha" != "$PR_HEAD" ]; then', to: 'if [ "$head_sha" != "$PR_HEAD" ]; then' },
  // the recorders of the admin-only variable
  { id: 'recorders-any', from: 'if [[ "$recorders" != *" ${login,,} "* ]]; then', to: 'if false; then' },
  { id: 'recorders-empty-open', from: 'if [[ "$recorders" != *" ${login,,} "* ]]; then', to: 'if [ "$recorders" != " " ] && [[ "$recorders" != *" ${login,,} "* ]]; then' },
  { id: 'recorders-case-sensitive', from: 'recorders="${recorders}${recorder,,} "', to: 'recorders="${recorders}${recorder} "' },
  { id: 'recorders-from-file', from: '          recorders=" "\n          login_re=', to: '          RECORDERS=$(gh api "repos/${REPO}/contents/.github/release-recorders.json" --jq .content | base64 -d | jq -c .recorders)\n          recorders=" "\n          login_re=' },
  { id: 'recorders-malformed-partial', from: '              valid=""\n              break\n', to: '              continue\n' },
  { id: 'recorders-no-login-check', from: 'if ! [[ "$recorder" =~ $login_re ]]; then', to: 'if false; then' },
  { id: 'recorders-json-any-entry', from: ' and all(.[]; type == "string")', to: '' },
  // the record rule of every repository: per kind, each recorder's newest
  // entry (a clean record, or "blocked" from the recorder's own edited,
  // App-posted or malformed comment, for both kinds) counts
  { id: 'skip-tainted-comments', from: '              release_result[${login,,}]="blocked:${taint_reason}"\n              security_result[${login,,}]="blocked:${taint_reason}"\n', to: '' },
  { id: 'blocked-release-only', from: '              security_result[${login,,}]="blocked:${taint_reason}"\n', to: '' },
  { id: 'blocked-security-only', from: '              release_result[${login,,}]="blocked:${taint_reason}"\n', to: '' },
  { id: 'blocked-counts-as-pass', from: '                blocked:*) problems+=("${entry#blocked:}") ;;', to: '                blocked:*) pass=yes ;;' },
  { id: 'fails-dropped', from: '                *) problems+=("${entry} (${login})") ;;', to: '                *) ;;' },
  { id: 'no-pass-required', from: 'elif [ -n "$pass" ]; then', to: 'elif true; then' },
  { id: 'other-recorder-pass-overrides', from: 'release-review) release_result[${login,,}]=$result ;;', to: 'release-review) release_result[any]=$result ;;' },
  { id: 'other-recorder-pass-overrides-security', from: 'cloudflare-security-review) security_result[${login,,}]=$result ;;', to: 'cloudflare-security-review) security_result[any]=$result ;;' },
  { id: 'recorder-key-case-sensitive', from: 'release-review) release_result[${login,,}]=$result ;;', to: 'release-review) release_result[$login]=$result ;;' },
  { id: 'taint-no-edit-check', from: '$c.updated_at != $c.created_at or ', to: '' },
  { id: 'taint-no-app-check', from: ' or $c.performed_via_github_app != null', to: '' },
  { id: 'taint-record-still-counts', from: '              echo "::notice::A comment of the recorder ${login} is ${state} (edited, posted through an App, or a marker that does not parse); both kinds of ${login} are blocked until ${login} posts a newer clean record of each."\n              continue\n', to: '' },
  // a listed recorder's marker that does not parse blocks both kinds
  { id: 'malformed-not-blocking', from: ' elif $rec == null and (($c.body // "") | contains("A38-RELEASE-RECORD:v1")) then "malformed"', to: '' },
  { id: 'unmatched-marker-ignored', from: 'if $n == 1 then', to: 'if ($m | length) == 1 then' },
  { id: 'malformed-full-marker-only', from: 'contains("A38-RELEASE-RECORD:v1")', to: 'contains("<!-- A38-RELEASE-RECORD:v1 {")' },
  { id: 'malformed-reported-as-edited', from: 'taint_reason="malformed record - post a new record comment"', to: 'taint_reason="edited record - post a new record comment"' },
  // the permission read: exactly HTTP 404 means no collaborator
  { id: 'permission-any-404', from: "grep -Eq '^gh: .*\\(HTTP 404\\)$'", to: "grep -q '404'" },
  { id: 'permission-404-not-last-line', from: 'tail -n 1 "$workdir/permission.err" | ', to: 'cat "$workdir/permission.err" | ' },
  { id: 'permission-any-failure-none', from: '                cat "$workdir/permission.err" >&2\n                exit 1\n', to: '                permission=0\n' },
  { id: 'permission-404-fails', from: "elif tail -n 1 \"$workdir/permission.err\" | grep -Eq '^gh: .*\\(HTTP 404\\)$'; then", to: 'elif false; then' },
  { id: 'taint-any-commenter', from: '              continue\n            fi\n            if [ "$state" != "clean" ]; then', to: '            fi\n            if [ "$state" != "clean" ]; then' },
  // the pull_request run carries the verdict; the other runs end green
  { id: 'pr-failure-green', from: '          if [ "$EVENT_NAME" = "pull_request" ]; then\n            exit 1\n          fi\n', to: '' },
  { id: 'every-failure-red', from: 'if [ "$EVENT_NAME" = "pull_request" ]; then\n            exit 1', to: 'if true; then\n            exit 1' },
  { id: 'record-any-head', from: '            [ "$head" = "$head_sha" ] || continue\n            [ "$user_type" = "User" ] || continue\n', to: '            [ "$user_type" = "User" ] || continue\n' },
  { id: 'record-any-association', from: '              OWNER | MEMBER | COLLABORATOR | CONTRIBUTOR) ;;\n              *) continue ;;\n', to: '              *) ;;\n' },
  { id: 'record-any-account-type', from: '            [ "$user_type" = "User" ] || continue\n', to: '' },
  { id: 'record-not-bot-only', from: '[ "$user_type" = "User" ] || continue', to: '[ "$user_type" != "Bot" ] || continue' },
  { id: 'record-no-permission-read', from: '[ "$permission" -eq 0 ]', to: 'false' },
  { id: 'record-read-permission-counts', from: 'select(. == "admin" or . == "maintain" or . == "write")', to: 'select(. != "none")' },
  { id: 'record-first-wins', from: 'release-review) release_result[${login,,}]=$result ;;', to: 'release-review) [ -n "${release_result[${login,,}]:-}" ] || release_result[${login,,}]=$result ;;' },
  { id: 'record-list-order', from: 'sort_by(.created_at, .id) | .[]', to: '.[]' },
  { id: 'record-several-markers', from: 'if $n == 1 then', to: 'if $n >= 1 then' },
  { id: 'record-extra-keys', from: ' and ($r | keys) == ["head", "kind", "result"]', to: '' },
  // strict validation of the record values in jq, before bash sees them
  { id: 'record-any-kind-accepted', from: '                 and ($r.kind == "release-review" or $r.kind == "cloudflare-security-review")\n', to: '' },
  { id: 'record-any-head-accepted', from: '                 and ($r.head | type) == "string" and ($r.head | test("^[0-9a-f]{40}$"))\n', to: '' },
  { id: 'record-head-type-unchecked', from: '($r.head | type) == "string" and ($r.head | test(', to: '($r.head | test(' },
  { id: 'record-any-result-accepted', from: '                 and ($r.result == "pass" or $r.result == "fail")\n', to: '' },
  { id: 'e2e-any-front-api', from: 'front-api ${head_sha}\\$', to: 'front-api [0-9a-f]{40}\\$' },
  { id: 'e2e-any-conclusion', from: 'elif [ "$e2e_conclusion" != "success" ]; then', to: 'elif false; then' },
  { id: 'e2e-oldest-decides', from: '.workflow_runs | sort_by(.run_started_at // .created_at) | reverse | .[]', to: '.workflow_runs | .[]' },
  { id: 'e2e-any-success-counts', from: '.workflow_runs | sort_by(.run_started_at // .created_at) | reverse | .[]', to: '.workflow_runs | sort_by(.conclusion != "success") | .[]' },
  { id: 'e2e-rerun-start-ignored', from: 'sort_by(.run_started_at // .created_at)', to: 'sort_by(.created_at)' },
  // a run not completed withdraws until it ends
  { id: 'e2e-completed-runs-only', from: 'select(.event == "workflow_dispatch" and ', to: 'select(.status == "completed" and .event == "workflow_dispatch" and ' },
  { id: 'e2e-pending-not-judged', from: 'elif [ "$e2e_status" != "completed" ]; then', to: 'elif false; then' },
  { id: 'e2e-unresolved-pending-skipped', from: 'unknown) if [ "$run_status" = "completed" ]; then continue; fi ;;', to: 'unknown) continue ;;' },
  { id: 'e2e-unresolved-completed-counts', from: 'unknown) if [ "$run_status" = "completed" ]; then continue; fi ;;', to: 'unknown) ;;' },
  { id: 'e2e-other-stack-counts', from: '              other) continue ;;\n', to: '' },
  { id: 'e2e-any-attempt-decides', from: ' and .run_attempt == $a)', to: ')' },
  { id: 'e2e-earlier-attempts-ignored', from: 'select(.name == "Resolve heads" and .conclusion == "success")] | .[].id', to: 'select(false)] | .[].id' },
  { id: 'e2e-earlier-resolve-any-conclusion', from: 'select(.name == "Resolve heads" and .conclusion == "success")] | .[].id', to: 'select(.name == "Resolve heads")] | .[].id' },
  { id: 'e2e-any-branch', from: ' and (.head_branch == "develop" or .head_branch == "staging" or .head_branch == "main")', to: '' },
  { id: 'e2e-any-repo', from: ' and .head_repository.full_name == $repo and ', to: ' and ' },
  { id: 'e2e-branch-unproven', from: '              identical | ahead) ;;\n              *) continue ;;\n', to: '              *) ;;\n' },
  { id: 'e2e-branch-behind-counts', from: '              identical | ahead) ;;', to: '              identical | ahead | behind) ;;' },
  { id: 'e2e-branch-compare-error-counts', from: '</dev/null 2>/dev/null) || on_branch=""', to: '</dev/null 2>/dev/null) || on_branch="identical"' },
  { id: 'e2e-branch-sha-unchecked', from: '            [[ "$run_sha" =~ ^[0-9a-f]{40}$ ]] || continue\n', to: '' },
  { id: 'e2e-any-event', from: 'select(.event == "workflow_dispatch" and ', to: 'select(' },
  { id: 'e2e-resolve-any-conclusion', from: 'select(.name == "Resolve heads" and .conclusion == "success" and .run_attempt == $a)', to: 'select(.name == "Resolve heads" and .run_attempt == $a)' },
  // the verdict is posted only when it differs from the newest check run
  { id: 'repost-unchanged', from: 'if [ -n "$latest" ] && [ "$latest" = "$(jq -cn', to: 'if false && [ "$latest" = "$(jq -cn' },
  { id: 'dedupe-ignores-summary', pairs: [['[(.conclusion // ""), (.output.summary // "")] | @json', '[(.conclusion // ""), ""] | @json'], ["'[$c, $s]'", "'[$c, \"\"]'"]] },
  { id: 'dedupe-ignores-conclusion', pairs: [['[(.conclusion // ""), (.output.summary // "")] | @json', '["", (.output.summary // "")] | @json'], ["'[$c, $s]'", "'[\"\", $s]'"]] },
  { id: 'posted-in-progress', from: '-f status=completed -f conclusion="$1"', to: '-f status=in_progress' },
  // a pull_request run never ends green without judging
  { id: 'closed-pr-green', from: '              echo "::error::Pull request #${PR} is ${state}; this pull_request run judges nothing and fails."\n              exit 1\n', to: '              exit 0\n' },
  { id: 'error-leaves-pass', from: 'finish failure "The evaluation stopped"', to: 'finish success "The evaluation stopped"' },
  { id: 'no-exit-trap', from: 'trap on_exit EXIT', to: 'true' },
  { id: 'base-any', from: 'if [ "$base_ref" != "main" ]; then', to: 'if false; then' },
  { id: 'pr-number-leading-zero', from: "            '' | 0* | *[!0-9]*)", to: "            '' | *[!0-9]*)" },
  { id: 'closed-judged', from: 'if [ "$state" != "open" ]; then', to: 'if false; then' },
];

function runMutations(text) {
  const failures = [];
  const rows = [];
  for (const m of MUTATIONS) {
    // one replacement, or several (pairs) for a change in two places
    const pairs = m.pairs ?? [[m.from, m.to]];
    const missing = pairs.find(([from]) => !text.includes(from));
    if (missing) {
      failures.push(`mutation ${m.id} not applied: '${missing[0]}' is not in the workflow`);
      continue;
    }
    const caught = runCases(pairs.reduce((t, [from, to]) => t.replace(from, to), text));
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
