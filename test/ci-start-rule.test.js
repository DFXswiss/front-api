'use strict';
// Enforcement of the CI start rule (CONTRIBUTING.md, CI start rule), arm
// ci_start_rule of test/test-a38-guard.sh. It parses every workflow with a
// YAML parser and fails when:
//   a) a job outside the LIGHT, CONTROL and DEPLOY lists below can start on an
//      automatic trigger (anything but workflow_dispatch and workflow_call),
//      or a light workflow starts on anything but pull_request, push to
//      listed long-lived branches, workflow_dispatch and workflow_call;
//   b) a light, control or deploy job has services or a container, a light
//      or control job (or a deploy job on pull requests) has a Docker
//      build/compose step or `uses: docker://`, a light job drives a browser
//      (playwright, puppeteer, browser-actions, cypress) or starts a service
//      (systemctl start, service ... start, pg_ctl), any of them runs `gh workflow run`, `gh run
//      rerun` or a dispatch (except the image-published notice of a deploy
//      job) or calls a local workflow outside the light set, or a control job
//      has other steps than its listed ones, a build/test command (npm, npx,
//      node, yarn, pnpm, make, docker, bash test/) or an unlisted action;
//      every light workflow also has workflow_dispatch and push (rule a);
//   c) a job of a pull_request(_target) workflow outside CONTROL lacks the
//      exact draft/label gate, or the pull_request types are not listed or
//      are not exactly opened, synchronize, reopened, labeled (never
//      ready_for_review);
//   d) a workflow on pull_request(_target) or push outside DEPLOY and the
//      named serialized control workflows lacks cancel-in-progress true and
//      the group exactly `${{ github.workflow }}-${{
//      github.event.pull_request.number || github.ref }}` (pull request
//      workflows) or `${{ github.workflow }}-${{ github.ref }}` (push only),
//      control workflows included, or a DEPLOY or
//      serialized control workflow cancels (front-api-stg and
//      auto-release-pr keep their fixed groups with cancel-in-progress false);
//   e) a workflow outside CONTROL has schedule or workflow_run, or an if:
//      names a label other than `ci` (no `ci:full`).
// A new heavy suite is a workflow with `on: workflow_dispatch` (and
// workflow_call) only; it needs no entry here.

const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const repoRoot = path.resolve(__dirname, '..');
const workflowDir = path.join(repoRoot, '.github', 'workflows');

// file:job. Light: format, lint, types, build, unit tests without any service,
// normally under five minutes on the runner.
const LIGHT = new Set(['test.yml:test']);
const LIGHT_FILES = new Set([...LIGHT].map((k) => k.split(':')[0]));
// Control workflows run no build and no test of the change.
const CONTROL = new Set([
  'a38-guard.yml:guard',
  'a38-pr-event.yml:event',
  'release-source-branch.yml:release-source',
  'auto-release-pr.yaml:create-release-pr',
]);
// The exact steps (name, else uses or run) of each control job. Control jobs
// run ungated on pull requests (also drafts without `ci`), so a new step
// changes this list in the same pull request and is reviewed as control work.
const CONTROL_STEPS = {
  'a38-guard.yml:guard': ['dfx pr guard'],
  'a38-pr-event.yml:event': ['Signal the pull request event to the A38 guard'],
  'release-source-branch.yml:release-source': [
    'Reject any head other than the previous branch of the release path',
    'Checkout',
    // git and scripts/release-ancestry.sh only (#58), no build or test
    'Require one merge base with the base branch',
    'Reject staging commits that are not on develop',
  ],
  'auto-release-pr.yaml:create-release-pr': ['Checkout', 'Open the missing release pull requests'],
};
// The only actions a control step may use.
const CONTROL_ACTIONS = ['actions/checkout', 'DFXswiss/agent/.github/actions/a38-guard'];
// A control step never installs, builds, tests or runs a container.
const BUILD_OR_TEST_COMMAND = /(^|[\s;&|(`$])(npm|npx|node|yarn|pnpm|make|docker|docker-compose)(\s|$)|bash\s+(\.\/)?test\//m;
// A light job drives no browser and starts no service.
const BROWSER_OR_SERVICE =
  /playwright\s+(install|test)|puppeteer|browser-actions\/|cypress|systemctl\s+start|\bservice\s+\S+\s+start\b|pg_ctl/i;
// No automatically started job starts another workflow run.
const START_WORKFLOW_COMMAND = /\bgh\s+(workflow\s+run|run\s+rerun)\b/;
// The one dispatch allowed: a deploy job tells the deployment environment
// that its image is published (a repository_dispatch into another
// repository, no CI run of this repository).
const DEPLOY_NOTIFY = /-f\s+event_type=image-published\b/;
const PR_GROUP = '${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}';
const PUSH_GROUP = '${{ github.workflow }}-${{ github.ref }}';
// Deploy workflows keep their serialization and never cancel a publish.
const DEPLOY = new Set([
  'front-api-dev.yaml:build-and-push',
  'front-api-stg.yaml:build-and-push',
  'front-api-prd.yaml:build-and-push',
  // The core package publish (#50): on a push to main that changes
  // packages/core, build then publish to npmjs; never cancelled.
  'core-publish.yaml:build',
  'core-publish.yaml:publish',
]);
// Control workflows serialized by design (cancel-in-progress: false), exempt
// from rule d: the guard queues its events per head and sweeps alone; the
// release automation must not cancel a run that is opening a pull request.
const SERIALIZED_CONTROL = new Set(['a38-guard.yml', 'auto-release-pr.yaml']);

// Fixed groups of the serialized workflows; a newer run queues behind them.
const SERIALIZED_GROUPS = {
  'front-api-stg.yaml': 'front-api-stg',
  'auto-release-pr.yaml': 'auto-release-pr',
};

const MANUAL_TRIGGERS = new Set(['workflow_dispatch', 'workflow_call']);
const LIGHT_TRIGGERS = new Set(['pull_request', 'push', 'workflow_dispatch', 'workflow_call']);
const LONG_LIVED_BRANCHES = new Set(['develop', 'staging', 'main']);
const PR_TRIGGERS = ['pull_request', 'pull_request_target'];
// No ready_for_review, by the shared CI start rule of the five repositories:
// leaving draft must not start CI (a draft gets its light checks from the
// label `ci`), and where a guard acts with an App token, a run started by its
// Ready would make it return a Triage or fork pull request to draft without
// end. Here the guard uses GITHUB_TOKEN, whose Ready starts no run.
const ALLOWED_PR_TYPES = ['opened', 'synchronize', 'reopened', 'labeled'];
// Every `labeled` event re-runs the light checks of a pull request that is not
// a draft or carries `ci`; it never skips them there, because a newer suite of
// skipped jobs counts as passing and would hide an older red run of the head.
const GATE =
  "github.event_name != 'pull_request' || !github.event.pull_request.draft || contains(github.event.pull_request.labels.*.name, 'ci')";

const normalise = (text) => String(text).replace(/\s+/g, ' ').trim();
const fileOf = (key) => key.split(':')[0];

function triggersOf(workflow) {
  // YAML 1.1 parsers read `on` as true; the yaml package reads 1.2, keep both.
  const on = workflow.on ?? workflow[true];
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((t) => [t, null]));
  return on ?? {};
}

function isDockerStep(step) {
  const uses = String(step.uses ?? '');
  const run = String(step.run ?? '');
  return /^docker(\/|:\/\/)/.test(uses) || /\bdocker(\s+(build|buildx|compose|run)|-compose)\b/.test(run);
}

function kindOf(key) {
  if (LIGHT.has(key)) return 'light';
  if (CONTROL.has(key)) return 'control';
  if (DEPLOY.has(key)) return 'deploy';
  return null;
}

function labelNamesIn(expression) {
  const text = String(expression);
  const names = [];
  for (const m of text.matchAll(/label\.name\s*[!=]=\s*'([^']*)'/g)) names.push(m[1]);
  for (const m of text.matchAll(/labels\.\*\.name\s*,\s*'([^']*)'/g)) names.push(m[1]);
  for (const m of text.matchAll(/'([^']*)'\s*[!=]=\s*github\.event\.label\.name/g)) names.push(m[1]);
  return names;
}

function check(dir) {
  const problems = [];
  const fail = (rule, message) => problems.push(`${rule}) ${message}`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort();
  if (files.length === 0) fail('a', 'no workflow found');

  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const workflow = YAML.parse(text) ?? {};
    const triggers = triggersOf(workflow);
    const triggerNames = Object.keys(triggers);
    const automatic = triggerNames.filter((t) => !MANUAL_TRIGGERS.has(t));
    const prTriggers = PR_TRIGGERS.filter((t) => t in triggers);
    const jobs = workflow.jobs ?? {};
    const jobKeys = Object.keys(jobs).map((job) => `${file}:${job}`);
    const isControl = jobKeys.length > 0 && jobKeys.every((k) => CONTROL.has(k));
    const isDeploy = jobKeys.length > 0 && jobKeys.every((k) => DEPLOY.has(k));

    // a) only listed jobs may start by themselves
    if (automatic.length > 0) {
      for (const key of jobKeys) {
        if (!LIGHT.has(key) && !CONTROL.has(key) && !DEPLOY.has(key)) {
          fail('a', `${key} is not light, control or deploy but starts on ${automatic.join(', ')}; a heavy suite is workflow_dispatch/workflow_call only`);
        }
      }
    }

    // b) no light, control or deploy job uses a service or a container;
    //    Docker only where a deploy job builds its image (and not on pull
    //    requests). No such job starts another workflow or calls a local
    //    reusable workflow outside the light set.
    for (const [job, body] of Object.entries(jobs)) {
      const key = `${file}:${job}`;
      const kind = kindOf(key);
      if (kind === null) continue;
      if (kind === 'light') {
        for (const step of body.steps ?? []) {
          const command = `${step.uses ?? ''}\n${step.run ?? ''}`;
          if (BROWSER_OR_SERVICE.test(command)) {
            fail('b', `${key} is light but uses a browser or starts a service (${step.name ?? step.uses ?? step.run})`);
          }
        }
      }
      if (body.services) fail('b', `${key} is ${kind} but has services`);
      if (body.container) fail('b', `${key} is ${kind} but runs in a container`);
      const dockerAllowed = kind === 'deploy' && prTriggers.length === 0;
      if (typeof body.uses === 'string' && body.uses.startsWith('./') && !LIGHT_FILES.has(path.basename(body.uses))) {
        fail('b', `${key} is ${kind} but calls the local workflow ${body.uses}, which is not light`);
      }
      for (const step of body.steps ?? []) {
        const label = step.name ?? step.uses ?? step.run;
        if (isDockerStep(step) && !dockerAllowed) fail('b', `${key} is ${kind} but builds or runs Docker (${label})`);
        if (typeof step.uses === 'string' && step.uses.startsWith('./.github/workflows/')) {
          fail('b', `${key} is ${kind} but uses the local workflow ${step.uses}`);
        }
        const run = String(step.run ?? '');
        if (START_WORKFLOW_COMMAND.test(run)) fail('b', `${key} is ${kind} but starts a workflow run (${label})`);
        if (/\/dispatches\b/.test(run) && !(kind === 'deploy' && DEPLOY_NOTIFY.test(run))) {
          fail('b', `${key} is ${kind} but sends a dispatch event (${label})`);
        }
      }
    }

    // b) a control job builds and tests nothing: exactly its listed steps, no
    //    build or test command and only the listed actions
    for (const [job, body] of Object.entries(jobs)) {
      const key = `${file}:${job}`;
      if (!CONTROL.has(key)) continue;
      const steps = body.steps ?? [];
      const names = steps.map((s) => s.name ?? s.uses ?? s.run);
      if (JSON.stringify(names) !== JSON.stringify(CONTROL_STEPS[key])) {
        fail('b', `${key} steps ${JSON.stringify(names)} differ from the listed control steps ${JSON.stringify(CONTROL_STEPS[key])}`);
      }
      if (body.uses) fail('b', `${key} is control but calls the reusable workflow ${body.uses}`);
      for (const step of steps) {
        if (step.run !== undefined && BUILD_OR_TEST_COMMAND.test(String(step.run))) {
          fail('b', `${key} is control but builds or tests (${step.name ?? step.run})`);
        }
        if (step.uses !== undefined && !CONTROL_ACTIONS.some((a) => String(step.uses).startsWith(`${a}@`))) {
          fail('b', `${key} is control but uses ${step.uses}`);
        }
      }
    }

    // a) a light workflow starts only on pull_request (gated), push to the
    //    long-lived branches, workflow_dispatch and workflow_call
    const isLight = jobKeys.some((k) => LIGHT.has(k));
    if (isLight && !isControl) {
      for (const trigger of triggerNames) {
        if (!LIGHT_TRIGGERS.has(trigger)) fail('a', `${file} is light but starts on ${trigger}`);
      }
      // CONTRIBUTING.md promises `gh workflow run <file> --ref <branch>` and a
      // push run on the long-lived branches (the check of a release head).
      if (!('workflow_dispatch' in triggers)) fail('a', `${file} is light but has no workflow_dispatch`);
      if (!('push' in triggers)) fail('a', `${file} is light but has no push to a long-lived branch`);
      if ('push' in triggers) {
        const branches = triggers.push?.branches;
        if (!Array.isArray(branches) || branches.length === 0) {
          fail('a', `${file}: push must list its branches`);
        } else {
          const other = branches.filter((b) => !LONG_LIVED_BRANCHES.has(b));
          if (other.length > 0) fail('a', `${file}: push branches ${other.join(', ')} are not develop, staging or main`);
        }
      }
    }

    // d) deploy and serialized control workflows never cancel a run
    if (isDeploy || SERIALIZED_CONTROL.has(file)) {
      const concurrency = workflow.concurrency;
      if (typeof concurrency === 'object' && concurrency?.['cancel-in-progress'] !== undefined && concurrency['cancel-in-progress'] !== false) {
        fail('d', `${file} is serialized by design and must not cancel (cancel-in-progress: false)`);
      }
      for (const [job, body] of Object.entries(jobs)) {
        if (body.concurrency?.['cancel-in-progress'] !== undefined && body.concurrency['cancel-in-progress'] !== false) {
          fail('d', `${file}:${job} is serialized by design and must not cancel`);
        }
      }
    }
    if (file in SERIALIZED_GROUPS) {
      const concurrency = workflow.concurrency;
      if (concurrency?.group !== SERIALIZED_GROUPS[file] || concurrency?.['cancel-in-progress'] !== false) {
        fail('d', `${file} must keep the group ${SERIALIZED_GROUPS[file]} with cancel-in-progress: false`);
      }
    }

    // c) pull request workflows: explicit types and the exact gate on every job
    if (prTriggers.length > 0 && !isControl) {
      for (const trigger of prTriggers) {
        const types = triggers[trigger]?.types;
        if (!Array.isArray(types) || types.length === 0) {
          fail('c', `${file}: ${trigger} must list its types explicitly`);
          continue;
        }
        const extra = types.filter((t) => !ALLOWED_PR_TYPES.includes(t));
        if (extra.length > 0) fail('c', `${file}: ${trigger} types ${extra.join(', ')} are not allowed`);
        const missing = ALLOWED_PR_TYPES.filter((t) => !types.includes(t));
        if (missing.length > 0) fail('c', `${file}: ${trigger} types must include ${missing.join(', ')}`);
      }
      for (const [job, body] of Object.entries(jobs)) {
        if (CONTROL.has(`${file}:${job}`)) continue;
        if (normalise(body.if ?? '') !== normalise(GATE)) {
          fail('c', `${file}:${job} lacks the draft/label gate of the CI start rule`);
        }
      }
    }

    // d) a newer commit cancels the older run: exactly one group per pull
    //    request or pushed ref, also for control workflows
    const needsGroup = (prTriggers.length > 0 || 'push' in triggers) && !isDeploy && !SERIALIZED_CONTROL.has(file);
    if (needsGroup) {
      const concurrency = workflow.concurrency;
      const group = typeof concurrency === 'string' ? concurrency : concurrency?.group;
      const cancels = typeof concurrency === 'object' && concurrency?.['cancel-in-progress'] === true;
      const expected = prTriggers.length > 0 ? PR_GROUP : PUSH_GROUP;
      if (!group) {
        fail('d', `${file} has no workflow concurrency group`);
      } else if (normalise(group) !== expected) {
        fail('d', `${file}: the concurrency group must be exactly ${expected}`);
      }
      if (!cancels) fail('d', `${file}: concurrency must have cancel-in-progress: true`);
    }

    // e) no schedule or workflow_run outside control, no label but `ci`
    for (const trigger of ['schedule', 'workflow_run']) {
      if (trigger in triggers && !isControl) fail('e', `${file} starts on ${trigger} but is no control workflow`);
    }
    if (/ci:full/i.test(text)) fail('e', `${file} names ci:full; no label starts a heavy suite`);
    for (const [job, body] of Object.entries(jobs)) {
      const conditions = [body.if, ...(body.steps ?? []).map((s) => s.if)].filter((c) => c !== undefined);
      for (const condition of conditions) {
        for (const name of labelNamesIn(condition)) {
          if (name.toLowerCase() !== 'ci') fail('e', `${file}:${job} tests the label '${name}'; only the label ci is allowed`);
        }
      }
    }
  }

  // every listed workflow exists, so no list entry outlives its file
  for (const key of [...LIGHT, ...CONTROL, ...DEPLOY]) {
    if (!files.includes(fileOf(key))) fail('a', `${key} is listed but ${fileOf(key)} does not exist`);
  }
  return problems;
}

module.exports = { check, GATE, LIGHT, CONTROL, DEPLOY, SERIALIZED_CONTROL };

if (require.main === module) {
  const problems = check(process.argv[2] ?? workflowDir);
  if (problems.length > 0) {
    for (const p of problems) console.error(`FAIL: ci_start_rule: ${p}`);
    process.exit(1);
  }
  console.log('ok front-api ci start rule');
}
