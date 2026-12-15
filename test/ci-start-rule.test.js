'use strict';
// Enforcement of the CI start rule (CONTRIBUTING.md, CI start rule): no CI
// before Review 1. Arm ci_start_rule of test/test-a38-guard.sh. It parses every
// workflow with a YAML parser and fails when:
//   a) a job outside the LIGHT, GATE, CANCELLER, CONTROL and DEPLOY lists below
//      can start on an automatic trigger (anything but workflow_dispatch and
//      workflow_call), or a light workflow starts on anything but push to
//      exactly develop, staging and main, the release pull requests,
//      workflow_dispatch (with the inputs pr and head) and workflow_call;
//   b) a light, gate, canceller, control or deploy job has services or a
//      container, Docker outside the image build of a deploy job, a light job
//      drives a browser or starts a service, a job other than the gate starts
//      another workflow run or sends a dispatch (except the image-published
//      notice of a deploy job; the release gate's one printed start hint, a
//      quoted data line, is exempt), a control job has other steps than its listed
//      ones, a build/test command or an unlisted action, or the gate checks
//      out or runs anything, dispatches other workflows than the light ones,
//      or its dispatch command or its head check differ from the pinned lines;
//   c) a job can take a runner on a pull-request-related event (pull_request*,
//      issue_comment, workflow_run, check_run, check_suite, status,
//      merge_group) of an ordinary pull request without the Review 1 gate:
//      every such job is the exact gate job, the exact guard marker condition,
//      release-pull-request-only (pull_request into staging/main only, with
//      the exact release gate; Release source branch is the listed fail-closed
//      exception) or skipped (`if: false`); the light workflow has the exact
//      job condition, including the dispatch head check;
//   d) concurrency: a light workflow and its canceller have exactly the light
//      group with cancel-in-progress true; the control signals keep one group
//      per pull request or ref with cancel-in-progress true; deploy and the
//      serialized control workflows cancel no run in progress
//      (cancel-in-progress: false; a newer run replaces a waiting one) and
//      keep their groups;
//   e) a workflow outside CONTROL has schedule or workflow_run, an if: names a
//      label other than `ci`, or a workflow names ci:full;
//   f) a job other than the owner of a required check carries a required check
//      name, or any job carries a check name of the release gate (a skipped
//      job of that name counts as passed); a name of the release gate (its
//      workflow or a job) carries "A38";
//   g) a light workflow has not exactly one canceller: on push with
//      branches-ignore exactly develop, staging, main, and only skipped jobs;
//   h) a workflow's complete trigger set (with push branches, pull request
//      bases and types, crons, workflow_run sources, manual input names)
//      differs from TRIGGER_ALLOWLIST, an unlisted workflow starts other than
//      by hand, or any workflow uses status, check_suite, check_run,
//      merge_group, pull_request_target or pull_request_review(_comment);
//   i) a whole-file-pinned control workflow (gate, canceller, guard, a38 pr
//      event, release source branch, release gate) differs from its pinned
//      content hash;
//   j) a workflow sets no workflow-level permissions, or any workflow or job
//      other than the release gate's gate and verdict jobs may write check
//      runs (checks: write or write-all): the check runs "release gate" and
//      "release gate / <item>" are written only by them; in the release gate,
//      only the verdict job may write Actions (to cancel its own run).
// A new heavy suite is a workflow with `on: workflow_dispatch` (and
// workflow_call) only; it needs no entry here.
//
// Run directly, it checks .github/workflows, then proves every rule: each
// mutation of MUTATIONS alone (on a copy) must make the check or the gate
// scenarios fail. The matrix runs in one worker process per CPU, within the
// limit of the light job `test`.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const YAML = require('yaml');

const repoRoot = path.resolve(__dirname, '..');
const workflowDir = path.join(repoRoot, '.github', 'workflows');

// file:job. Light: format, lint, types, build, unit tests without any service,
// normally under five minutes on the runner.
const LIGHT = new Set(['test.yml:test']);
const LIGHT_FILES = [...new Set([...LIGHT].map((k) => k.split(':')[0]))].sort();
// The gate that dispatches the light workflows after Review 1.
const GATE_FILE = 'ci-after-review-1.yml';
const GATE = `${GATE_FILE}:gate`;
const GATE_STEPS = ['Dispatch the light checks of the reviewed head'];
// Canceller workflow of each light workflow.
const CANCELLERS = { 'cancel-light-test.yml': 'test.yml' };
const CANCELLER_KEYS = new Set(['cancel-light-test.yml:cancel']);
// Control workflows run no build and no test of the change.
const CONTROL = new Set([
  'a38-guard.yml:guard',
  'a38-pr-event.yml:event',
  'release-source-branch.yml:release-source',
  'auto-release-pr.yaml:create-release-pr',
  'release-gate-main.yml:release-prs',
  'release-gate-main.yml:release-gate',
  'release-gate-main.yml:release-verdict',
]);
const CONTROL_STEPS = {
  // API reads and the check runs of the head only, no checkout, build or test
  'release-gate-main.yml:release-prs': ['List the open release pull requests into main'],
  'release-gate-main.yml:release-gate': ['Judge the items of the release gate on the head of the release pull request'],
  'release-gate-main.yml:release-verdict': ['Judge the release pull request and end its run by the release gate'],
  'a38-guard.yml:guard': ['dfx pr guard'],
  'a38-pr-event.yml:event': ['Require a release pull request, case-sensitively', 'Signal the pull request event to the A38 guard'],
  'release-source-branch.yml:release-source': [
    'Reject any head other than the previous branch of the release path',
    'Checkout',
    // git and scripts/release-ancestry.sh only (#58), no build or test
    'Require one merge base with the base branch',
    'Reject staging commits that are not on develop',
  ],
  'auto-release-pr.yaml:create-release-pr': ['Checkout', 'Open the missing release pull requests'],
};
const CONTROL_ACTIONS = ['actions/checkout', 'DFXswiss/agent/.github/actions/a38-guard'];
const BUILD_OR_TEST_COMMAND = /(^|[\s;&|(`$])(npm|npx|node|yarn|pnpm|make|docker|docker-compose)(\s|$)|bash\s+(\.\/)?test\//m;
const BROWSER_OR_SERVICE =
  /playwright\s+(install|test)|puppeteer|browser-actions\/|cypress|systemctl\s+start|\bservice\s+\S+\s+start\b|pg_ctl/i;
const START_WORKFLOW_COMMAND = /\bgh\s+(workflow\s+run|run\s+rerun)\b/;
const DEPLOY_NOTIFY = /-f\s+event_type=image-published\b/;
const PR_GROUP = '${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}';
const PUSH_GROUP = '${{ github.workflow }}-${{ github.ref }}';
const DEPLOY = new Set([
  'front-api-dev.yaml:build-and-push',
  'front-api-stg.yaml:build-and-push',
  'front-api-prd.yaml:build-and-push',
]);
const SERIALIZED_CONTROL = new Set(['a38-guard.yml', 'auto-release-pr.yaml', 'release-gate-main.yml']);
const SERIALIZED_GROUPS = {
  'front-api-stg.yaml': 'front-api-stg',
  'auto-release-pr.yaml': 'auto-release-pr',
};
// Required checks (CONTRIBUTING.md, CI runs) and the one job that owns each name.
const REQUIRED_CHECK_OWNERS = {
  test: 'test.yml:test',
  'Release source branch': 'release-source-branch.yml:release-source',
};

const MANUAL_TRIGGERS = new Set(['workflow_dispatch', 'workflow_call']);
const LIGHT_TRIGGERS = new Set(['pull_request', 'push', 'workflow_dispatch', 'workflow_call']);
const LONG_LIVED_BRANCHES = ['develop', 'main', 'staging'];
const RELEASE_BASES = ['main', 'staging'];
const LIGHT_PR_TYPES = ['opened', 'reopened', 'synchronize'];
const PR_RELATED = /^(pull_request.*|issue_comment|workflow_run|check_run|check_suite|status|merge_group)$/;

// A release pull request: develop -> staging or staging -> main of this repository.
const RELEASE_PR =
  "github.event.pull_request.head.repo.full_name == github.repository && ((github.event.pull_request.base.ref == 'staging' && github.event.pull_request.head.ref == 'develop') || (github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.ref == 'staging'))";
// The light job: push to a long-lived branch, a release pull request, or a
// dispatch whose head is still the branch head.
const LIGHT_IF = `(github.event_name == 'push' && (github.ref == 'refs/heads/develop' || github.ref == 'refs/heads/staging' || github.ref == 'refs/heads/main')) || (github.event_name == 'pull_request' && ${RELEASE_PR}) || github.event_name == 'workflow_dispatch'`;
// A dispatch whose head is no longer the branch head is never skipped (a
// skipped required check counts as passed): the first step of the light job,
// before any checkout, fails it.
const LIGHT_HEAD_STEP = 'Require the dispatched head to be the branch head';
const LIGHT_HEAD_STEP_ENV = {
  EVENT_NAME: '${{ github.event_name }}',
  INPUT_HEAD: '${{ inputs.head }}',
  EVENT_SHA: '${{ github.sha }}',
  BASE_REF: '${{ github.event.pull_request.base.ref }}',
  HEAD_REF: '${{ github.event.pull_request.head.ref }}',
  HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
  THIS_REPO: '${{ github.repository }}',
};
// Status functions that let a step run after a failed step.
// GitHub expression semantics (docs: Expressions, operators): falsy are
// false, 0, -0, '', null and NaN; == compares strings without case, values of
// the same type directly, arrays and objects by identity, and otherwise
// coerces both sides to numbers (null 0, true 1, false 0, a string its number
// with '' as 0 and anything else NaN, an array or object NaN); NaN equals
// nothing. format() replaces {n} and reads {{ and }} as literal braces.
function ghTruthy(v) {
  return !(v === '' || v === 0 || v === null || v === undefined || v === false || (typeof v === 'number' && Number.isNaN(v)));
}
function ghToNumber(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? 0 : Number(t);
  }
  return NaN;
}
function ghEqual(a, b) {
  const x = a === undefined ? null : a;
  const y = b === undefined ? null : b;
  if (typeof x === 'string' && typeof y === 'string') return x.toLowerCase() === y.toLowerCase();
  const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? 'object' : typeof v);
  if (kind(x) === kind(y)) return kind(x) === 'number' ? !Number.isNaN(x) && x === y : x === y;
  const nx = ghToNumber(x);
  const ny = ghToNumber(y);
  return !Number.isNaN(nx) && !Number.isNaN(ny) && nx === ny;
}
function ghFormat(template, args) {
  const text = String(template);
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('{{', i)) {
      out += '{';
      i += 2;
    } else if (text.startsWith('}}', i)) {
      out += '}';
      i += 2;
    } else if (text[i] === '{') {
      const m = /^\{(\d+)\}/.exec(text.slice(i));
      if (!m) throw new Error(`format: bad placeholder in ${text}`);
      out += String(args[Number(m[1])] ?? '');
      i += m[0].length;
    } else if (text[i] === '}') {
      throw new Error(`format: lone } in ${text}`);
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
// Expression semantics, checked on every run (and the seven conditions GitHub
// runs after a failed step).
const EXPRESSION_CASES = [
  ["1 == '1'", true],
  ['null == 0', true],
  ['false == 0', true],
  ["'' == 0", true],
  ["fromJSON('true') == 1", true],
  ["contains(fromJSON('[1]'), '1')", true],
  ["format('{{0}}', 'x')", '{0}'],
  ["format('{{0}}', 'x') == '{0}'", true],
  ["format('{0}-{{1}}', 'a')", 'a-{1}'],
  ["null == ''", true],
  ["'abc' == 'ABC'", true],
  ["'a' == 0", false],
  ["true == 'true'", false],
  ["fromJSON('[1]') == 1", false],
  ["!(fromJSON('[1]') == 1)", true],
];
function runExpressionCases() {
  const failures = [];
  for (const [text, expected] of EXPRESSION_CASES) {
    try {
      const value = evaluate(text, {});
      if (value !== expected) failures.push(`${text} is ${JSON.stringify(value)}, GitHub gives ${JSON.stringify(expected)}`);
    } catch (error) {
      failures.push(`${text}: ${error.message}`);
    }
  }
  for (const [condition, allowed] of STEP_CONDITION_CASES) {
    if (stepConditionAllowed(condition) !== allowed) failures.push(`a later step with if: ${condition} is ${allowed ? 'refused' : 'allowed'}, expected ${allowed ? 'allowed' : 'refused'}`);
  }
  return failures;
}

// A later step of a light job never runs after a failed step. The rule is
// structural and independent of any event: a condition without a status
// function is allowed (GitHub reads it as success() && (...)); one with a
// status function (any case, ${{ }} unwrapped) is allowed only as exactly
// success() or a top-level conjunction whose first
// operand is exactly success() (the whole may be in parentheses). Everything
// else, and anything that does not tokenize, is refused.
const STATUS_FUNCTION = /\b(success|failure|always|cancelled)\s*\(/i;
function stepConditionAllowed(condition) {
  if (condition === undefined || typeof condition === 'boolean' || typeof condition === 'number') return true;
  // No trim: GitHub keeps text outside a template. A value with ${{ is read as
  // an expression only when it is exactly ${{ ... }} with nothing before or
  // after (not even a space or the newline of a block scalar); otherwise the
  // template reader makes it format(...), which drops the implicit
  // success() && and runs the step: refused.
  const raw = String(condition);
  let text = raw;
  if (raw.includes('${{')) {
    const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(raw);
    if (!whole) return false;
    text = whole[1];
  }
  // Any ${{ or }} left after that one outer template (also inside a string)
  // makes the template reader split the value the same way: refused.
  if (/\$\{\{|\}\}/.test(text)) return false;
  let tokens;
  try {
    tokens = tokenize(text);
  } catch {
    return false;
  }
  // Unbalanced parentheses are refused.
  let balance = 0;
  for (const t of tokens) {
    if (t.type === 'op' && t.value === '(') balance += 1;
    if (t.type === 'op' && t.value === ')') balance -= 1;
    if (balance < 0) return false;
  }
  if (balance !== 0) return false;
  if (!STATUS_FUNCTION.test(text)) return true;
  const isCall = (ts, name) => ts.length === 3 && ts[0].type === 'word' && ts[0].value.toLowerCase() === name && ts[1].value === '(' && ts[2].value === ')';
  // strip parentheses that enclose the whole expression
  const enclosed = (ts) => {
    if (ts.length < 2 || ts[0].value !== '(' || ts[ts.length - 1].value !== ')') return false;
    let depth = 0;
    for (let i = 0; i < ts.length; i += 1) {
      if (ts[i].type === 'op' && ts[i].value === '(') depth += 1;
      if (ts[i].type === 'op' && ts[i].value === ')') depth -= 1;
      if (depth === 0 && i < ts.length - 1) return false;
    }
    return true;
  };
  while (enclosed(tokens)) tokens = tokens.slice(1, -1);
  // cancelled() is no allowed form: it runs after a failed first step when
  // the run is then cancelled (only an exactly listed cleanup step may)
  if (isCall(tokens, 'success')) return true;
  // split at the top level: no || there, the first && operand exactly success()
  const operands = [[]];
  let depth = 0;
  for (const t of tokens) {
    if (t.type === 'op' && t.value === '(') depth += 1;
    if (t.type === 'op' && t.value === ')') depth -= 1;
    if (depth === 0 && t.type === 'op' && t.value === '||') return false;
    if (depth === 0 && t.type === 'op' && t.value === '&&') operands.push([]);
    else operands[operands.length - 1].push(t);
  }
  return operands.length >= 2 && isCall(operands[0], 'success') && operands.slice(1).every((o) => o.length > 0);
}
// [condition, allowed]
const STEP_CONDITION_CASES = [
  ['success()', true],
  ['Success()', true],
  ['${{ success() }}', true],
  ['cancelled()', false],
  ['Cancelled()', false],
  ["success() && github.event_name == 'push'", true],
  ["success() && (github.ref == 'refs/heads/main' || always())", true],
  ["(success() && github.actor == 'x')", true],
  ["github.event_name == 'push'", true],
  ['always()', false],
  ['Always()', false],
  ['FAILURE()', false],
  ['!cancelled()', false],
  ['!success()', false],
  ['success() || true', false],
  ['always() == 1', false],
  ["failure() == '1'", false],
  ['success() == 0', false],
  ["always() && github.ref == 'refs/heads/main'", false],
  ["failure() && github.actor == 'x'", false],
  ["success() && x || always()", false],
  ['(success()) || true', false],
  ['success() &&', false],
  ["always() && 1 == '1'", false],
  ["always() && format('{{0}}', 'x') == '{0}'", false],
  ['success() < 1', false],
  // a template inside the condition (GitHub's template reader drops success() &&)
  ["success() && '${{ always() }}'", false],
  ["success() && '${{ success() }}'", false],
  ["success() && github.ref != '${{ always() }}'", false],
  ["success() && 'x${{ failure() }}y'", false],
  ["'${{ github.ref }}' == 'refs/heads/main'", false],
  ["${{ success() && '${{ always() }}' }}", false],
  ["github.ref == 'a}}b'", false],
  ['${{ success() }} && ${{ always() }}', false],
  ["${{ success() && github.ref == 'refs/heads/main' }}", true],
  // text outside the one template (GitHub keeps it: format(...), no success() &&)
  ['${{ success() }} ', false],
  [' ${{ success() }}', false],
  ['${{ success() }}\n', false],
  ['\n${{ success() }}', false],
  ["x${{ success() }}", false],
  // unbalanced parentheses
  ["success() && (github.ref == 'x'", false],
  ["success() && github.ref == 'x')", false],
  ['((success())', false],
  ["github.ref == 'x')", false],
  // whitespace around a plain expression is no template text
  ['success()\n', true],
  [' success() ', true],
];
// Cleanup steps of a light job that may run after a failure, exactly
// ({ name, if }); the light job test has none.
const LIGHT_CLEANUP_STEPS = { 'test.yml:test': [] };
// The exact actions (name@ref) a light job may use. A remote action can run a
// pre: hook (JS runs.pre, container pre-entrypoint) before the fail-closed
// first step and write BASH_ENV or PATH through $GITHUB_ENV / $GITHUB_PATH,
// or start a container; every other uses:, local and docker:// ones included,
// and a job-level reusable workflow are refused.
const LIGHT_ACTIONS = {
  'test.yml:test': [
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
  ],
};
// The exact workflow- and job-level env of each light job (none today).
const LIGHT_ENV = { 'test.yml:test': { workflow: {}, job: {} } };
const LIGHT_HEAD_CHECK = 'if [ "$EVENT_NAME" = "workflow_dispatch" ] && [ "$INPUT_HEAD" != "$EVENT_SHA" ]; then';
// The whole run text of the first step, exactly (whitespace normalised): no
// early exit 0, no guard around the exit 1, nothing else. On a pull_request
// event it repeats the release check of the job condition in bash, which
// compares case-sensitively (GitHub's expression == ignores case).
const LIGHT_HEAD_RUN = [
  LIGHT_HEAD_CHECK,
  `echo "::error::The branch moved after the gate's check (dispatched for '\${INPUT_HEAD}', branch head \${EVENT_SHA}); post Review 1 for the new head."`,
  'exit 1',
  'fi',
  'if [ "$EVENT_NAME" = "pull_request" ]; then',
  'case "${BASE_REF}:${HEAD_REF}" in',
  'staging:develop | main:staging) ;;',
  '*)',
  `echo "::error::Only the release pull requests develop -> staging and staging -> main run test on pull_request (got '\${HEAD_REF}' -> '\${BASE_REF}'; branch names are case-sensitive)."`,
  'exit 1',
  ';;',
  'esac',
  'if [ "$HEAD_REPO" != "$THIS_REPO" ]; then',
  `echo "::error::A release pull request comes from \${THIS_REPO} itself (got '\${HEAD_REPO}'; names are case-sensitive)."`,
  'exit 1',
  'fi',
  'fi',
].join('\n');
// The first step of the event signal a38 pr event, exactly: GitHub's
// expression == ignores case, so the job condition lets `Develop` -> staging
// pass; this bash check fails such a run, and a failed signal starts no guard
// run (the guard's workflow_run needs success).
const EVENT_KEY = 'a38-pr-event.yml:event';
const EVENT_STEP = 'Require a release pull request, case-sensitively';
const EVENT_STEP_ENV = {
  BASE_REF: '${{ github.event.pull_request.base.ref }}',
  HEAD_REF: '${{ github.event.pull_request.head.ref }}',
  HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
  THIS_REPO: '${{ github.repository }}',
};
const EVENT_STEP_RUN = [
  'case "${BASE_REF}:${HEAD_REF}" in',
  'staging:develop | main:staging) ;;',
  '*)',
  `echo "::error::Only the release pull requests develop -> staging and staging -> main signal the A38 guard (got '\${HEAD_REF}' -> '\${BASE_REF}'; branch names are case-sensitive)."`,
  'exit 1',
  ';;',
  'esac',
  'if [ "$HEAD_REPO" != "$THIS_REPO" ]; then',
  `echo "::error::A release pull request comes from \${THIS_REPO} itself (got '\${HEAD_REPO}'; names are case-sensitive)."`,
  'exit 1',
  'fi',
].join('\n');
// The runner of each light job, exactly.
const LIGHT_RUNS_ON = { 'test.yml:test': 'ubuntu-latest' };
// The event signal of the guard: release pull requests only.
const RELEASE_ONLY_IF = {
  'a38-pr-event.yml:event': `github.event_name == 'pull_request' && ${RELEASE_PR}`,
};
// Release source branch runs on every pull request into staging or main: it is
// the required check that rejects a non-release pull request there; skipped, it
// would count as passed.
const RELEASE_FAIL_CLOSED = new Set(['release-source-branch.yml:release-source']);
// A private organization member shows as CONTRIBUTOR; the gate checks the
// poster's permission inside its job.
const TRUSTED_AUTHOR = `((github.event.comment.user.type != 'Bot' && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR","CONTRIBUTOR"]'), github.event.comment.author_association)) || (github.event.comment.user.type == 'Bot' && contains(fromJSON('["dfx-agent[bot]"]'), github.event.comment.user.login)))`;
const GATE_IF = `github.event_name == 'workflow_dispatch' || (github.event_name == 'issue_comment' && github.event.issue.pull_request && contains(github.event.comment.body, '<!-- A38-REVIEW:v1 -->') && (contains(github.event.comment.body, 'First review with ') || contains(github.event.comment.body, 'Erster Review mit ')) && contains(github.event.comment.body, '"defects":0') && ${TRUSTED_AUTHOR})`;
const GUARD = 'a38-guard.yml:guard';
const GUARD_IF = `github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || (github.event_name == 'issue_comment' && github.event.issue.pull_request && (contains(github.event.comment.body, '<!-- A38-REVIEW:v1 -->') || contains(github.event.comment.body, '<!-- DFX-LOCAL-CI:v1 -->')) && ${TRUSTED_AUTHOR}) || (github.event_name == 'workflow_run' && github.event.workflow_run.name == 'a38 pr event' && github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_repository.full_name == github.repository && (github.event.workflow_run.head_branch == 'develop' || github.event.workflow_run.head_branch == 'staging'))`;
const GUARD_WORKFLOW_RUN = ['a38 pr event'];
// The release gate of main (CONTRIBUTING.md, Test and review protocol): the
// workflow "release gate" writes one check run per item ("release gate /
// Full-stack E2E", "release gate / release review", "release gate /
// Cloudflare security review") and the overall check run "release gate", the
// required check of main, on the head of the release pull request into main
// through the checks API. Its gate job runs on a release record comment of a
// human GitHub user (type User; unlike the gate and the guard, no bot or App,
// also not dfx-agent[bot]), by hand only from the default branch (a dispatch
// from another branch runs that branch's copy of the file), and every 15
// minutes as a sweep: the job release-prs lists the open release pull
// requests into main and the gate job judges each in a matrix entry. Its
// verdict job runs only on the release pull request's own pull_request
// events; only it may write Actions (to cancel its own run while the gate is
// pending). Every trigger judges one pull request in the group of its number.
// No job carries a check name of the gate (a skipped job of that name would
// count as passed), no other job may write check runs (rule j), and no
// workflow name, job name or check name carries "A38" (rule f).
const RELEASE_GATE_FILE = 'release-gate-main.yml';
const RELEASE_GATE = `${RELEASE_GATE_FILE}:release-gate`;
const RELEASE_VERDICT = `${RELEASE_GATE_FILE}:release-verdict`;
const RELEASE_PRS = `${RELEASE_GATE_FILE}:release-prs`;
const RELEASE_GATE_JOBS = new Set([RELEASE_GATE, RELEASE_VERDICT]);
const RELEASE_GATE_WORKFLOW_NAME = 'release gate';
const RELEASE_GATE_CHECK = 'release gate';
const RELEASE_GATE_CHECKS = [RELEASE_GATE_CHECK, 'release gate / Full-stack E2E', 'release gate / release review', 'release gate / Cloudflare security review'];
const RELEASE_GATE_CRON = '4,19,34,49 * * * *';
// The one data line of the gate script that names the manual start of the
// heavy suite: printed as a pending text, never run.
const RELEASE_GATE_START_HINT = 'e2e_start_hint="not started - start by hand: gh workflow run ${E2E_WORKFLOW} --repo ${E2E_REPO} --ref staging -f branch=staging"';
function withoutStartHint(run) {
  const lines = String(run).split('\n');
  const index = lines.findIndex((line) => line.trim() === RELEASE_GATE_START_HINT);
  if (index >= 0) lines.splice(index, 1);
  return lines.join('\n');
}
// The marker name alone: a comment that names it in any form (also a broken
// record, which the gate treats as malformed) starts the gate.
const RELEASE_RECORD_MARKER = 'A38-RELEASE-RECORD:v1';
const RELEASE_PRS_IF = "github.event_name == 'schedule'";
const RELEASE_GATE_IF = [
  "!cancelled() && (needs.release-prs.result == 'success' || needs.release-prs.result == 'skipped') && (",
  "(github.event_name == 'schedule' && needs.release-prs.outputs.prs != '[]')",
  "|| (github.event_name == 'workflow_dispatch' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch))",
  `|| (github.event_name == 'issue_comment' && github.event.issue.pull_request && (contains(github.event.comment.body, '${RELEASE_RECORD_MARKER}') || contains(github.event.changes.body.from, '${RELEASE_RECORD_MARKER}')) && github.event.comment.user.type == 'User' && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR","CONTRIBUTOR"]'), github.event.comment.author_association)))`,
].join(' ');
const RELEASE_VERDICT_IF = "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.ref == 'staging'";
// One pull request per matrix entry, for every trigger; job level, one queue
// per pull request number, never cancelling a run in progress. The verdict
// job joins the same queue.
const RELEASE_GATE_MATRIX = `\${{ fromJSON(github.event_name == 'schedule' && needs.release-prs.outputs.prs || format('["{0}"]', github.event.issue.number || inputs.pr)) }}`;
const RELEASE_GATE_GROUP = 'release-gate-main-pr-${{ matrix.pr }}';
const RELEASE_VERDICT_GROUP = 'release-gate-main-pr-${{ github.event.pull_request.number }}';
const RELEASE_GATE_PERMISSIONS = { checks: 'write', contents: 'read', issues: 'read', 'pull-requests': 'read' };
// actions: write only to cancel its own run while the gate is pending
const RELEASE_VERDICT_PERMISSIONS = { actions: 'write', checks: 'write', contents: 'read', issues: 'read', 'pull-requests': 'read' };
const RELEASE_PRS_PERMISSIONS = { 'pull-requests': 'read' };
const RELEASE_GATE_STEP_ENV = {
  GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
  REPO: '${{ github.repository }}',
  PR: '${{ matrix.pr }}',
  EVENT_NAME: '${{ github.event_name }}',
  // a pull_request run judges exactly the head of its event
  PR_HEAD: '${{ github.event.pull_request.head.sha }}',
  RUN_ID: '${{ github.run_id }}',
  RUN_URL: '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}',
  // the recorders: only the admin-only Actions repository variable, no file
  RECORDERS: '${{ vars.A38_RELEASE_RECORDERS }}',
  E2E_REPO: 'DFXswiss/app',
  E2E_WORKFLOW: 'full-stack-e2e.yml',
};
const RELEASE_VERDICT_STEP_ENV = { ...RELEASE_GATE_STEP_ENV, PR: '${{ github.event.pull_request.number }}' };
const RELEASE_PRS_STEP_ENV = { GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}', REPO: '${{ github.repository }}' };
// The gate step, pinned completely: its keys, its env and its whole run text
// (equal after whitespace is normalised). A partial check could be bypassed
// (+= on the list, gh api ... -f, gh api -XPOST, gh workflow "run", a line
// that overrides a checked variable); the behaviour scenarios below run this
// script against a fake gh.
const GATE_RUN = [
  "set -euo pipefail",
  "case \"$PR\" in",
  "  '' | *[!0-9]*)",
  "    echo \"::error::'${PR}' is not a pull request number\"",
  "    exit 1",
  "    ;;",
  "esac",
  "workdir=$(mktemp -d)",
  "gh api \"repos/${REPO}/pulls/${PR}\" >\"$workdir/pr.json\"",
  "state=$(jq -r '.state' \"$workdir/pr.json\")",
  "draft=$(jq -r '.draft' \"$workdir/pr.json\")",
  "head_sha=$(jq -r '.head.sha' \"$workdir/pr.json\")",
  "head_ref=$(jq -r '.head.ref' \"$workdir/pr.json\")",
  "head_repo=$(jq -r '.head.repo.full_name // \"\"' \"$workdir/pr.json\")",
  "base_ref=$(jq -r '.base.ref' \"$workdir/pr.json\")",
  "has_ci=$(jq -r 'any(.labels[]; .name | ascii_downcase == \"ci\")' \"$workdir/pr.json\")",
  "if [ \"$state\" != \"open\" ]; then",
  "  echo \"::notice::Pull request #${PR} is ${state}; nothing dispatched.\"",
  "  exit 0",
  "fi",
  "if [ \"$head_repo\" != \"$REPO\" ]; then",
  "  echo \"::notice::Pull request #${PR} comes from ${head_repo:-a deleted repository}; a fork gets no dispatch; a person takes the change over by a reviewed new commit (CONTRIBUTING.md, CI start rule).\"",
  "  exit 0",
  "fi",
  "# Only pull requests into develop: the light group of a dispatch is",
  "# the head branch, and only for base develop does the close of the",
  "# pull request use that group and cancel the run.",
  "if [ \"$base_ref\" != \"develop\" ]; then",
  "  echo \"::notice::Pull request #${PR} targets ${base_ref}, not develop; the gate dispatches light checks only for pull requests into develop (CONTRIBUTING.md, CI start rule).\"",
  "  exit 0",
  "fi",
  "# No back-merge: a head develop, staging or main (in any case, as",
  "# GitHub compares group names without case) would run in the push",
  "# group of that branch, which the close of the pull request",
  "# (branch-pr:<n>) does not cancel.",
  "case \"${head_ref,,}\" in",
  "  develop | staging | main)",
  "    echo \"::notice::Pull request #${PR} has the head ${head_ref}; the gate dispatches no light checks for a head develop, staging or main (CONTRIBUTING.md, CI start rule).\"",
  "    exit 0",
  "    ;;",
  "esac",
  "if [ -n \"${COMMENT_ID}\" ]; then",
  "  gh api \"repos/${REPO}/issues/comments/${COMMENT_ID}\" | jq '[.]' >\"$workdir/comments.json\"",
  "else",
  "  gh api --paginate \"repos/${REPO}/issues/${PR}/comments\" | jq -s 'add // []' >\"$workdir/comments.json\"",
  "fi",
  "found=\"\"",
  "while IFS= read -r comment_json; do",
  "  body=$(jq -r '.body' <<<\"$comment_json\")",
  "  login=$(jq -r '.login' <<<\"$comment_json\")",
  "  user_type=$(jq -r '.type' <<<\"$comment_json\")",
  "  heads=$(grep -oE '\"head\"[[:space:]]*:[[:space:]]*\"[0-9a-f]{40}\"' <<<\"$body\" | grep -oE '[0-9a-f]{40}' | sort -u || true)",
  "  defects=$(grep -oE '\"defects\"[[:space:]]*:[[:space:]]*[0-9]+' <<<\"$body\" | grep -oE '[0-9]+$' | sort -u || true)",
  "  # A second run (lanes conformity-b/logic-b, blocks_merge) is no Review 1.",
  "  second_run=$(grep -cE '\"id\"[[:space:]]*:[[:space:]]*\"(conformity|logic)-b\"|\"blocks_merge\"[[:space:]]*:' <<<\"$body\" || true)",
  "  if [ \"$heads\" = \"$head_sha\" ] && [ \"$defects\" = \"0\" ] && [ \"$second_run\" = \"0\" ]; then",
  "    # A platform App of the allowlist (selected below by login and",
  "    # type Bot) is no collaborator: it counts without a permission read.",
  "    if [ \"$user_type\" = \"Bot\" ]; then",
  "      found=yes",
  "      break",
  "    fi",
  "    # The author association does not show a private organization",
  "    # membership (CONTRIBUTOR): the poster's permission decides.",
  "    permission=$(gh api \"repos/${REPO}/collaborators/${login}/permission\" --jq '[.permission] | map(select(. == \"admin\" or . == \"maintain\" or . == \"write\")) | length')",
  "    if [ \"$permission\" -gt 0 ]; then",
  "      found=yes",
  "      break",
  "    fi",
  "    echo \"::notice::The Review 1 comment of ${login} names ${head_sha}, but ${login} has no write, maintain or admin permission; it does not count.\"",
  "  fi",
  "done < <(jq -c '.[] | select(((.user.type != \"Bot\" and (.author_association == \"OWNER\" or .author_association == \"MEMBER\" or .author_association == \"COLLABORATOR\" or .author_association == \"CONTRIBUTOR\")) or (.user.type == \"Bot\" and .user.login == \"dfx-agent[bot]\")) and (.body | contains(\"<!-- A38-REVIEW:v1 -->\")) and ((.body | contains(\"First review with \")) or (.body | contains(\"Erster Review mit \")))) | {login: .user.login, type: .user.type, body: .body}' \"$workdir/comments.json\")",
  "if [ -z \"$found\" ]; then",
  "  echo \"::notice::No Review 1 comment of a poster with write permission names the current head ${head_sha} of #${PR} with 0 defects; nothing dispatched.\"",
  "  exit 0",
  "fi",
  "if [ \"$draft\" = \"true\" ] && [ \"$has_ci\" != \"true\" ]; then",
  "  echo \"::notice::Pull request #${PR} is a draft without the label ci; nothing dispatched. Set ci, then run this workflow by hand for #${PR}.\"",
  "  exit 0",
  "fi",
  "# True when the workflow_dispatch block of a workflow file declares",
  "# both inputs pr and head (comments ignored). The awk program is",
  "# single-quoted on purpose.",
  "# shellcheck disable=SC2016",
  "inputs_awk='/^[[:space:]]*#/ { next } { match($0, /^[[:space:]]*/); ind = RLENGTH } NF && in_wd && ind <= wd_ind { in_wd = 0 } in_wd && $1 == \"pr:\" { pr = 1 } in_wd && $1 == \"head:\" { head = 1 } /^[[:space:]]*workflow_dispatch:/ { in_wd = 1; wd_ind = ind } END { exit !(pr && head) }'",
  "for wf in $LIGHT_WORKFLOWS; do",
  "  # Read the light workflow as the head has it. Only a file whose",
  "  # workflow_dispatch declares the inputs pr and head is dispatched",
  "  # (it carries the head check and the light group); any other file",
  "  # (an older one without these inputs, one without",
  "  # workflow_dispatch, or none) is skipped with the remedy.",
  "  remedy=\"take develop into the branch once, then post Review 1 for the new head (CONTRIBUTING.md, CI start rule)\"",
  "  if ! gh api \"repos/${REPO}/contents/.github/workflows/${wf}?ref=${head_sha}\" >\"$workdir/wf.json\" 2>\"$workdir/wf.err\"; then",
  "    if grep -q 'HTTP 404' \"$workdir/wf.err\"; then",
  "      echo \"::notice::${head_ref} has no .github/workflows/${wf} at ${head_sha}; ${wf} not dispatched: ${remedy}.\"",
  "      continue",
  "    fi",
  "    cat \"$workdir/wf.err\" >&2",
  "    exit 1",
  "  fi",
  "  jq -r '.content' \"$workdir/wf.json\" | base64 -d >\"$workdir/wf.yml\"",
  "  if ! awk \"$inputs_awk\" \"$workdir/wf.yml\"; then",
  "    echo \"::notice::${wf} on ${head_ref} at ${head_sha} declares no workflow_dispatch inputs pr and head (the branch predates the gate); not dispatched: ${remedy}.\"",
  "    continue",
  "  fi",
  "  gh workflow run \"$wf\" --repo \"$REPO\" --ref \"$head_ref\" -f pr=\"$PR\" -f head=\"$head_sha\"",
  "  echo \"Dispatched ${wf} on ${head_ref} for ${head_sha} (#${PR}).\"",
  "done",
].join("\n");
const GATE_STEP_ENV = {"GH_TOKEN":"${{ secrets.GITHUB_TOKEN }}","REPO":"${{ github.repository }}","PR":"${{ github.event.issue.number || inputs.pr }}","COMMENT_ID":"${{ github.event.comment.id }}","LIGHT_WORKFLOWS":"test.yml"};
// The light workflow of develop before the gate (test/fixtures): its job runs
// on a dispatch without inputs.
const BEFORE_GATE_FIXTURE = path.join(__dirname, 'fixtures', 'test-yml-before-gate.yml');
const BEFORE_GATE_IF =
  "github.event_name != 'pull_request' || !github.event.pull_request.draft || contains(github.event.pull_request.labels.*.name, 'ci')";
const GATE_PERMISSIONS = { actions: 'write', contents: 'read', issues: 'read', 'pull-requests': 'read' };
// The guard queues at job level (a skipped comment run never enters the
// queue), one group per key and one for the sweep; a run in progress is never
// cancelled, a newer run replaces a waiting one of the same key. The key
// is the head SHA of the a38 pr event run, else the pull request number of
// the comment or of the dispatch input pr, else the run ID; the guard does not
// read workflow_run.pull_requests (GitHub fills it with the open pull requests
// whose head branch matches, also for a dispatched run).
const GUARD_GROUP =
  "${{ (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && inputs.all_open)) && format('a38-pr-guard-sweep-{0}', github.repository) || format('a38-pr-guard-event-{0}-{1}', github.repository, github.event.workflow_run.head_sha || github.event.issue.number || github.event.inputs.pr || github.run_id) }}";
// Exact workflow permissions: the light job reads only, the canceller has none.
const EXACT_PERMISSIONS = { 'test.yml': { contents: 'read' }, 'cancel-light-test.yml': {} };

// h) The complete trigger set of every workflow, with its filters (push
//    branches, pull request bases and types, crons, workflow_run sources) and
//    the input names of a manual trigger. A workflow not listed here may only
//    start by hand (workflow_dispatch, workflow_call: a heavy suite).
const TRIGGER_ALLOWLIST = {
  'test.yml': {
    push: { branches: ['develop', 'staging', 'main'] },
    pull_request: { branches: ['staging', 'main'], types: ['opened', 'synchronize', 'reopened'] },
    workflow_dispatch: { inputs: ['pr', 'head'] },
  },
  'cancel-light-test.yml': { push: { 'branches-ignore': ['develop', 'staging', 'main'] }, pull_request: { types: ['closed'] } },
  'ci-after-review-1.yml': { issue_comment: { types: ['created'] }, workflow_dispatch: { inputs: ['pr'] } },
  'a38-pr-event.yml': {
    pull_request: { branches: ['staging', 'main'], types: ['opened', 'reopened', 'synchronize', 'edited', 'ready_for_review'] },
  },
  'a38-guard.yml': {
    issue_comment: { types: ['created', 'edited', 'deleted'] },
    schedule: [{ cron: '17,47 * * * *' }],
    workflow_dispatch: { inputs: ['pr', 'all_open'] },
    workflow_run: { workflows: ['a38 pr event'], types: ['completed'] },
  },
  'release-source-branch.yml': {
    pull_request: {
      branches: ['staging', 'main'],
      types: ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited', 'labeled', 'unlabeled'],
    },
  },
  'auto-release-pr.yaml': { push: { branches: ['develop', 'staging'] }, workflow_dispatch: { inputs: [] } },
  'front-api-dev.yaml': { push: { branches: ['develop'] }, workflow_dispatch: { inputs: [] } },
  'front-api-stg.yaml': { push: { branches: ['staging'] }, workflow_dispatch: { inputs: [] } },
  'front-api-prd.yaml': { push: { branches: ['main'] }, workflow_dispatch: { inputs: [] } },
  'release-gate-main.yml': {
    pull_request: { branches: ['main'], types: ['opened', 'synchronize', 'reopened'] },
    issue_comment: { types: ['created', 'edited', 'deleted'] },
    schedule: [{ cron: '4,19,34,49 * * * *' }],
    workflow_dispatch: { inputs: ['pr'] },
  },
};
// Never a trigger of this repository: they start runs on events of other
// workflows or checks of a pull request.
const REFUSED_TRIGGERS = ['status', 'check_suite', 'check_run', 'merge_group', 'pull_request_target', 'pull_request_review', 'pull_request_review_comment'];

function canonicalTriggers(triggers) {
  const sortDeep = (value) => {
    if (Array.isArray(value)) {
      const items = value.map(sortDeep);
      return items.every((x) => typeof x === 'string') ? [...items].sort() : items;
    }
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, sortDeep(value[k])]));
    return value;
  };
  const shaped = {};
  for (const [name, body] of Object.entries(triggers)) {
    const inputs = Array.isArray(body?.inputs) ? body.inputs : Object.keys(body?.inputs ?? {});
    shaped[name] = MANUAL_TRIGGERS_FOR_SHAPE.has(name) ? { inputs } : body ?? null;
  }
  return JSON.stringify(sortDeep(shaped));
}
const MANUAL_TRIGGERS_FOR_SHAPE = new Set(['workflow_dispatch', 'workflow_call']);

const normalise = (text) => String(text).replace(/\s+/g, ' ').trim();
// i) The stable control workflow files, pinned as whole files: the SHA-256 of
//    their content with whitespace normalised. Any change, also of a comment,
//    needs a visible update of this table in the same pull request. test.yml
//    keeps its structural checks instead.
const FILE_PINS = {
  'release-gate-main.yml': '777ee182bc9f8d017a39a99069f77cd3ed91a3eb9fa78943740bfa38a638daae',
  'ci-after-review-1.yml': '44836f6f0d2754ac5b9376d098a9640046e0de4483fd6191d396f10bb4727728',
  'cancel-light-test.yml': '1c942f3c0fee849f41a14bedf4d79e0a1efc017e2936611e7950f91e12917e94',
  'a38-guard.yml': 'f62d6d658d95c4ac936bfbc7ff839feacf16f81682bd26ed27ea4d3dd018cda3',
  'a38-pr-event.yml': 'f76289892d8d1dbb301ae582ae09213a7b85dcb87c7db778204b850b164afdbb',
  'release-source-branch.yml': '44e2391aa67fca539fb7d0f5e771a65273f118b9b50fb9b95b2128fd2d9ec068',
};
const contentHash = (text) => require('crypto').createHash('sha256').update(normalise(text)).digest('hex');
// A condition value as written: without ${{ it is an expression; with ${{ it
// must be exactly ${{ ... }}, nothing before or after (not even a space or the
// newline of a block scalar) and no further ${{ or }} inside.
function rawConditionOk(condition) {
  if (typeof condition !== 'string' || !condition.includes('${{')) return true;
  const whole = /^\$\{\{([\s\S]*)\}\}$/.exec(condition);
  return Boolean(whole) && !/\$\{\{|\}\}/.test(whole[1]);
}
const fileOf = (key) => key.split(':')[0];
const lightGroup = (file) =>
  `light-${file.replace(/\.ya?ml$/, '')}-\${{ github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository && format('fork-pr:{0}', github.event.pull_request.number) || github.base_ref != 'develop' && format('release-pr:{0}', github.event.pull_request.number) || contains(fromJSON('["develop","staging","main"]'), github.head_ref) && format('branch-pr:{0}', github.event.pull_request.number)) || github.head_ref || github.ref_name }}`;
const sameList = (a, b) => JSON.stringify([...(a ?? [])].map(String).sort()) === JSON.stringify([...b].sort());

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
  if (key === GATE) return 'gate';
  if (CANCELLER_KEYS.has(key)) return 'canceller';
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

function groupOf(concurrency) {
  return typeof concurrency === 'string' ? concurrency : concurrency?.group;
}

function check(dir) {
  const problems = [];
  const fail = (rule, message) => problems.push(`${rule}) ${message}`);
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort();
  if (files.length === 0) fail('a', 'no workflow found');
  const parsed = {};
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    parsed[file] = { text, workflow: YAML.parse(text) ?? {} };
  }

  for (const file of files) {
    const { text, workflow } = parsed[file];
    const triggers = triggersOf(workflow);
    const triggerNames = Object.keys(triggers);
    const automatic = triggerNames.filter((t) => !MANUAL_TRIGGERS.has(t));
    const prRelated = triggerNames.filter((t) => PR_RELATED.test(t));
    const jobs = workflow.jobs ?? {};
    const jobKeys = Object.keys(jobs).map((job) => `${file}:${job}`);
    const isControl = jobKeys.length > 0 && jobKeys.every((k) => CONTROL.has(k));
    const isDeploy = jobKeys.length > 0 && jobKeys.every((k) => DEPLOY.has(k));
    const isLight = jobKeys.some((k) => LIGHT.has(k));
    const isCanceller = file in CANCELLERS;

    // c) every job and step condition, as written (before any normalising): a
    //    value with ${{ counts only when it is exactly ${{ ... }} with nothing
    //    around it and no further template inside; otherwise GitHub makes it
    //    format(...), a non-empty string that is always true.
    for (const [job, body] of Object.entries(jobs)) {
      const conditions = [[`${file}:${job}`, body.if], ...(body.steps ?? []).map((s, i) => [`${file}:${job} step ${i + 1}`, s.if])];
      for (const [where, condition] of conditions) {
        if (!rawConditionOk(condition)) fail('c', `${where}: the condition ${JSON.stringify(condition)} has text around or inside its template; GitHub reads it as always true`);
      }
    }

    // h) the complete trigger set of every workflow
    for (const refused of REFUSED_TRIGGERS) {
      if (refused in triggers) fail('h', `${file} starts on ${refused}, which no workflow of this repository may use`);
    }
    // No path filter on any trigger: a newer commit of a (release) pull request
    // or branch that drops every matching change would start no newer run, and
    // the older run would not be cancelled ("a newer commit cancels everything
    // of the older one at once").
    for (const [name, body] of Object.entries(triggers)) {
      for (const filter of ['paths', 'paths-ignore']) {
        if (body && typeof body === 'object' && filter in body) {
          fail('h', `${file}: ${name} has a ${filter} filter; a newer commit without a matching change would start no run and leave the older run uncancelled`);
        }
      }
    }
    if (file in TRIGGER_ALLOWLIST) {
      const actual = canonicalTriggers(triggers);
      const expected = canonicalTriggers(TRIGGER_ALLOWLIST[file]);
      if (actual !== expected) fail('h', `${file} triggers ${actual} differ from the allowlist ${expected}`);
    } else if (automatic.length > 0) {
      fail('h', `${file} is not in the trigger allowlist but starts on ${automatic.join(', ')}; an unlisted workflow starts only by hand`);
    }

    // a) only listed jobs may start by themselves
    if (automatic.length > 0) {
      for (const key of jobKeys) {
        if (kindOf(key) === null) {
          fail('a', `${key} is not light, gate, canceller, control or deploy but starts on ${automatic.join(', ')}; a heavy suite is workflow_dispatch/workflow_call only`);
        }
      }
    }

    // b) services, containers, Docker, browsers, workflow starts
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
        // the dispatched-head check is the first step, before any checkout
        const first = (body.steps ?? [])[0] ?? {};
        const lines = String(first.run ?? '').split('\n').map((l) => l.trim());
        if (
          first.name !== LIGHT_HEAD_STEP ||
          first.uses !== undefined ||
          first.if !== undefined ||
          JSON.stringify(first.env ?? {}) !== JSON.stringify(LIGHT_HEAD_STEP_ENV) ||
          !lines.includes(LIGHT_HEAD_CHECK) ||
          !lines.includes('exit 1')
        ) {
          fail('b', `${key}: the first step must be '${LIGHT_HEAD_STEP}' with ${LIGHT_HEAD_CHECK} and exit 1, before any checkout`);
        }
        if (normalise(first.run ?? '') !== normalise(LIGHT_HEAD_RUN)) {
          fail('b', `${key}: the run text of the first step must be exactly the pinned head check (no other line)`);
        }
        if (JSON.stringify(body['runs-on']) !== JSON.stringify(LIGHT_RUNS_ON[key])) {
          fail('b', `${key}: runs-on must be exactly ${JSON.stringify(LIGHT_RUNS_ON[key])}`);
        }
        // Exactly name, env and run: continue-on-error (also as an
        // expression), shell, timeout-minutes or working-directory could turn
        // its failure into a pass or keep it from running as written.
        const keys = Object.keys(first).sort();
        if (JSON.stringify(keys) !== JSON.stringify(['env', 'name', 'run'])) {
          fail('b', `${key}: the first step must have exactly the keys env, name and run (found ${keys.join(', ')})`);
        }
        for (const refused of ['continue-on-error', 'shell', 'timeout-minutes', 'working-directory']) {
          if (refused in first) fail('b', `${key}: the first step must not set ${refused}`);
        }
        // A job that continues on error would turn the failed first step into a pass.
        if ('continue-on-error' in body) fail('b', `${key} must not set continue-on-error`);
        // defaults.run.shell (job or workflow) would replace the shell of the first step.
        if ('defaults' in body) fail('b', `${key} must not set defaults`);
        if ('defaults' in workflow) fail('b', `${file} must not set defaults (they reach the first step of ${key})`);
        // Only the pinned actions; no reusable workflow at job level.
        if (body.uses !== undefined) fail('b', `${key} must not call a reusable workflow (${body.uses})`);
        // A dependency that fails or is skipped would turn this job skipped,
        // which a required check counts as passed.
        if (body.needs !== undefined) fail('b', `${key} must not set needs (a failed dependency skips it, and a skipped required check passes)`);
        const allowedActions = LIGHT_ACTIONS[key] ?? [];
        for (const step of body.steps ?? []) {
          if (step.uses !== undefined && !allowedActions.includes(String(step.uses))) {
            fail('b', `${key} uses ${step.uses}, which is not a pinned light action (${allowedActions.join(', ')})`);
          }
        }
        // Inherited env reaches the first step too (BASH_ENV, ENV, SHELLOPTS,
        // BASHOPTS, BASH_FUNC_*, PATH, ...): workflow and job env must be
        // exactly the pinned maps (names and values).
        const pinnedEnv = LIGHT_ENV[key] ?? { workflow: {}, job: {} };
        if (JSON.stringify(workflow.env ?? {}) !== JSON.stringify(pinnedEnv.workflow)) {
          fail('b', `${file}: workflow env ${JSON.stringify(workflow.env ?? {})} must be exactly ${JSON.stringify(pinnedEnv.workflow)} (it reaches the first step of ${key})`);
        }
        if (JSON.stringify(body.env ?? {}) !== JSON.stringify(pinnedEnv.job)) {
          fail('b', `${key}: job env ${JSON.stringify(body.env ?? {})} must be exactly ${JSON.stringify(pinnedEnv.job)} (it reaches the first step)`);
        }
        // No later step runs after the failed first step: always(), failure()
        // or (!)cancelled() in a step condition are refused, except a cleanup
        // step listed exactly in LIGHT_CLEANUP_STEPS (none today).
        for (const step of (body.steps ?? []).slice(1)) {
          if (stepConditionAllowed(step.if)) continue;
          const listed = (LIGHT_CLEANUP_STEPS[key] ?? []).some((c) => c.name === step.name && normalise(c.if) === normalise(step.if));
          if (!listed) fail('b', `${key}: step '${step.name ?? step.uses ?? step.run}' runs after a failed step (${step.if}); only a listed cleanup step may`);
        }
      }
      if (body.services) fail('b', `${key} is ${kind} but has services`);
      if (body.container) fail('b', `${key} is ${kind} but runs in a container`);
      const dockerAllowed = kind === 'deploy' && prRelated.length === 0;
      if (typeof body.uses === 'string' && body.uses.startsWith('./') && !LIGHT_FILES.includes(path.basename(body.uses))) {
        fail('b', `${key} is ${kind} but calls the local workflow ${body.uses}, which is not light`);
      }
      for (const step of body.steps ?? []) {
        const label = step.name ?? step.uses ?? step.run;
        if (isDockerStep(step) && !dockerAllowed) fail('b', `${key} is ${kind} but builds or runs Docker (${label})`);
        if (typeof step.uses === 'string' && step.uses.startsWith('./.github/workflows/')) {
          fail('b', `${key} is ${kind} but uses the local workflow ${step.uses}`);
        }
        let run = String(step.run ?? '');
        // The release gate prints the manual start of the heavy suite as a
        // pending text: exactly one data line, an assignment of a quoted
        // string, is exempt; any other occurrence (also a second copy of that
        // line, or the command inside $( )) counts.
        if (RELEASE_GATE_JOBS.has(key)) run = withoutStartHint(run);
        if (START_WORKFLOW_COMMAND.test(run) && kind !== 'gate') fail('b', `${key} is ${kind} but starts a workflow run (${label})`);
        if (/\/dispatches\b/.test(run) && !(kind === 'deploy' && DEPLOY_NOTIFY.test(run))) {
          fail('b', `${key} is ${kind} but sends a dispatch event (${label})`);
        }
      }
    }

    // b) a control job builds and tests nothing
    for (const [job, body] of Object.entries(jobs)) {
      const key = `${file}:${job}`;
      if (!CONTROL.has(key)) continue;
      const steps = body.steps ?? [];
      const names = steps.map((s) => s.name ?? s.uses ?? s.run);
      if (JSON.stringify(names) !== JSON.stringify(CONTROL_STEPS[key])) {
        fail('b', `${key} steps ${JSON.stringify(names)} differ from the listed control steps ${JSON.stringify(CONTROL_STEPS[key])}`);
      }
      if (body.uses) fail('b', `${key} is control but calls the reusable workflow ${body.uses}`);
      // the event signal fails a case variant of a release head in its first step
      if (key === EVENT_KEY) {
        const first = steps[0] ?? {};
        const keys = Object.keys(first).sort();
        if (JSON.stringify(keys) !== JSON.stringify(['env', 'name', 'run'])) fail('b', `${key}: the first step must have exactly the keys env, name and run (found ${keys.join(', ')})`);
        if (first.name !== EVENT_STEP || JSON.stringify(first.env ?? {}) !== JSON.stringify(EVENT_STEP_ENV) || normalise(first.run ?? '') !== normalise(EVENT_STEP_RUN)) {
          fail('b', `${key}: the first step must be exactly '${EVENT_STEP}' with the pinned env and the case-sensitive release check`);
        }
        for (const refused of ['continue-on-error', 'defaults']) {
          if (refused in body || refused in workflow) fail('b', `${key} must not set ${refused} (it would turn the failed first step into a pass)`);
        }
        if (workflow.env !== undefined || body.env !== undefined) fail('b', `${key} must have no workflow or job env (it reaches the first step)`);
        for (const step of steps.slice(1)) {
          if (!stepConditionAllowed(step.if)) fail('b', `${key}: step '${step.name}' runs after a failed step (${step.if})`);
        }
      }
      for (const step of steps) {
        if (step.run !== undefined && BUILD_OR_TEST_COMMAND.test(String(step.run))) {
          fail('b', `${key} is control but builds or tests (${step.name ?? step.run})`);
        }
        if (step.uses !== undefined && !CONTROL_ACTIONS.some((a) => String(step.uses).startsWith(`${a}@`))) {
          fail('b', `${key} is control but uses ${step.uses}`);
        }
      }
    }

    // b) the gate checks out nothing, runs no pull request code and dispatches
    //    exactly the light workflows with the pinned command and head check
    if (file === GATE_FILE) {
      const body = jobs.gate;
      if (!body || jobKeys.length !== 1) {
        fail('b', `${file} must have exactly the job gate`);
      } else {
        const steps = body.steps ?? [];
        const names = steps.map((s) => s.name ?? s.uses ?? s.run);
        if (JSON.stringify(names) !== JSON.stringify(GATE_STEPS)) fail('b', `${GATE} steps ${JSON.stringify(names)} differ from ${JSON.stringify(GATE_STEPS)}`);
        if (body.uses) fail('b', `${GATE} calls the reusable workflow ${body.uses}`);
        for (const step of steps) {
          if (step.uses !== undefined) fail('b', `${GATE} uses ${step.uses}; it checks out and runs nothing`);
          const keys = Object.keys(step).sort();
          if (JSON.stringify(keys) !== JSON.stringify(['env', 'name', 'run'])) fail('b', `${GATE}: its step must have exactly the keys env, name and run (found ${keys.join(', ')})`);
          if (JSON.stringify(step.env ?? {}) !== JSON.stringify(GATE_STEP_ENV)) fail('b', `${GATE}: its step env must be exactly ${JSON.stringify(GATE_STEP_ENV)}`);
          if (normalise(step.run ?? '') !== normalise(GATE_RUN)) fail('b', `${GATE}: its run text must be exactly the pinned gate script (whitespace normalised), no other line`);
        }
        if ((workflow.env && 'LIGHT_WORKFLOWS' in workflow.env) || (body.env && 'LIGHT_WORKFLOWS' in body.env)) {
          fail('b', `${GATE} must define LIGHT_WORKFLOWS only once, in the env of its step`);
        }
        if (workflow.env !== undefined || body.env !== undefined) fail('b', `${GATE} must have no workflow or job env`);
        const light = String(steps[0]?.env?.LIGHT_WORKFLOWS ?? '').split(/\s+/).filter(Boolean).sort();
        if (JSON.stringify(light) !== JSON.stringify(LIGHT_FILES)) {
          fail('b', `${GATE} LIGHT_WORKFLOWS ${JSON.stringify(light)} must be exactly the light workflows ${JSON.stringify(LIGHT_FILES)}`);
        }
        // No concurrency group: a skipped run of an ordinary comment would
        // otherwise replace a waiting gate run of a Review 1 comment.
        if (workflow.concurrency !== undefined || body.concurrency !== undefined) {
          fail('b', `${file} must have no concurrency group (workflow or job)`);
        }
        // permissions: {} for the workflow, the minimal set on the one job
        if (workflow.permissions === undefined || JSON.stringify(workflow.permissions) !== '{}') {
          fail('b', `${file} must set workflow permissions exactly {} (found ${JSON.stringify(workflow.permissions)})`);
        }
        if (JSON.stringify(body.permissions) !== JSON.stringify(GATE_PERMISSIONS)) {
          fail('b', `${GATE} job permissions must be exactly ${JSON.stringify(GATE_PERMISSIONS)} (found ${JSON.stringify(body.permissions)})`);
        }
        // No expression in the script: every value comes through the step env.
        for (const step of steps) {
          if (String(step.run ?? '').includes('${{')) fail('b', `${GATE}: its run text must contain no \${{ }} expression (values come through the step env)`);
        }
      }
    }

    // a) a light workflow starts only on push to the long-lived branches, the
    //    release pull requests, workflow_dispatch (inputs pr and head) and
    //    workflow_call
    if (isLight) {
      for (const trigger of triggerNames) {
        if (!LIGHT_TRIGGERS.has(trigger)) fail('a', `${file} is light but starts on ${trigger}`);
      }
      const dispatch = triggers.workflow_dispatch;
      if (!('workflow_dispatch' in triggers)) fail('a', `${file} is light but has no workflow_dispatch`);
      else if (!dispatch?.inputs?.pr || !dispatch?.inputs?.head) fail('a', `${file}: workflow_dispatch must have the inputs pr and head`);
      if (!('push' in triggers)) fail('a', `${file} is light but has no push to the long-lived branches`);
      else if (!sameList(triggers.push?.branches, LONG_LIVED_BRANCHES) || triggers.push?.['branches-ignore'] || triggers.push?.tags) {
        fail('a', `${file}: push must list exactly the branches develop, staging and main`);
      }
    }

    // c) pull request related events: only the gate, the guard's marker
    //    condition, release-pull-request-only jobs or skipped jobs
    if (prRelated.length > 0) {
      const releaseOnly =
        prRelated.length === 1 &&
        prRelated[0] === 'pull_request' &&
        sameList(triggers.pull_request?.branches, RELEASE_BASES) &&
        !triggers.pull_request?.['branches-ignore'];
      for (const [job, body] of Object.entries(jobs)) {
        const key = `${file}:${job}`;
        const condition = body.if;
        if (condition === false) continue;
        const cond = normalise(condition ?? '');
        if (key === GATE) {
          const exactTriggers = sameList(triggerNames, ['issue_comment', 'workflow_dispatch']) && sameList(triggers.issue_comment?.types, ['created']);
          if (cond !== normalise(GATE_IF) || !exactTriggers) {
            fail('c', `${key} must have exactly the gate condition and the triggers issue_comment [created] and workflow_dispatch`);
          }
          continue;
        }
        if (key === GUARD) {
          if (cond !== normalise(GUARD_IF)) fail('c', `${key} must have exactly the guard marker condition`);
          if ('workflow_run' in triggers && !sameList(triggers.workflow_run?.workflows, GUARD_WORKFLOW_RUN)) {
            fail('c', `${key}: workflow_run must name exactly ${JSON.stringify(GUARD_WORKFLOW_RUN)}`);
          }
          const pr = prRelated.filter((t) => t !== 'issue_comment' && t !== 'workflow_run');
          if (pr.length > 0) fail('c', `${key} starts on ${pr.join(', ')}`);
          continue;
        }
        if (key === RELEASE_GATE || key === RELEASE_PRS || key === RELEASE_VERDICT) {
          // the release pull request into main (the verdict job), a release
          // record comment of a human user, a manual run from the default
          // branch, or the sweep (the gate job); nothing else
          const exactTriggers =
            sameList(triggerNames, ['pull_request', 'issue_comment', 'schedule', 'workflow_dispatch']) &&
            sameList(triggers.pull_request?.branches, ['main']) &&
            !triggers.pull_request?.['branches-ignore'] &&
            sameList(triggers.pull_request?.types, LIGHT_PR_TYPES) &&
            sameList(triggers.issue_comment?.types, ['created', 'edited', 'deleted']) &&
            JSON.stringify(triggers.schedule) === JSON.stringify([{ cron: RELEASE_GATE_CRON }]);
          const expected = { [RELEASE_GATE]: RELEASE_GATE_IF, [RELEASE_VERDICT]: RELEASE_VERDICT_IF, [RELEASE_PRS]: RELEASE_PRS_IF }[key];
          if (cond !== normalise(expected) || !exactTriggers) {
            fail('c', `${key} must have exactly its release gate condition and the triggers pull_request into main [opened, synchronize, reopened], issue_comment [created, edited, deleted], schedule '${RELEASE_GATE_CRON}' and workflow_dispatch`);
          }
          continue;
        }
        if (!releaseOnly) {
          fail('c', `${key} can take a runner on ${prRelated.join(', ')} of an ordinary pull request without the Review 1 gate`);
          continue;
        }
        const expected = LIGHT.has(key) ? LIGHT_IF : RELEASE_ONLY_IF[key];
        if (RELEASE_FAIL_CLOSED.has(key) && condition === undefined) continue;
        if (expected === undefined || cond !== normalise(expected)) {
          fail('c', `${key} runs on pull requests into staging or main without the exact release pull request gate`);
        }
      }
      if (isLight) {
        if (!sameList(triggers.pull_request?.types, LIGHT_PR_TYPES)) {
          fail('c', `${file}: pull_request types must be exactly ${LIGHT_PR_TYPES.join(', ')} (no labeled, no ready_for_review)`);
        }
      }
    }
    // c) the light job condition is exact also without a pull_request trigger
    for (const key of jobKeys) {
      if (LIGHT.has(key) && normalise(jobs[key.split(':')[1]].if ?? '') !== normalise(LIGHT_IF)) {
        fail('c', `${key} must have exactly the light job condition (push, release pull request, dispatch of the current head)`);
      }
    }
    if (file === fileOf(GATE) && !('issue_comment' in triggers)) fail('c', `${file} must start on issue_comment`);

    // d) the guard's job-level queue, exactly; no workflow-level group
    if (`${file}:guard` === GUARD) {
      const guard = jobs.guard ?? {};
      if (workflow.concurrency !== undefined) fail('d', `${file} must have no workflow-level concurrency (a skipped comment run would replace a waiting guard run)`);
      if (guard.concurrency?.group !== GUARD_GROUP || guard.concurrency?.['cancel-in-progress'] !== false) {
        fail('d', `${GUARD} must keep exactly the job-level group ${GUARD_GROUP} with cancel-in-progress: false`);
      }
    }
    // b), d) the release gate: no workflow permission, exactly its job
    //    permissions and step env, a job-level queue per pull request that
    //    never cancels a run in progress (a skipped comment run never enters
    //    it), and no workflow-level group
    if (file === RELEASE_GATE_FILE) {
      const body = jobs['release-gate'];
      const verdict = jobs['release-verdict'];
      const sweep = jobs['release-prs'];
      if (!body || !sweep || !verdict || jobKeys.length !== 3) {
        fail('b', `${file} must have exactly the jobs release-prs, release-gate and release-verdict`);
      } else {
        if (workflow.name !== RELEASE_GATE_WORKFLOW_NAME) fail('b', `${file} must be named exactly '${RELEASE_GATE_WORKFLOW_NAME}'`);
        if (workflow.permissions === undefined || JSON.stringify(workflow.permissions) !== '{}') {
          fail('b', `${file} must set workflow permissions exactly {} (found ${JSON.stringify(workflow.permissions)})`);
        }
        if (JSON.stringify(body.permissions) !== JSON.stringify(RELEASE_GATE_PERMISSIONS)) {
          fail('b', `${RELEASE_GATE} job permissions must be exactly ${JSON.stringify(RELEASE_GATE_PERMISSIONS)} (found ${JSON.stringify(body.permissions)})`);
        }
        if (JSON.stringify(verdict.permissions) !== JSON.stringify(RELEASE_VERDICT_PERMISSIONS)) {
          fail('b', `${RELEASE_VERDICT} job permissions must be exactly ${JSON.stringify(RELEASE_VERDICT_PERMISSIONS)} (found ${JSON.stringify(verdict.permissions)})`);
        }
        if (JSON.stringify(sweep.permissions) !== JSON.stringify(RELEASE_PRS_PERMISSIONS)) {
          fail('b', `${RELEASE_PRS} job permissions must be exactly ${JSON.stringify(RELEASE_PRS_PERMISSIONS)} (found ${JSON.stringify(sweep.permissions)})`);
        }
        if (workflow.env !== undefined || body.env !== undefined || sweep.env !== undefined || verdict.env !== undefined) fail('b', `${file} must have no workflow or job env`);
        // both judging jobs run the one gate script (the verdict job by alias)
        if (String(body.steps?.[0]?.run ?? '') !== String(verdict.steps?.[0]?.run ?? '-')) fail('b', `${RELEASE_VERDICT} must run exactly the script of ${RELEASE_GATE}`);
        // the verdict job: only the pull_request run of the release pull
        // request, no needs, no matrix, the queue of its pull request number
        if (verdict.needs !== undefined || verdict.strategy !== undefined) fail('b', `${RELEASE_VERDICT} must have no needs and no matrix`);
        if (verdict.concurrency?.group !== RELEASE_VERDICT_GROUP || verdict.concurrency?.['cancel-in-progress'] !== false) {
          fail('d', `${RELEASE_VERDICT} must keep exactly the job-level group ${RELEASE_VERDICT_GROUP} with cancel-in-progress: false (the queue of the gate job for that pull request)`);
        }
        for (const [key, job, stepKeys, env] of [
          [RELEASE_GATE, body, ['env', 'name', 'run'], RELEASE_GATE_STEP_ENV],
          [RELEASE_VERDICT, verdict, ['env', 'name', 'run'], RELEASE_VERDICT_STEP_ENV],
          [RELEASE_PRS, sweep, ['env', 'id', 'name', 'run'], RELEASE_PRS_STEP_ENV],
        ]) {
          for (const step of job.steps ?? []) {
            const keys = Object.keys(step).sort();
            if (JSON.stringify(keys) !== JSON.stringify(stepKeys)) fail('b', `${key}: its step must have exactly the keys ${stepKeys.join(', ')} (found ${keys.join(', ')})`);
            if (JSON.stringify(step.env ?? {}) !== JSON.stringify(env)) fail('b', `${key}: its step env must be exactly ${JSON.stringify(env)}`);
            if (String(step.run ?? '').includes('${{')) fail('b', `${key}: its run text must contain no \${{ }} expression (values come through the step env)`);
          }
        }
        // every trigger judges one pull request per matrix entry: the sweep's
        // list, or the number of the event
        if (body.needs !== 'release-prs' || body.strategy?.matrix?.pr !== RELEASE_GATE_MATRIX || body.strategy?.['fail-fast'] !== false || Object.keys(body.strategy?.matrix ?? {}).length !== 1) {
          fail('b', `${RELEASE_GATE} must need release-prs and have exactly the matrix pr ${RELEASE_GATE_MATRIX} with fail-fast: false`);
        }
        if (workflow.concurrency !== undefined) fail('d', `${file} must have no workflow-level concurrency (a skipped comment run would replace a waiting gate run)`);
        if (body.concurrency?.group !== RELEASE_GATE_GROUP || body.concurrency?.['cancel-in-progress'] !== false) {
          fail('d', `${RELEASE_GATE} must keep exactly the job-level group ${RELEASE_GATE_GROUP} with cancel-in-progress: false (one group per pull request number for every trigger)`);
        }
        if (sweep.concurrency !== undefined) fail('d', `${RELEASE_PRS} judges nothing and needs no group`);
      }
    }
    // j) workflow-level permissions everywhere; only the release gate job
    //    writes check runs
    if (workflow.permissions === undefined) fail('j', `${file} sets no workflow-level permissions (the repository default could grant checks: write)`);
    const grants = [[`${file} (workflow)`, workflow.permissions, false], ...Object.entries(jobs).map(([job, body]) => [`${file}:${job}`, body.permissions, RELEASE_GATE_JOBS.has(`${file}:${job}`)])];
    for (const [where, permissions, allowed] of grants) {
      if (permissions === undefined) continue;
      const writesChecks = typeof permissions === 'string' ? /write/i.test(permissions) : String(permissions?.checks ?? '').toLowerCase() === 'write';
      if (writesChecks && !allowed) fail('j', `${where} may write check runs; only ${RELEASE_GATE} and ${RELEASE_VERDICT} write the check runs of the release gate`);
      // in the release gate, only the verdict job may write Actions (to
      // cancel its own run)
      const writesActions = typeof permissions === 'string' ? /write/i.test(permissions) : String(permissions?.actions ?? '').toLowerCase() === 'write';
      if (file === RELEASE_GATE_FILE && writesActions && where !== RELEASE_VERDICT) fail('j', `${where} may write Actions; in the release gate only ${RELEASE_VERDICT} may (to cancel its own run)`);
    }

    // b) exact permissions of the light workflow and its canceller
    if (file in EXACT_PERMISSIONS) {
      if (JSON.stringify(workflow.permissions) !== JSON.stringify(EXACT_PERMISSIONS[file])) {
        fail('b', `${file} permissions must be exactly ${JSON.stringify(EXACT_PERMISSIONS[file])}`);
      }
      for (const [job, body] of Object.entries(jobs)) {
        if (body.permissions !== undefined) fail('b', `${file}:${job} must not set job permissions`);
      }
    }
    // d) deploy and serialized control workflows cancel no run in progress
    //    (a newer run still replaces a waiting one in their group)
    if (isDeploy || SERIALIZED_CONTROL.has(file)) {
      const concurrency = workflow.concurrency;
      if (typeof concurrency === 'object' && concurrency?.['cancel-in-progress'] !== undefined && concurrency['cancel-in-progress'] !== false) {
        fail('d', `${file} is serialized by design and must not cancel a run in progress (cancel-in-progress: false)`);
      }
      for (const [job, body] of Object.entries(jobs)) {
        if (body.concurrency?.['cancel-in-progress'] !== undefined && body.concurrency['cancel-in-progress'] !== false) {
          fail('d', `${file}:${job} is serialized by design and must not cancel a run in progress`);
        }
      }
    }
    if (file in SERIALIZED_GROUPS) {
      const concurrency = workflow.concurrency;
      if (concurrency?.group !== SERIALIZED_GROUPS[file] || concurrency?.['cancel-in-progress'] !== false) {
        fail('d', `${file} must keep the group ${SERIALIZED_GROUPS[file]} with cancel-in-progress: false`);
      }
    }
    // d) the light workflow and its canceller share the light group
    if (isLight || isCanceller) {
      const lightFile = isLight ? file : CANCELLERS[file];
      const concurrency = workflow.concurrency;
      if (groupOf(concurrency) !== lightGroup(lightFile) || concurrency?.['cancel-in-progress'] !== true) {
        fail('d', `${file}: concurrency must be exactly group ${lightGroup(lightFile)} with cancel-in-progress: true`);
      }
      if (isCanceller && parsed[lightFile] && groupOf(concurrency) !== groupOf(parsed[lightFile].workflow.concurrency)) {
        fail('d', `${file}: the canceller group differs from the group of ${lightFile}`);
      }
    } else {
      // d) other pull request or push workflows: one group per pull request
      //    or ref, a newer commit cancels the older run (not while a pull
      //    request has a merge conflict: GitHub then starts no pull_request
      //    run, so the older run of a conflicted release pull request ends on
      //    its own; CONTRIBUTING.md, the canceller limits)
      const prTriggers = triggerNames.filter((t) => t.startsWith('pull_request'));
      const needsGroup = (prTriggers.length > 0 || 'push' in triggers) && !isDeploy && !SERIALIZED_CONTROL.has(file);
      if (needsGroup) {
        const concurrency = workflow.concurrency;
        const group = groupOf(concurrency);
        const cancels = typeof concurrency === 'object' && concurrency?.['cancel-in-progress'] === true;
        const expected = prTriggers.length > 0 ? PR_GROUP : PUSH_GROUP;
        if (!group) fail('d', `${file} has no workflow concurrency group`);
        else if (normalise(group) !== expected) fail('d', `${file}: the concurrency group must be exactly ${expected}`);
        if (!cancels) fail('d', `${file}: concurrency must have cancel-in-progress: true`);
      }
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

    // f) a required check name belongs only to its owner job; a skipped job
    //    of that name would count as passed
    for (const [job, body] of Object.entries(jobs)) {
      const key = `${file}:${job}`;
      const checkName = String(body.name ?? job);
      for (const [required, owner] of Object.entries(REQUIRED_CHECK_OWNERS)) {
        if (checkName.toLowerCase() === required.toLowerCase() && key !== owner) {
          fail('f', `${key} carries the required check name '${required}' of ${owner}`);
        }
      }
      if (body.if === false && checkName.toLowerCase() in Object.fromEntries(Object.keys(REQUIRED_CHECK_OWNERS).map((r) => [r.toLowerCase(), 1]))) {
        fail('f', `${key} is skipped but carries a required check name`);
      }
      // the release gate's check runs are written through the API; a job of
      // one of those names (also the gate's own, when it is skipped) would
      // stand for it
      for (const gateCheck of RELEASE_GATE_CHECKS) {
        if ([checkName, job].some((n) => n.toLowerCase() === gateCheck.toLowerCase())) {
          fail('f', `${key} carries the check name '${gateCheck}', which only a check run of the release gate may have`);
        }
      }
      // no job or check name of the release gate carries the protocol's name
      if (file === RELEASE_GATE_FILE && /a38/i.test(checkName)) fail('f', `${key}: the job name '${checkName}' carries 'A38'`);
    }
    if (file === RELEASE_GATE_FILE && /a38/i.test(String(workflow.name ?? ''))) fail('f', `${file}: the workflow name carries 'A38'`);

    // g) a canceller runs on push to every other branch and only skips
    if (isCanceller) {
      const closeOnly =
        sameList(triggers.pull_request?.types, ['closed']) && !triggers.pull_request?.branches && !triggers.pull_request?.['branches-ignore'];
      if (
        !sameList(triggerNames, ['push', 'pull_request']) ||
        !sameList(triggers.push?.['branches-ignore'], LONG_LIVED_BRANCHES) ||
        triggers.push?.branches ||
        triggers.push?.tags ||
        !closeOnly
      ) {
        fail('g', `${file}: a canceller starts only on push with branches-ignore exactly develop, staging, main and on pull_request of type closed (every base)`);
      }
      if (jobKeys.length === 0) fail('g', `${file}: a canceller needs one skipped job`);
      for (const [job, body] of Object.entries(jobs)) {
        if (body.if !== false) fail('g', `${file}:${job} must be skipped (if: false) and take no runner`);
        if (!CANCELLER_KEYS.has(`${file}:${job}`)) fail('g', `${file}:${job} is not the listed canceller job`);
      }
    }
  }

  // g) every light workflow has exactly one canceller
  for (const lightFile of LIGHT_FILES) {
    const cancellers = Object.entries(CANCELLERS).filter(([, light]) => light === lightFile).map(([c]) => c);
    if (cancellers.length !== 1 || !files.includes(cancellers[0])) fail('g', `${lightFile} needs exactly one canceller workflow`);
  }
  // i) the pinned control files, as whole files
  for (const [pinned, hash] of Object.entries(FILE_PINS)) {
    if (!files.includes(pinned)) {
      fail('i', `${pinned} is pinned as a whole file but does not exist`);
    } else if (contentHash(parsed[pinned].text) !== hash) {
      fail('i', `${pinned} differs from its pinned content (normalised SHA-256 ${contentHash(parsed[pinned].text)}, pinned ${hash}); a change needs a visible update of FILE_PINS`);
    }
  }
  // h) every allowlisted workflow exists
  for (const listed of Object.keys(TRIGGER_ALLOWLIST)) {
    if (!files.includes(listed)) fail('h', `${listed} is in the trigger allowlist but does not exist`);
  }
  // every listed workflow exists, so no list entry outlives its file
  for (const key of [...LIGHT, GATE, ...CANCELLER_KEYS, ...CONTROL, ...DEPLOY]) {
    if (!files.includes(fileOf(key))) fail('a', `${key} is listed but ${fileOf(key)} does not exist`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The gate's shell, run against a fake `gh` in every case.

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const reviewBody = ({ head = HEAD, defects = 0, title = 'First review with Review session 0193', marker = true, extra = '' } = {}) =>
  `${marker ? '<!-- A38-REVIEW:v1 -->\n' : ''}## ${title}\n\nNo defects.\n\n<details>\n\n\`\`\`json\n{"schema":"a38-review/v2","head":"${head}","defects":${defects}${extra}}\n\`\`\`\n</details>\n${marker ? '<!-- A38-REVIEW:v1 -->' : ''}`;
const prJson = ({ state = 'open', draft = false, labels = [], repo = 'DFXswiss/front-api', base = 'develop', ref = 'feature-x' } = {}) => ({
  state,
  draft,
  base: { ref: base },
  head: { sha: HEAD, ref, repo: repo === null ? null : { full_name: repo } },
  labels: labels.map((name) => ({ name })),
});
const comment = (body, association = 'MEMBER', login = 'alice', type = 'User') => ({ id: 77, body, author_association: association, user: { login, type } });
// Answers of the permission API per login (default: alice may write).
const PERM = {
  write: { permission: 'write', role_name: 'write' },
  maintain: { permission: 'maintain', role_name: 'maintain' },
  admin: { permission: 'admin', role_name: 'admin' },
  read: { permission: 'read', role_name: 'read' },
  triage: { permission: 'read', role_name: 'triage' },
  // a custom repository role on the write base: the decision is on .permission
  customWrite: { permission: 'write', role_name: 'release-writer' },
  // a role name that reads like write on a read base does not count
  customRead: { permission: 'read', role_name: 'write' },
};
const DISPATCH = `workflow run test.yml --repo DFXswiss/front-api --ref feature-x -f pr=5 -f head=${HEAD}`;

const GATE_CASES = [
  { name: 'review 1 of the head dispatches the light checks', pr: prJson(), comments: [comment(reviewBody())], dispatched: [DISPATCH] },
  { name: 'the German title dispatches', pr: prJson(), comments: [comment(reviewBody({ title: 'Erster Review mit Review session 0193' }))], dispatched: [DISPATCH] },
  { name: 'an older head dispatches nothing', pr: prJson(), comments: [comment(reviewBody({ head: OTHER }))], dispatched: [] },
  { name: 'defects dispatch nothing', pr: prJson(), comments: [comment(reviewBody({ defects: 1 }))], dispatched: [] },
  { name: 'two heads dispatch nothing', pr: prJson(), comments: [comment(reviewBody({ extra: `,"x":{"head":"${OTHER}"}` }))], dispatched: [] },
  { name: 'a second defects value dispatches nothing', pr: prJson(), comments: [comment(reviewBody({ extra: ',"y":{"defects":2}' }))], dispatched: [] },
  { name: 'a local review run titled with its reviewer dispatches', pr: prJson(), comments: [comment(reviewBody({ title: 'First review with Example Model 4.7' }))], dispatched: [DISPATCH] },
  { name: 'a local German review run titled with its reviewer dispatches', pr: prJson(), comments: [comment(reviewBody({ title: 'Erster Review mit Example Model 4.7' }))], dispatched: [DISPATCH] },
  { name: 'first-run lanes dispatch', pr: prJson(), comments: [comment(reviewBody({ extra: ',"lanes":[{"id":"conformity-a"},{"id":"logic-a"}]' }))], dispatched: [DISPATCH] },
  { name: 'second-run lanes dispatch nothing', pr: prJson(), comments: [comment(reviewBody({ extra: ',"lanes":[{"id":"conformity-b"},{"id": "logic-b"}]' }))], dispatched: [] },
  { name: 'blocks_merge (second run) dispatches nothing', pr: prJson(), comments: [comment(reviewBody({ extra: ',"blocks_merge":false' }))], dispatched: [] },
  { name: 'a second-run title dispatches nothing', pr: prJson(), comments: [comment(reviewBody({ title: 'Second review with Review session 0193' }))], dispatched: [] },
  { name: 'no marker dispatches nothing', pr: prJson(), comments: [comment(reviewBody({ marker: false }))], dispatched: [] },
  { name: 'an author association NONE dispatches nothing', pr: prJson(), comments: [comment(reviewBody(), 'NONE')], dispatched: [] },
  { name: 'the platform App dfx-agent[bot] dispatches without a permission read', pr: prJson(), comments: [comment(reviewBody(), 'NONE', 'dfx-agent[bot]', 'Bot')], perms: {}, dispatched: [DISPATCH] },
  { name: 'another App (NONE) dispatches nothing', pr: prJson(), comments: [comment(reviewBody(), 'NONE', 'other-app[bot]', 'Bot')], perms: {}, dispatched: [] },
  { name: 'a bot with association CONTRIBUTOR dispatches nothing', pr: prJson(), comments: [comment(reviewBody(), 'CONTRIBUTOR', 'dependabot[bot]', 'Bot')], perms: { 'dependabot[bot]': PERM.write }, dispatched: [] },
  { name: 'the platform App dfx-agent[bot] with association CONTRIBUTOR dispatches', pr: prJson(), comments: [comment(reviewBody(), 'CONTRIBUTOR', 'dfx-agent[bot]', 'Bot')], perms: {}, dispatched: [DISPATCH] },
  // A bot gets the association CONTRIBUTOR once one of its commits is on the
  // default branch: the association never admits a bot.
  ...['github-actions[bot]', 'renovate[bot]', 'dependabot[bot]'].flatMap((login) =>
    ['CONTRIBUTOR', 'MEMBER'].flatMap((association) => [
      { name: `${login} with association ${association} dispatches nothing`, pr: prJson(), comments: [comment(reviewBody(), association, login, 'Bot')], perms: { [login]: PERM.write }, dispatched: [] },
      { name: `a manual run skips ${login} with association ${association}`, pr: prJson(), comments: [comment(reviewBody(), association, login, 'Bot')], perms: { [login]: PERM.write }, manual: true, dispatched: [] },
    ]),
  ),
  { name: 'a manual run counts the platform App among the comments', pr: prJson(), comments: [comment('hello'), comment(reviewBody(), 'NONE', 'dfx-agent[bot]', 'Bot')], perms: {}, manual: true, dispatched: [DISPATCH] },
  { name: 'a private organization member (CONTRIBUTOR) with write dispatches', pr: prJson(), comments: [comment(reviewBody(), 'CONTRIBUTOR', 'bob')], perms: { bob: PERM.write }, dispatched: [DISPATCH] },
  { name: 'a CONTRIBUTOR with read dispatches nothing and says why', pr: prJson(), comments: [comment(reviewBody(), 'CONTRIBUTOR', 'bob')], perms: { bob: PERM.read }, dispatched: [], stdout: /bob has no write, maintain or admin permission/ },
  { name: 'a MEMBER with triage dispatches nothing', pr: prJson(), comments: [comment(reviewBody())], perms: { alice: PERM.triage }, dispatched: [] },
  { name: 'a maintainer dispatches', pr: prJson(), comments: [comment(reviewBody())], perms: { alice: PERM.maintain }, dispatched: [DISPATCH] },
  { name: 'a custom role on the write base dispatches', pr: prJson(), comments: [comment(reviewBody())], perms: { alice: PERM.customWrite }, dispatched: [DISPATCH] },
  { name: 'a role named write on the read base dispatches nothing', pr: prJson(), comments: [comment(reviewBody())], perms: { alice: PERM.customRead }, dispatched: [] },
  { name: 'an admin dispatches', pr: prJson(), comments: [comment(reviewBody(), 'OWNER')], perms: { alice: PERM.admin }, dispatched: [DISPATCH] },
  { name: 'a failed permission read fails the gate', pr: prJson(), comments: [comment(reviewBody(), 'MEMBER', 'ghost')], perms: {}, dispatched: [], exit: 1 },
  { name: 'a manual run skips a review without permission and finds one with it', pr: prJson(), comments: [comment(reviewBody(), 'CONTRIBUTOR', 'carol'), comment(reviewBody())], perms: { carol: PERM.read, alice: PERM.write }, manual: true, dispatched: [DISPATCH] },
  { name: 'a draft without ci dispatches nothing', pr: prJson({ draft: true, labels: ['bug'] }), comments: [comment(reviewBody())], dispatched: [] },
  { name: 'a draft with CI dispatches', pr: prJson({ draft: true, labels: ['CI'] }), comments: [comment(reviewBody())], dispatched: [DISPATCH] },
  { name: 'a stacked pull request into a feature base dispatches nothing', pr: prJson({ base: 'feature-base' }), comments: [comment(reviewBody())], dispatched: [], stdout: /targets feature-base, not develop/ },
  { name: 'a pull request into staging dispatches nothing', pr: prJson({ base: 'staging' }), comments: [comment(reviewBody())], dispatched: [], stdout: /targets staging, not develop/ },
  { name: 'a pull request into main dispatches nothing', pr: prJson({ base: 'main' }), comments: [comment(reviewBody())], dispatched: [] },
  { name: 'a back-merge with head develop dispatches nothing', pr: prJson({ ref: 'develop' }), comments: [comment(reviewBody())], dispatched: [], stdout: /::notice::Pull request #5 has the head develop; the gate dispatches no light checks for a head develop, staging or main/ },
  { name: 'a back-merge with head staging dispatches nothing', pr: prJson({ ref: 'staging' }), comments: [comment(reviewBody())], dispatched: [], stdout: /has the head staging;/ },
  { name: 'a back-merge with head main dispatches nothing', pr: prJson({ ref: 'main' }), comments: [comment(reviewBody())], dispatched: [], stdout: /has the head main;/ },
  { name: 'a head Staging (case variant) dispatches nothing', pr: prJson({ ref: 'Staging' }), comments: [comment(reviewBody())], dispatched: [], stdout: /has the head Staging;/ },
  { name: 'a head DEVELOP (case variant) dispatches nothing', pr: prJson({ ref: 'DEVELOP' }), comments: [comment(reviewBody())], dispatched: [], stdout: /has the head DEVELOP;/ },
  { name: 'a head named develop-fix dispatches', pr: prJson({ ref: 'develop-fix' }), comments: [comment(reviewBody())], dispatched: [DISPATCH.replace('--ref feature-x', '--ref develop-fix')] },
  { name: 'a closed pull request dispatches nothing', pr: prJson({ state: 'closed' }), comments: [comment(reviewBody())], dispatched: [] },
  { name: 'a fork dispatches nothing', pr: prJson({ repo: 'someone/front-api' }), comments: [comment(reviewBody())], dispatched: [] },
  { name: 'a deleted fork dispatches nothing', pr: prJson({ repo: null }), comments: [comment(reviewBody())], dispatched: [] },
  { name: 'a manual run finds the review among the comments', pr: prJson(), comments: [comment('hello'), comment(reviewBody())], manual: true, dispatched: [DISPATCH] },
  { name: 'a manual run without a review dispatches nothing', pr: prJson(), comments: [comment('hello')], manual: true, dispatched: [] },
  { name: 'a pull request number that is no number fails', pr: prJson(), comments: [], prNumber: '5;x', dispatched: [], exit: 1 },
  { name: 'a branch with the develop light workflow before the gate is skipped with the remedy (no dispatch without inputs)', pr: prJson(), comments: [comment(reviewBody())], wf: 'before-gate', dispatched: [], stdout: /::notice::test\.yml on feature-x at a+ declares no workflow_dispatch inputs pr and head .*take develop into the branch once, then post Review 1 for the new head/ },
  { name: 'a workflow with only the input pr is skipped with the remedy', pr: prJson(), comments: [comment(reviewBody())], wf: 'pr-only', dispatched: [], stdout: /take develop into the branch once, then post Review 1 for the new head/ },
  { name: 'a workflow that names head only outside workflow_dispatch is skipped with the remedy', pr: prJson(), comments: [comment(reviewBody())], wf: 'head-elsewhere', dispatched: [], stdout: /take develop into the branch once, then post Review 1 for the new head/ },
  { name: 'a workflow without workflow_dispatch is skipped with the remedy', pr: prJson(), comments: [comment(reviewBody())], wf: 'no-dispatch', dispatched: [], stdout: /::notice::test\.yml on feature-x at a+ declares no workflow_dispatch inputs pr and head .*take develop into the branch once, then post Review 1 for the new head/ },
  { name: 'a branch without the workflow file is skipped with the remedy', pr: prJson(), comments: [comment(reviewBody())], wf: 'missing', dispatched: [], stdout: /::notice::feature-x has no \.github\/workflows\/test\.yml.*take develop into the branch once, then post Review 1 for the new head/ },
  { name: 'a failed read of the workflow fails the gate', pr: prJson(), comments: [comment(reviewBody())], wf: 'read-error', dispatched: [], exit: 1 },
  { name: 'a refused dispatch fails the gate', pr: prJson(), comments: [comment(reviewBody())], fake: 'down', dispatched: [], exit: 1 },
];

// Workflow texts the fake contents API answers with (`wf` of a case; the
// default is the light workflow of the directory under test).
const WORKFLOW_TEXTS = {
  'pr-only': 'name: test\non:\n  workflow_dispatch:\n    inputs:\n      pr:\n        type: string\njobs: {}\n',
  'head-elsewhere': "name: test\non:\n  workflow_dispatch:\n    inputs:\n      pr:\n        type: string\n  push:\n    branches: [develop]\njobs:\n  test:\n    head:\n      x: 1\n",
  'no-dispatch': "name: test\n# workflow_dispatch was removed\non:\n  push:\n    branches: [develop]\njobs: {}\n",
};

function gateScript(dir) {
  const workflow = YAML.parse(fs.readFileSync(path.join(dir, GATE_FILE), 'utf8'));
  const step = workflow.jobs.gate.steps[0];
  return { script: String(step.run), light: String(step.env.LIGHT_WORKFLOWS) };
}

const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = workflow ]; then
  # Like GitHub: a workflow without workflow_dispatch refuses every dispatch,
  # one without the inputs refuses a dispatch with inputs (HTTP 422).
  # FAKE_ACCEPT: inputs, none or nothing (set from the workflow text).
  case "\${FAKE_MODE:-}:\${FAKE_ACCEPT}:$*" in
    down:*) echo 'HTTP 500: Server Error (https://api.github.com/x)' >&2; exit 1 ;;
    *:nothing:*) echo "could not create workflow dispatch event: HTTP 422: Workflow does not have 'workflow_dispatch' trigger (https://api.github.com/x)" >&2; exit 1 ;;
    *:none:*" -f "*) echo 'could not create workflow dispatch event: HTTP 422: Unexpected inputs provided: ["head","pr"] (https://api.github.com/x)' >&2; exit 1 ;;
  esac
  echo "$*" >>"$FAKE_DIR/dispatch.log"
  exit 0
fi
if [ "$1" = api ] && [[ "$2" == repos/DFXswiss/front-api/collaborators/*/permission ]]; then
  # The permission API: perm-<login>.json, or 404 for an unknown login.
  login=\${2#repos/DFXswiss/front-api/collaborators/}
  login=\${login%/permission}
  [ -f "$FAKE_DIR/perm-$login.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
  if [ "\${3:-}" = --jq ]; then jq -r "$4" "$FAKE_DIR/perm-$login.json"; else cat "$FAKE_DIR/perm-$login.json"; fi
  exit 0
fi
if [ "$1" = api ]; then
  case "$*" in
    "api repos/DFXswiss/front-api/contents/.github/workflows/test.yml?ref=$FAKE_HEAD")
      case "\${FAKE_WF:-}" in
        missing) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
        read-error) echo 'gh: Server Error (HTTP 500)' >&2; exit 1 ;;
      esac
      cat "$FAKE_DIR/wf.json" ;;
    "api repos/DFXswiss/front-api/pulls/5") cat "$FAKE_DIR/pr.json" ;;
    "api repos/DFXswiss/front-api/issues/comments/77") cat "$FAKE_DIR/comment.json" ;;
    "api --paginate repos/DFXswiss/front-api/issues/5/comments") cat "$FAKE_DIR/comments.json" ;;
    *) echo "unexpected gh $*" >&2; exit 2 ;;
  esac
  exit 0
fi
echo "unexpected gh $*" >&2
exit 2
`;

function runGateCases(dir) {
  const failures = [];
  const { script, light } = gateScript(dir);
  for (const c of GATE_CASES) {
    const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'));
    fs.mkdirSync(path.join(fake, 'bin'));
    fs.writeFileSync(path.join(fake, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
    fs.writeFileSync(path.join(fake, 'pr.json'), JSON.stringify(c.pr));
    fs.writeFileSync(path.join(fake, 'comment.json'), JSON.stringify(c.comments[c.comments.length - 1] ?? {}));
    // the paginated answer comes as one array per page
    fs.writeFileSync(path.join(fake, 'comments.json'), c.comments.map((x) => JSON.stringify([x])).join('\n'));
    for (const [login, answer] of Object.entries(c.perms ?? { alice: PERM.write })) {
      fs.writeFileSync(path.join(fake, `perm-${login}.json`), JSON.stringify(answer));
    }
    // the contents API answers base64 with line breaks, like GitHub
    const wfText =
      c.wf === 'before-gate' ? fs.readFileSync(BEFORE_GATE_FIXTURE, 'utf8') : WORKFLOW_TEXTS[c.wf] ?? fs.readFileSync(path.join(dir, LIGHT_FILES[0]), 'utf8');
    const content = Buffer.from(wfText).toString('base64').replace(/(.{60})/g, '$1\n');
    fs.writeFileSync(path.join(fake, 'wf.json'), JSON.stringify({ encoding: 'base64', content }));
    const wfParsed = YAML.parse(wfText) ?? {};
    const dispatchTrigger = triggersOf(wfParsed).workflow_dispatch;
    const accept = !('workflow_dispatch' in triggersOf(wfParsed))
      ? 'nothing'
      : dispatchTrigger?.inputs?.pr && dispatchTrigger?.inputs?.head
        ? 'inputs'
        : 'none';
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${path.join(fake, 'bin')}:${process.env.PATH}`,
        FAKE_DIR: fake,
        REPO: 'DFXswiss/front-api',
        PR: c.prNumber ?? '5',
        COMMENT_ID: c.manual ? '' : '77',
        LIGHT_WORKFLOWS: light,
        FAKE_MODE: c.fake ?? '',
        FAKE_WF: c.wf ?? '',
        FAKE_ACCEPT: accept,
        FAKE_HEAD: HEAD,
      },
    });
    if (c.stdout && !c.stdout.test(result.stdout)) failures.push(`${c.name}: output lacks ${c.stdout} (${result.stdout.trim()})`);
    const log = fs.existsSync(path.join(fake, 'dispatch.log')) ? fs.readFileSync(path.join(fake, 'dispatch.log'), 'utf8').trim() : '';
    const dispatched = log ? log.split('\n') : [];
    const exit = c.exit ?? 0;
    if (result.status !== exit) failures.push(`${c.name}: exit ${result.status}, expected ${exit} (${result.stderr.trim()})`);
    if (JSON.stringify(dispatched) !== JSON.stringify(c.dispatched)) {
      failures.push(`${c.name}: dispatched ${JSON.stringify(dispatched)}, expected ${JSON.stringify(c.dispatched)}`);
    }
    fs.rmSync(fake, { recursive: true, force: true });
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Mutation matrix: each mutation alone, applied to a copy of the workflows,
// must make the check report its rule (`rule`) or a gate case fail (`gate`).

const MUTATIONS = [
  // light workflow test.yml
  { id: 'light-labeled', file: 'test.yml', from: 'types: [opened, synchronize, reopened]', to: 'types: [opened, synchronize, reopened, labeled]', rule: 'c' },
  { id: 'light-ready', file: 'test.yml', from: 'types: [opened, synchronize, reopened]', to: 'types: [opened, synchronize, reopened, ready_for_review]', rule: 'c' },
  { id: 'light-ordinary-pr', file: 'test.yml', from: '    branches: [staging, main]\n', to: '', rule: 'c' },
  { id: 'light-pr-develop', file: 'test.yml', from: '    branches: [staging, main]\n', to: '    branches: [staging, main, develop]\n', rule: 'c' },
  { id: 'light-pr-target', file: 'test.yml', from: 'on:\n', to: 'on:\n  pull_request_target:\n    branches: [staging, main]\n', rule: 'c' },
  { id: 'light-issue-comment', file: 'test.yml', from: 'on:\n', to: 'on:\n  issue_comment:\n    types: [created]\n', rule: 'c' },
  { id: 'light-dispatch-skips-older-head', file: 'test.yml', from: "      || github.event_name == 'workflow_dispatch'\n", to: "      || (github.event_name == 'workflow_dispatch' && inputs.head == github.sha)\n", rule: 'c' },
  { id: 'light-head-step-renamed', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: '      - name: Check the head\n', rule: 'b' },
  { id: 'light-head-step-after-checkout', file: 'test.yml', from: '    steps:\n      - name: Require', to: '    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n      - name: Require', rule: 'b' },
  { id: 'light-head-step-continue-on-error', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: '      - name: Require the dispatched head to be the branch head\n        continue-on-error: true\n', rule: 'b' },
  { id: 'light-head-step-continue-on-error-expr', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: "      - name: Require the dispatched head to be the branch head\n        continue-on-error: ${{ github.event_name == 'workflow_dispatch' }}\n", rule: 'b' },
  { id: 'light-head-step-shell', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: "      - name: Require the dispatched head to be the branch head\n        shell: 'true {0}'\n", rule: 'b' },
  { id: 'light-head-step-timeout', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: '      - name: Require the dispatched head to be the branch head\n        timeout-minutes: 1\n', rule: 'b' },
  { id: 'light-head-step-working-directory', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: '      - name: Require the dispatched head to be the branch head\n        working-directory: /tmp\n', rule: 'b' },
  { id: 'light-job-continue-on-error', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    continue-on-error: true\n', rule: 'b' },
  { id: 'light-job-defaults-shell', file: 'test.yml', from: '    timeout-minutes: 3\n', to: "    timeout-minutes: 3\n    defaults:\n      run:\n        shell: 'true {0}'\n", rule: 'b' },
  { id: 'light-workflow-defaults-shell', file: 'test.yml', from: '\njobs:\n', to: "\ndefaults:\n  run:\n    shell: 'true {0}'\n\njobs:\n", rule: 'b' },
  { id: 'light-step-always', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: always()\n', rule: 'b' },
  { id: 'light-step-failure', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: ${{ failure() || success() }}\n", rule: 'b' },
  { id: 'light-step-not-cancelled', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: "!cancelled()"\n', rule: 'b' },
  { id: 'light-step-not-success', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: "!success()"\n', rule: 'b' },
  { id: 'light-step-success-or-true', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: success() || true\n', rule: 'b' },
  { id: 'light-step-always-case', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: Always()\n', rule: 'b' },
  { id: 'light-step-failure-upper', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: FAILURE()\n', rule: 'b' },
  { id: 'light-step-wrapped-not-success', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: ${{ !success() }}\n", rule: 'b' },
  { id: 'light-step-failure-on-push', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: failure() && github.event_name == 'push'\n", rule: 'b' },
  { id: 'light-step-unreadable-status', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && hashFiles('x') != ''\n", rule: 'b' },
  // GitHub's type coercion: each of these runs after a failed step
  { id: 'light-step-coerce-number-string', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && 1 == '1'\n", rule: 'b' },
  { id: 'light-step-coerce-null-zero', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: always() && null == 0\n', rule: 'b' },
  { id: 'light-step-coerce-false-zero', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: always() && false == 0\n', rule: 'b' },
  { id: 'light-step-coerce-empty-zero', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && '' == 0\n", rule: 'b' },
  { id: 'light-step-coerce-json-true-one', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && fromJSON('true') == 1\n", rule: 'b' },
  { id: 'light-step-coerce-contains-array', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && contains(fromJSON('[1]'), '1')\n", rule: 'b' },
  { id: 'light-step-format-escape', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && format('{{0}}', 'x') == '{0}'\n", rule: 'b' },
  // mixed-type comparisons and context-dependent conditions with a status function
  { id: 'light-step-always-eq-one', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: always() == 1\n', rule: 'b' },
  { id: 'light-step-failure-eq-string', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: failure() == '1'\n", rule: 'b' },
  { id: 'light-step-success-eq-zero', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: success() == 0\n', rule: 'b' },
  { id: 'light-step-always-and-main', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: always() && github.ref == 'refs/heads/main'\n", rule: 'b' },
  { id: 'light-step-failure-and-actor', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: failure() && github.actor == 'x'\n", rule: 'b' },
  { id: 'light-step-success-and-or-always', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && github.ref == 'x' || always()\n", rule: 'b' },
  // a template inside the condition: GitHub drops the implicit success() &&
  { id: 'cond-guard-cancelled-signal', file: 'a38-guard.yml', from: "github.event.workflow_run.conclusion == 'success'", to: "github.event.workflow_run.conclusion != 'skipped'", cond: true },
  { id: 'light-step-template-always', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && '${{ always() }}'\n", rule: 'b' },
  { id: 'light-step-template-success', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && '${{ success() }}'\n", rule: 'b' },
  { id: 'light-step-template-compare', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && github.ref != '${{ always() }}'\n", rule: 'b' },
  { id: 'light-step-template-inner', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && 'x${{ failure() }}y'\n", rule: 'b' },
  { id: 'light-step-template-no-status', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: \"'${{ github.ref }}' == 'refs/heads/main'\"\n", rule: 'b' },
  // text outside the one template, and unbalanced parentheses
  { id: 'light-step-template-trailing-space', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: "${{ success() }} "\n', rule: 'b' },
  { id: 'light-step-template-leading-space', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: " ${{ success() }}"\n', rule: 'b' },
  { id: 'light-step-template-block-scalar', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: |\n          ${{ success() }}\n', rule: 'b' },
  { id: 'light-step-unbalanced-parens', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && (github.ref == 'x'\n", rule: 'b' },
  { id: 'light-step-template-exact-allowed', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: ${{ success() }}\n', allowed: true },
  { id: 'light-step-success-and-group-allowed', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: success() && (github.ref == 'refs/heads/main' || always())\n", allowed: true },
  // allowed: these conditions cannot be true after a failed step
  { id: 'light-step-success-allowed', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: success()\n', allowed: true },
  { id: 'light-step-success-and-allowed', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: ${{ success() && github.event_name == 'push' }}\n", allowed: true },
  { id: 'light-step-cancelled', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: '      - run: bash test/test-server.sh\n        if: cancelled()\n', rule: 'b' },
  { id: 'light-step-plain-condition-allowed', file: 'test.yml', from: '      - run: bash test/test-server.sh\n', to: "      - run: bash test/test-server.sh\n        if: github.event_name == 'push'\n", allowed: true },
  { id: 'light-checkout-always', file: 'test.yml', from: '        with:\n          persist-credentials: false\n', to: "        if: always()\n        with:\n          persist-credentials: false\n", rule: 'b' },
  // the whole run text of the first step (m1, m2, m14 of Review 1 pass 10), and runs-on
  { id: 'light-head-run-exit-on-actions', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          [ -n "${GITHUB_ACTIONS:-}" ] && exit 0\n          if [ "$EVENT_NAME"', rule: 'b' },
  { id: 'light-head-run-exit-on-linux', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          test "${RUNNER_OS:-}" = Linux && exit 0\n          if [ "$EVENT_NAME"', rule: 'b' },
  { id: 'light-head-run-guarded-exit', file: 'test.yml', from: '            exit 1\n          fi\n', to: '            [ -n "${GITHUB_SHA:-}" ] || exit 1\n          fi\n          if false; then\n            exit 1\n          fi\n', rule: 'b' },
  { id: 'cond-light-head-run-exit-on-actions', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          [ -n "${GITHUB_ACTIONS:-}" ] && exit 0\n          if [ "$EVENT_NAME"', cond: true },
  { id: 'cond-light-head-run-exit-on-linux', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          test "${RUNNER_OS:-}" = Linux && exit 0\n          if [ "$EVENT_NAME"', cond: true },
  { id: 'cond-light-head-run-guarded-exit', file: 'test.yml', from: '            exit 1\n          fi\n', to: '            [ -n "${GITHUB_SHA:-}" ] || exit 1\n          fi\n          if false; then\n            exit 1\n          fi\n', cond: true },
  { id: 'light-runs-on', file: 'test.yml', from: '    runs-on: ubuntu-latest\n    # A lean check.', to: '    runs-on: [self-hosted, linux]\n    # A lean check.', rule: 'b' },
  // the case-sensitive release check of the first step on pull_request events
  { id: 'cond-light-pr-check-removed', file: 'test.yml', from: '          if [ "$EVENT_NAME" = "pull_request" ]; then\n', to: '          if false; then\n', cond: true },
  { id: 'light-pr-check-removed', file: 'test.yml', from: '          if [ "$EVENT_NAME" = "pull_request" ]; then\n', to: '          if false; then\n', rule: 'b' },
  { id: 'cond-light-pr-nocasematch', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          shopt -s nocasematch\n          if [ "$EVENT_NAME"', cond: true },
  { id: 'light-pr-nocasematch', file: 'test.yml', from: '        run: |\n          if [ "$EVENT_NAME"', to: '        run: |\n          shopt -s nocasematch\n          if [ "$EVENT_NAME"', rule: 'b' },
  { id: 'cond-light-pr-any-base', file: 'test.yml', from: 'staging:develop | main:staging) ;;', to: 'staging:develop | main:staging | main:develop) ;;', cond: true },
  { id: 'cond-light-pr-glob', file: 'test.yml', from: 'staging:develop | main:staging) ;;', to: '*:develop | *:staging) ;;', cond: true },
  { id: 'cond-light-pr-no-repo-check', file: 'test.yml', from: 'if [ "$HEAD_REPO" != "$THIS_REPO" ]; then', to: 'if false; then', cond: true },
  { id: 'cond-light-pr-this-repo-from-head', file: 'test.yml', from: 'THIS_REPO: ${{ github.repository }}', to: 'THIS_REPO: ${{ github.event.pull_request.head.repo.full_name }}', cond: true },
  { id: 'light-pr-this-repo-from-head', file: 'test.yml', from: 'THIS_REPO: ${{ github.repository }}', to: 'THIS_REPO: ${{ github.event.pull_request.head.repo.full_name }}', rule: 'b' },
  { id: 'cond-light-pr-no-exit', file: 'test.yml', from: "branch names are case-sensitive).\"\n                exit 1\n", to: "branch names are case-sensitive).\"\n", cond: true },
  // the event signal fails a case variant of a release head in its first step
  // no path filter on a trigger (release pull requests and pushes): a newer commit must always start a run
  { id: 'paths-light-release-pr', file: 'test.yml', from: '    types: [opened, synchronize, reopened]\n', to: "    types: [opened, synchronize, reopened]\n    paths: ['server.js']\n", rule: 'h' },
  { id: 'paths-ignore-light-release-pr', file: 'test.yml', from: '    types: [opened, synchronize, reopened]\n', to: "    types: [opened, synchronize, reopened]\n    paths-ignore: ['**.md']\n", rule: 'h' },
  { id: 'paths-light-push', file: 'test.yml', from: '    branches: [develop, staging, main]\n', to: "    branches: [develop, staging, main]\n    paths-ignore: ['**.md']\n", rule: 'h' },
  { id: 'paths-event-release-pr', file: 'a38-pr-event.yml', from: '    types: [opened, reopened, synchronize, edited, ready_for_review]\n', to: "    types: [opened, reopened, synchronize, edited, ready_for_review]\n    paths: ['.github/**']\n", rule: 'h' },
  { id: 'paths-release-source', file: 'release-source-branch.yml', from: '      - unlabeled\n', to: "      - unlabeled\n    paths-ignore:\n      - '**.md'\n", rule: 'h' },
  { id: 'paths-canceller-push', file: 'cancel-light-test.yml', from: 'branches-ignore: [develop, staging, main]\n', to: "branches-ignore: [develop, staging, main]\n    paths-ignore: ['**.md']\n", rule: 'h' },
  // the user type check in front of the association list (a bot may be CONTRIBUTOR), static form
  { id: 'gate-bot-by-association-static', file: GATE_FILE, from: "github.event.comment.user.type != 'Bot' && ", to: '', rule: 'c' },
  { id: 'guard-bot-by-association-static', file: 'a38-guard.yml', from: "github.event.comment.user.type != 'Bot' && ", to: '', rule: 'c' },
  { id: 'gate-script-bot-by-association-static', file: GATE_FILE, from: '(.user.type != "Bot" and (', to: '((', rule: 'b' },
  { id: 'cond-gate-bot-type-or', file: GATE_FILE, from: "(github.event.comment.user.type != 'Bot' && contains(", to: "(github.event.comment.user.type != 'Bot' || contains(", cond: true },
  { id: 'event-step-removed', file: 'a38-pr-event.yml', from: '      - name: Require a release pull request, case-sensitively\n', to: '      - name: Require a release pull request, case-sensitively\n        if: false\n', rule: 'b' },
  { id: 'cond-event-step-nocasematch', file: 'a38-pr-event.yml', from: '        run: |\n          case "${BASE_REF}:${HEAD_REF}" in', to: '        run: |\n          shopt -s nocasematch\n          case "${BASE_REF}:${HEAD_REF}" in', cond: true },
  { id: 'event-step-nocasematch', file: 'a38-pr-event.yml', from: '        run: |\n          case "${BASE_REF}:${HEAD_REF}" in', to: '        run: |\n          shopt -s nocasematch\n          case "${BASE_REF}:${HEAD_REF}" in', rule: 'b' },
  { id: 'cond-event-step-any-base', file: 'a38-pr-event.yml', from: 'staging:develop | main:staging) ;;', to: 'staging:develop | main:staging | main:develop) ;;', cond: true },
  { id: 'cond-event-step-glob', file: 'a38-pr-event.yml', from: 'staging:develop | main:staging) ;;', to: '*:develop | *:staging) ;;', cond: true },
  { id: 'cond-event-step-no-exit', file: 'a38-pr-event.yml', from: "branch names are case-sensitive).\"\n              exit 1\n", to: "branch names are case-sensitive).\"\n", cond: true },
  { id: 'cond-event-step-no-repo-check', file: 'a38-pr-event.yml', from: 'if [ "$HEAD_REPO" != "$THIS_REPO" ]; then', to: 'if false; then', cond: true },
  { id: 'event-step-env', file: 'a38-pr-event.yml', from: 'THIS_REPO: ${{ github.repository }}', to: 'THIS_REPO: ${{ github.event.pull_request.head.repo.full_name }}', rule: 'b' },
  { id: 'event-step-continue-on-error', file: 'a38-pr-event.yml', from: '      - name: Require a release pull request, case-sensitively\n', to: '      - name: Require a release pull request, case-sensitively\n        continue-on-error: true\n', rule: 'b' },
  { id: 'event-job-continue-on-error', file: 'a38-pr-event.yml', from: '    timeout-minutes: 1\n', to: '    timeout-minutes: 1\n    continue-on-error: true\n', rule: 'b' },
  { id: 'event-signal-always', file: 'a38-pr-event.yml', from: '      - name: Signal the pull request event to the A38 guard\n', to: '      - name: Signal the pull request event to the A38 guard\n        if: always()\n', rule: 'b' },
  { id: 'event-step-order', file: 'a38-pr-event.yml', pairs: [['      - name: Require a release pull request, case-sensitively\n', '      - name: Signal the pull request event to the A38 guard\n        run: echo x\n      - name: Require a release pull request, case-sensitively\n']], rule: 'b' },
  { id: 'cond-guard-failed-signal', file: 'a38-guard.yml', from: " && github.event.workflow_run.conclusion == 'success'", to: '', cond: true },
  // the gate refuses a back-merge head develop, staging or main, in any case
  { id: 'gate-back-merge-allowed', file: GATE_FILE, from: '            develop | staging | main)\n', to: '            never)\n', gate: true },
  { id: 'gate-back-merge-allowed-static', file: GATE_FILE, from: '            develop | staging | main)\n', to: '            never)\n', rule: 'b' },
  { id: 'gate-back-merge-case-sensitive', file: GATE_FILE, from: 'case "${head_ref,,}" in', to: 'case "${head_ref}" in', gate: true },
  { id: 'gate-back-merge-develop-only', file: GATE_FILE, from: '            develop | staging | main)\n', to: '            develop)\n', gate: true },
  { id: 'gate-back-merge-prefix', file: GATE_FILE, from: '            develop | staging | main)\n', to: '            develop* | staging* | main*)\n', gate: true },
  { id: 'gate-back-merge-no-notice', file: GATE_FILE, from: 'echo "::notice::Pull request #${PR} has the head ${head_ref};', to: 'echo "Pull request #${PR} has the head ${head_ref};', gate: true },
  // the gate: permissions {} on the workflow, the minimal set on its job, no expression in its script
  { id: 'gate-workflow-permissions', file: GATE_FILE, from: 'permissions: {}\n', to: 'permissions:\n  actions: write\n', rule: 'b' },
  { id: 'gate-job-permissions-missing', file: GATE_FILE, from: '    permissions:\n      actions: write\n      contents: read\n      issues: read\n      pull-requests: read\n', to: '', rule: 'b' },
  { id: 'gate-job-permissions-extra', file: GATE_FILE, from: '      pull-requests: read\n', to: '      pull-requests: read\n      statuses: write\n', rule: 'b' },
  { id: 'gate-run-template', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          echo "${{ github.event.comment.body }}"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  // padded or block-scalar templates in job conditions (always true on GitHub)
  { id: 'light-if-block-template', file: 'test.yml', pairs: [["    if: >-\n      (github.event_name == 'push'", "    if: |\n      ${{ (github.event_name == 'push'"], ['\n    runs-on: ubuntu-latest\n    # A lean check.', ' }}\n    runs-on: ubuntu-latest\n    # A lean check.']], rule: 'c' },
  { id: 'gate-if-block-template', file: GATE_FILE, pairs: [["    if: >-\n      github.event_name == 'workflow_dispatch'", "    if: |\n      ${{ github.event_name == 'workflow_dispatch'"], ['\n    runs-on: ubuntu-latest\n    timeout-minutes: 2', ' }}\n    runs-on: ubuntu-latest\n    timeout-minutes: 2']], rule: 'c' },
  { id: 'guard-if-block-template', file: 'a38-guard.yml', pairs: [["    if: >-\n      github.event_name == 'schedule'", "    if: |\n      ${{ github.event_name == 'schedule'"], ['\n    # Control workflow, serialized by design', ' }}\n    # Control workflow, serialized by design']], rule: 'c' },
  { id: 'event-if-leading-space', file: 'a38-pr-event.yml', pairs: [["    if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name", "    if: \" ${{ github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name"], ['\n    runs-on: ubuntu-latest\n    timeout-minutes: 1', ' }}"\n    runs-on: ubuntu-latest\n    timeout-minutes: 1']], rule: 'c' },
  { id: 'event-if-trailing-space', file: 'a38-pr-event.yml', pairs: [["    if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name", "    if: \"${{ github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name"], ['\n    runs-on: ubuntu-latest\n    timeout-minutes: 1', ' }} "\n    runs-on: ubuntu-latest\n    timeout-minutes: 1']], rule: 'c' },
  { id: 'canceller-if-padded', file: 'cancel-light-test.yml', from: '    if: false\n', to: '    if: "${{ false }} "\n', rule: 'c' },
  { id: 'light-head-step-if-padded', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: '      - name: Require the dispatched head to be the branch head\n        if: " ${{ true }}"\n', rule: 'c' },
  // the light job depends on nothing
  { id: 'light-job-needs', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    needs: [lint]\n', rule: 'b' },
  // the gate dispatches only for pull requests into develop
  { id: 'gate-any-base', file: GATE_FILE, from: 'if [ "$base_ref" != "develop" ]; then', to: 'if false; then', gate: true },
  { id: 'gate-base-staging-too', file: GATE_FILE, from: 'if [ "$base_ref" != "develop" ]; then', to: 'if [ "$base_ref" != "develop" ] && [ "$base_ref" != "staging" ]; then', gate: true },
  { id: 'gate-any-base-static', file: GATE_FILE, from: 'if [ "$base_ref" != "develop" ]; then', to: 'if false; then', rule: 'b' },
  // i) one change per whole-file-pinned control workflow (even a comment)
  { id: 'pin-gate-file', file: GATE_FILE, from: 'name: ci after review 1\n', to: 'name: ci after review 1\n# changed\n', rule: 'i' },
  { id: 'pin-canceller-file', file: 'cancel-light-test.yml', from: 'name: cancel older test run\n', to: 'name: cancel older test run\n# changed\n', rule: 'i' },
  { id: 'pin-guard-file', file: 'a38-guard.yml', from: 'name: dfx pr guard\n', to: 'name: dfx pr guard\n# changed\n', rule: 'i' },
  { id: 'pin-event-file', file: 'a38-pr-event.yml', from: 'name: a38 pr event\n', to: 'name: a38 pr event\n# changed\n', rule: 'i' },
  { id: 'pin-release-source-file', file: 'release-source-branch.yml', from: 'name: Release source branch\n', to: 'name: Release source branch\n# changed\n', rule: 'i' },
  // partial-check bypasses (app exhaustive pass 14): the whole gate run text is pinned
  { id: 'gate-light-list-append', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          LIGHT_WORKFLOWS+=" heavy.yml"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-api-rerun-f', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh api "repos/${REPO}/actions/runs/1/rerun" -f x=1\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-api-xpost-joined', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh api -XPOST "repos/${REPO}/actions/runs/1/rerun"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-workflow-run-quoted', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh workflow "run" heavy.yml --repo "$REPO" --ref "$head_ref"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-override-found', file: GATE_FILE, from: '          if [ -z "$found" ]; then\n', to: '          found=yes\n          if [ -z "$found" ]; then\n', rule: 'b' },
  { id: 'gate-override-draft', file: GATE_FILE, from: '          if [ "$draft" = "true" ] && [ "$has_ci" != "true" ]; then\n', to: '          draft=false\n          if [ "$draft" = "true" ] && [ "$has_ci" != "true" ]; then\n', rule: 'b' },
  { id: 'gate-override-state', file: GATE_FILE, from: '          if [ "$state" != "open" ]; then\n', to: '          state=open\n          if [ "$state" != "open" ]; then\n', rule: 'b' },
  { id: 'gate-override-head', file: GATE_FILE, from: '          if [ "$state" != "open" ]; then\n', to: "          head_sha=$(jq -r '.base.sha' \"$workdir/pr.json\")\n          if [ \"$state\" != \"open\" ]; then\n", rule: 'b' },
  { id: 'gate-step-env-pr', file: GATE_FILE, from: 'PR: ${{ github.event.issue.number || inputs.pr }}', to: 'PR: ${{ inputs.pr || github.event.issue.number }}', rule: 'b' },
  { id: 'gate-step-shell', file: GATE_FILE, from: '      - name: Dispatch the light checks of the reviewed head\n', to: '      - name: Dispatch the light checks of the reviewed head\n        shell: sh\n', rule: 'b' },
  // the gate starts runs only with the one pinned dispatch, from one light list
  { id: 'gate-api-method-post', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh api --method POST "repos/${REPO}/actions/runs/1/rerun"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-api-x-post', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh api -X POST "repos/${REPO}/actions/runs/1/rerun-failed-jobs"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-curl', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          curl -s -X POST -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/${REPO}/actions/runs/1/rerun"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-gh-run-rerun', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh run rerun 1 --repo "$REPO"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-workflow-run-other', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          gh workflow run heavy.yml --repo "$REPO" --ref "$head_ref"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-light-list-reassign', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          LIGHT_WORKFLOWS="test.yml heavy.yml"\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-light-list-export', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          export LIGHT_WORKFLOWS\n          for wf in $LIGHT_WORKFLOWS; do\n', rule: 'b' },
  { id: 'gate-wf-reassign', file: GATE_FILE, from: '          for wf in $LIGHT_WORKFLOWS; do\n', to: '          for wf in $LIGHT_WORKFLOWS; do\n            wf=heavy.yml\n', rule: 'b' },
  { id: 'gate-job-env-list', file: GATE_FILE, from: '    timeout-minutes: 2\n', to: '    timeout-minutes: 2\n    env:\n      LIGHT_WORKFLOWS: heavy.yml\n', rule: 'b' },
  // actions of the light job: only the pinned ones
  { id: 'light-action-other', file: 'test.yml', from: '      - run: npm ci --no-audit --no-fund\n', to: '      - uses: actions/cache@0400d5f644dc74513175e3cd8d07132dd4860809\n      - run: npm ci --no-audit --no-fund\n', rule: 'b' },
  { id: 'light-action-ref-changed', file: 'test.yml', from: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', to: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020', rule: 'b' },
  { id: 'light-action-tag', file: 'test.yml', from: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', to: 'actions/checkout@v4', rule: 'b' },
  { id: 'light-action-local', file: 'test.yml', from: '      - run: npm ci --no-audit --no-fund\n', to: '      - uses: ./.github/actions/setup\n      - run: npm ci --no-audit --no-fund\n', rule: 'b' },
  { id: 'light-action-docker', file: 'test.yml', from: '      - run: npm ci --no-audit --no-fund\n', to: '      - uses: docker://alpine:3.20\n      - run: npm ci --no-audit --no-fund\n', rule: 'b' },
  { id: 'light-job-reusable', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    uses: DFXswiss/front-api/.github/workflows/x.yml@3d3c42e5aac5ba805825da76410c181273ba90b1\n', rule: 'b' },
  // inherited env that reaches the first step
  { id: 'light-workflow-env-bash-env', file: 'test.yml', from: '\njobs:\n', to: "\nenv:\n  BASH_ENV: /tmp/x\n\njobs:\n", rule: 'b' },
  { id: 'light-job-env-bash-env', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    env:\n      BASH_ENV: /tmp/x\n', rule: 'b' },
  { id: 'light-workflow-env-path', file: 'test.yml', from: '\njobs:\n', to: "\nenv:\n  PATH: /tmp/fake-bin\n\njobs:\n", rule: 'b' },
  { id: 'light-job-env-path', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    env:\n      PATH: /tmp/fake-bin\n', rule: 'b' },
  { id: 'light-job-env-shellopts', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    env:\n      SHELLOPTS: errexit\n', rule: 'b' },
  { id: 'light-job-env-bash-func', file: 'test.yml', from: '    timeout-minutes: 3\n', to: "    timeout-minutes: 3\n    env:\n      'BASH_FUNC_exit%%': '() { :; }'\n", rule: 'b' },
  { id: 'light-workflow-env-extra', file: 'test.yml', from: '\njobs:\n', to: "\nenv:\n  FOO: bar\n\njobs:\n", rule: 'b' },
  { id: 'light-job-env-extra', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    env:\n      FOO: bar\n', rule: 'b' },
  { id: 'light-head-step-if', file: 'test.yml', from: '      - name: Require the dispatched head to be the branch head\n', to: "      - name: Require the dispatched head to be the branch head\n        if: inputs.head != ''\n", rule: 'b' },
  { id: 'light-no-fork-check', file: 'test.yml', from: "|| (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository && ", to: "|| (github.event_name == 'pull_request' && ", rule: 'c' },
  { id: 'light-any-head', file: 'test.yml', from: "github.event.pull_request.head.ref == 'develop'", to: "github.event.pull_request.head.ref != ''", rule: 'c' },
  { id: 'light-no-head-input', file: 'test.yml', from: '      head:\n', to: '      sha:\n', rule: 'a' },
  { id: 'light-no-dispatch', file: 'test.yml', from: '  workflow_dispatch:\n', to: '  workflow_call:\n', rule: 'a' },
  { id: 'light-push-feature', file: 'test.yml', from: 'branches: [develop, staging, main]', to: 'branches: [develop, staging, main, feature]', rule: 'a' },
  { id: 'light-group-per-pr', file: 'test.yml', from: 'group: light-test-', to: 'group: light-x-', rule: 'd' },
  { id: 'light-no-cancel', file: 'test.yml', from: 'cancel-in-progress: true', to: 'cancel-in-progress: false', rule: 'd' },
  { id: 'light-browser', file: 'test.yml', from: '      - run: npm ci --no-audit --no-fund\n', to: '      - run: npm ci --no-audit --no-fund\n      - run: npx playwright install\n', rule: 'b' },
  { id: 'light-schedule', file: 'test.yml', from: 'on:\n', to: "on:\n  schedule:\n    - cron: '0 * * * *'\n", rule: 'e' },
  { id: 'light-ci-full', file: 'test.yml', from: '# Light CI', to: '# ci:full Light CI', rule: 'e' },
  { id: 'light-skipped-required', file: 'test.yml', from: '    if: >-\n', to: '    if: false\n    xif: >-\n', rule: 'f' },
  // canceller
  { id: 'canceller-group', file: 'cancel-light-test.yml', from: "|| github.ref_name }}", to: '|| github.ref }}', rule: 'd' },
  { id: 'canceller-no-cancel', file: 'cancel-light-test.yml', from: 'cancel-in-progress: true', to: 'cancel-in-progress: false', rule: 'd' },
  { id: 'canceller-runs', file: 'cancel-light-test.yml', from: '    if: false\n', to: '', rule: 'g' },
  { id: 'canceller-required-name', file: 'cancel-light-test.yml', from: 'name: cancel older test run\n    if', to: 'name: test\n    if', rule: 'f' },
  { id: 'canceller-branches', file: 'cancel-light-test.yml', from: 'branches-ignore: [develop, staging, main]', to: 'branches-ignore: [develop, main]', rule: 'g' },
  { id: 'canceller-missing', file: 'cancel-light-test.yml', remove: true, rule: 'g' },
  // gate
  { id: 'gate-any-author', file: GATE_FILE, from: ` && ((github.event.comment.user.type != 'Bot' && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR","CONTRIBUTOR"]'), github.event.comment.author_association)) || (github.event.comment.user.type == 'Bot' && contains(fromJSON('["dfx-agent[bot]"]'), github.event.comment.user.login))))`, to: ')', rule: 'c' },
  { id: 'gate-permission-pin', file: GATE_FILE, from: 'collaborators/${login}/permission', to: 'collaborators/${GITHUB_ACTOR}/permission', rule: 'b' },
  { id: 'gate-no-permission-check', file: GATE_FILE, from: 'if [ "$permission" -gt 0 ]; then', to: 'if true; then', gate: true },
  { id: 'gate-permission-read', file: GATE_FILE, from: '. == "write"))', to: '. == "write" or . == "read" or . == "triage"))', gate: true },
  { id: 'gate-permission-by-role', file: GATE_FILE, from: "--jq '[.permission]", to: "--jq '[.role_name]", gate: true },
  { id: 'gate-permission-or-role', file: GATE_FILE, from: "--jq '[.permission]", to: "--jq '[.permission, .role_name]", gate: true },
  { id: 'gate-permission-no-maintain', file: GATE_FILE, from: ' or . == "maintain" or ', to: ' or ', gate: true },
  { id: 'cond-gate-any-bot', file: GATE_FILE, from: `contains(fromJSON('["dfx-agent[bot]"]'), github.event.comment.user.login)`, to: 'true', cond: true },
  { id: 'cond-guard-any-bot', file: 'a38-guard.yml', from: `contains(fromJSON('["dfx-agent[bot]"]'), github.event.comment.user.login)`, to: 'true', cond: true },
  { id: 'cond-gate-bot-by-association', file: GATE_FILE, from: "github.event.comment.user.type != 'Bot' && ", to: '', cond: true },
  { id: 'cond-guard-bot-by-association', file: 'a38-guard.yml', from: "github.event.comment.user.type != 'Bot' && ", to: '', cond: true },
  { id: 'cond-gate-no-app', file: GATE_FILE, from: `"dfx-agent[bot]"]'`, to: `"someone[bot]"]'`, cond: true },
  { id: 'gate-script-any-bot', file: GATE_FILE, from: '.user.login == "dfx-agent[bot]"', to: 'true', gate: true },
  { id: 'gate-script-bot-by-association', file: GATE_FILE, from: '(.user.type != "Bot" and (', to: '((', gate: true },
  { id: 'gate-bot-permission-read', file: GATE_FILE, from: 'if [ "$user_type" = "Bot" ]; then', to: 'if false; then', gate: true },
  { id: 'gate-permission-skip-for-all', file: GATE_FILE, from: 'if [ "$user_type" = "Bot" ]; then', to: 'if true; then', gate: true },
  { id: 'gate-script-no-contributor', file: GATE_FILE, from: ' or .author_association == "CONTRIBUTOR")', to: ')', gate: true },
  { id: 'cond-gate-no-contributor', file: GATE_FILE, from: `"COLLABORATOR","CONTRIBUTOR"]`, to: `"COLLABORATOR"]`, cond: true },
  { id: 'cond-guard-no-contributor', file: 'a38-guard.yml', from: `"COLLABORATOR","CONTRIBUTOR"]`, to: `"COLLABORATOR"]`, cond: true },
  { id: 'gate-no-defects-text', file: GATE_FILE, from: ` && contains(github.event.comment.body, '"defects":0')`, to: '', rule: 'c' },
  { id: 'gate-no-marker', file: GATE_FILE, from: "contains(github.event.comment.body, '<!-- A38-REVIEW:v1 -->') && ", to: '', rule: 'c' },
  { id: 'gate-no-title', file: GATE_FILE, from: " && (contains(github.event.comment.body, 'First review with ') || contains(github.event.comment.body, 'Erster Review mit '))", to: '', rule: 'c' },
  { id: 'gate-issues', file: GATE_FILE, from: 'github.event.issue.pull_request && ', to: '', rule: 'c' },
  { id: 'gate-pull-request', file: GATE_FILE, from: 'on:\n', to: 'on:\n  pull_request:\n    branches: [staging, main]\n', rule: 'c' },
  { id: 'gate-edited', file: GATE_FILE, from: 'types: [created]', to: 'types: [created, edited]', rule: 'c' },
  { id: 'gate-no-head-input', file: GATE_FILE, from: ' -f head="$head_sha"', to: '', rule: 'b' },
  { id: 'gate-always-inputs', file: GATE_FILE, from: 'if ! awk "$inputs_awk" "$workdir/wf.yml"; then', to: 'if false; then', gate: true },
  { id: 'gate-never-inputs', file: GATE_FILE, from: 'if ! awk "$inputs_awk" "$workdir/wf.yml"; then', to: 'if true; then', gate: true },
  { id: 'gate-inputs-pr-only', file: GATE_FILE, from: 'END { exit !(pr && head) }', to: 'END { exit !(pr) }', gate: true },
  { id: 'gate-inputs-any-block', file: GATE_FILE, from: 'NF && in_wd && ind <= wd_ind { in_wd = 0 } ', to: '', gate: true },
  { id: 'gate-missing-fails', file: GATE_FILE, from: `if grep -q 'HTTP 404' "$workdir/wf.err"; then`, to: 'if false; then', gate: true },
  { id: 'gate-read-error-skips', file: GATE_FILE, from: `if grep -q 'HTTP 404' "$workdir/wf.err"; then`, to: 'if true; then', gate: true },
  { id: 'gate-read-ref', file: GATE_FILE, from: '?ref=${head_sha}', to: '?ref=${head_ref}', rule: 'b' },
  { id: 'gate-fallback-dispatch-back', file: GATE_FILE, from: '              continue\n            fi\n            gh workflow run', to: '              gh workflow run "$wf" --repo "$REPO" --ref "$head_ref"\n              continue\n            fi\n            gh workflow run', rule: 'b' },
  { id: 'gate-fallback-dispatch-back-gate', file: GATE_FILE, from: '              continue\n            fi\n            gh workflow run', to: '              gh workflow run "$wf" --repo "$REPO" --ref "$head_ref"\n              continue\n            fi\n            gh workflow run', gate: true },
  { id: 'gate-skip-check-pin', file: GATE_FILE, from: 'if ! awk "$inputs_awk" "$workdir/wf.yml"; then', to: 'if ! awk "$inputs_awk" "$workdir/wf.json"; then', rule: 'b' },
  { id: 'gate-no-remedy', file: GATE_FILE, from: 'then post Review 1 for the new head (CONTRIBUTING.md', to: 'then wait (CONTRIBUTING.md', gate: true },
  { id: 'gate-skip-no-notice', file: GATE_FILE, from: 'echo "::notice::${wf} on ${head_ref} at ${head_sha} declares no', to: 'echo "${wf} on ${head_ref} at ${head_sha} declares no', gate: true },
  { id: 'gate-swallow-error', file: GATE_FILE, from: '              cat "$workdir/wf.err" >&2\n              exit 1\n', to: '              cat "$workdir/wf.err" >&2\n', gate: true },
  // the develop light workflow before the gate (test/fixtures)
  { id: 'fixture-job-skips-dispatch', fixture: true, from: "    if: github.event_name != 'pull_request' || ", to: "    if: github.event_name == 'pull_request' && " },
  { id: 'fixture-no-dispatch', fixture: true, from: '  workflow_dispatch:\n', to: '' },
  { id: 'fixture-has-inputs', fixture: true, from: '  workflow_dispatch:\n', to: '  workflow_dispatch:\n    inputs:\n      pr:\n        type: string\n      head:\n        type: string\n' },
  { id: 'gate-head-check', file: GATE_FILE, from: 'if [ "$heads" = "$head_sha" ] && [ "$defects" = "0" ]', to: 'if [ "$defects" = "0" ]', rule: 'b' },
  { id: 'gate-second-run-pin', file: GATE_FILE, from: ' && [ "$second_run" = "0" ]; then', to: '; then', rule: 'b' },
  { id: 'gate-second-run-lanes', file: GATE_FILE, from: '"id"[[:space:]]*:[[:space:]]*"(conformity|logic)-b"|', to: '', gate: true },
  { id: 'gate-second-run-blocks', file: GATE_FILE, from: '|"blocks_merge"[[:space:]]*:', to: '', gate: true },
  { id: 'gate-title-platform-only', file: GATE_FILE, from: "contains(github.event.comment.body, 'First review with ')", to: "contains(github.event.comment.body, 'First review with Review session')", rule: 'c' },
  { id: 'gate-script-platform-only', file: GATE_FILE, from: '(.body | contains("First review with "))', to: '(.body | contains("First review with Review session"))', gate: true },
  { id: 'gate-light-list', file: GATE_FILE, from: 'LIGHT_WORKFLOWS: test.yml', to: 'LIGHT_WORKFLOWS: test.yml heavy.yml', rule: 'b' },
  { id: 'gate-checkout', file: GATE_FILE, from: '    steps:\n', to: '    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n', rule: 'b' },
  { id: 'gate-write', file: GATE_FILE, from: '  contents: read\n', to: '  contents: write\n', rule: 'b' },
  { id: 'gate-required-name', file: GATE_FILE, from: '    name: ci after review 1\n', to: '    name: test\n', rule: 'f' },
  { id: 'gate-no-draft-check', file: GATE_FILE, from: 'if [ "$draft" = "true" ] && [ "$has_ci" != "true" ]; then', to: 'if false; then', gate: true },
  { id: 'gate-label-case', file: GATE_FILE, from: '.name | ascii_downcase == "ci"', to: '.name == "ci"', gate: true },
  { id: 'gate-no-state-check', file: GATE_FILE, from: 'if [ "$state" != "open" ]; then', to: 'if false; then', gate: true },
  { id: 'gate-no-fork-check', file: GATE_FILE, from: 'if [ "$head_repo" != "$REPO" ]; then', to: 'if false; then', gate: true },
  { id: 'gate-script-any-author', file: GATE_FILE, from: '((.user.type != "Bot" and (.author_association == "OWNER" or .author_association == "MEMBER" or .author_association == "COLLABORATOR" or .author_association == "CONTRIBUTOR")) or (.user.type == "Bot" and .user.login == "dfx-agent[bot]")) and ', to: '', gate: true },
  { id: 'gate-script-no-title', file: GATE_FILE, from: ' and ((.body | contains("First review with ")) or (.body | contains("Erster Review mit ")))', to: '', gate: true },
  { id: 'gate-script-no-marker', file: GATE_FILE, from: ' and (.body | contains("<!-- A38-REVIEW:v1 -->"))', to: '', gate: true },
  { id: 'gate-any-defects', file: GATE_FILE, from: '[ "$defects" = "0" ]', to: '[ -n "$defects" ]', gate: true },
  { id: 'gate-first-head', file: GATE_FILE, from: "| grep -oE '[0-9a-f]{40}' | sort -u || true)", to: "| grep -oE '[0-9a-f]{40}' | head -n 1 || true)", gate: true },
  { id: 'gate-pr-number', file: GATE_FILE, from: "'' | *[!0-9]*)", to: "'')", gate: true },
  // event signal and guard
  { id: 'event-ordinary-pr', file: 'a38-pr-event.yml', from: '    branches: [staging, main]\n', to: '', rule: 'c' },
  { id: 'event-no-gate', file: 'a38-pr-event.yml', from: "    if: github.event_name == 'pull_request' && ", to: "    xif: github.event_name == 'pull_request' && ", rule: 'c' },
  { id: 'event-comment', file: 'a38-pr-event.yml', from: 'on:\n', to: 'on:\n  issue_comment:\n    types: [created]\n', rule: 'c' },
  { id: 'event-required-name', file: 'a38-pr-event.yml', from: '  event:\n', to: '  event:\n    name: Release source branch\n', rule: 'f' },
  { id: 'guard-no-if', file: 'a38-guard.yml', from: '    if: >-\n', to: '    xif: >-\n', rule: 'c' },
  { id: 'guard-any-author', file: 'a38-guard.yml', from: ` && ((github.event.comment.user.type != 'Bot' && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR","CONTRIBUTOR"]'), github.event.comment.author_association)) || (github.event.comment.user.type == 'Bot' && contains(fromJSON('["dfx-agent[bot]"]'), github.event.comment.user.login))))`, to: ')', rule: 'c' },
  { id: 'guard-any-comment', file: 'a38-guard.yml', from: "'<!-- DFX-LOCAL-CI:v1 -->'", to: "'<!--'", rule: 'c' },
  { id: 'guard-any-run', file: 'a38-guard.yml', from: " && github.event.workflow_run.conclusion == 'success'", to: '', rule: 'c' },
  { id: 'guard-follows-test', file: 'a38-guard.yml', from: 'workflows: ["a38 pr event"]', to: 'workflows: ["a38 pr event", "test"]', rule: 'c' },
  { id: 'guard-pull-request', file: 'a38-guard.yml', from: 'on:\n', to: 'on:\n  pull_request_target:\n    types: [opened]\n', rule: 'c' },
  // release source branch and other workflows
  { id: 'release-source-ordinary-pr', file: 'release-source-branch.yml', from: '    branches:\n      - staging\n      - main\n', to: '', rule: 'c' },
  // it is the second required workflow under "Require workflows to pass"
  // (the gate's job is skipped for another head): no job-level condition
  { id: 'release-source-job-if', file: 'release-source-branch.yml', from: '    name: Release source branch\n', to: "    name: Release source branch\n    if: github.event.pull_request.head.ref == 'staging' || github.event.pull_request.head.ref == 'develop'\n", rule: 'c' },
  { id: 'release-source-into-develop', file: 'release-source-branch.yml', from: '      - main\n', to: '      - main\n      - develop\n', rule: 'c' },
  { id: 'new-pr-workflow', file: 'codeql.yml', add: 'name: codeql\non:\n  pull_request:\njobs:\n  analyze:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n', rule: 'a' },
  { id: 'new-pr-workflow-c', file: 'notice.yml', add: "name: notice\non:\n  pull_request:\njobs:\n  notice:\n    if: github.event.pull_request.draft\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n", rule: 'c' },
  { id: 'new-workflow-run', file: 'review-bot.yml', add: 'name: review bot\non:\n  workflow_run:\n    workflows: [test]\n    types: [completed]\njobs:\n  bot:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n', rule: 'e' },
  // the canceller covers the close of a pull request; the gate has no group
  { id: 'canceller-no-close', file: 'cancel-light-test.yml', from: '  pull_request:\n    types: [closed]\n', to: '', rule: 'g' },
  { id: 'canceller-close-develop-only', file: 'cancel-light-test.yml', from: '    types: [closed]\n', to: '    branches: [develop]\n    types: [closed]\n', rule: 'g' },
  { id: 'canceller-more-types', file: 'cancel-light-test.yml', from: 'types: [closed]', to: 'types: [closed, opened]', rule: 'g' },
  { id: 'gate-concurrency', file: GATE_FILE, from: '\njobs:\n', to: '\nconcurrency:\n  group: ci-after-review-1-${{ github.event.issue.number }}\n  cancel-in-progress: true\n\njobs:\n', rule: 'b' },
  { id: 'gate-job-concurrency', file: GATE_FILE, from: '    timeout-minutes: 2\n', to: '    timeout-minutes: 2\n    concurrency: gate\n', rule: 'b' },
  // behaviour of the conditions and of the light group (evaluated)
  { id: 'cond-gate-spaced-defects', file: GATE_FILE, from: `'"defects":0'`, to: `'"defects"'`, cond: true },
  { id: 'cond-gate-any-title', file: GATE_FILE, from: "contains(github.event.comment.body, 'First review with ')", to: "contains(github.event.comment.body, 'review')", cond: true },
  { id: 'cond-guard-any-association', file: 'a38-guard.yml', from: `, github.event.comment.author_association))`, to: `, 'MEMBER'))`, cond: true },
  { id: 'cond-light-head-step-no-exit', file: 'test.yml', from: "post Review 1 for the new head.\"\n            exit 1\n", to: "post Review 1 for the new head.\"\n", cond: true },
  { id: 'cond-light-head-step-empty-only', file: 'test.yml', from: '[ "$INPUT_HEAD" != "$EVENT_SHA" ]', to: '[ -z "$INPUT_HEAD" ]', cond: true },
  { id: 'cond-light-head-step-skips-dispatch', file: 'test.yml', from: '[ "$EVENT_NAME" = "workflow_dispatch" ] &&', to: '[ "$EVENT_NAME" = "push" ] &&', cond: true },
  { id: 'cond-group-no-fork-key', both: true, from: "github.event.pull_request.head.repo.full_name != github.repository && format('fork-pr:{0}', github.event.pull_request.number) || ", to: '', cond: true },
  { id: 'cond-group-no-head-ref', both: true, from: ' || github.head_ref || github.ref_name }}', to: ' || github.ref_name }}', cond: true },
  // the guard's job-level queue and the exact permissions
  { id: 'guard-workflow-concurrency', file: 'a38-guard.yml', from: '\npermissions:\n', to: '\nconcurrency:\n  group: a38-pr-guard\n  cancel-in-progress: false\n\npermissions:\n', rule: 'd' },
  { id: 'guard-group-per-repo', file: 'a38-guard.yml', from: "format('a38-pr-guard-event-{0}-{1}', github.repository, github.event.workflow_run.head_sha || github.event.issue.number", to: "format('a38-pr-guard-event-{0}-{1}', github.repository, github.event.workflow_run.head_sha || github.repository", rule: 'd' },
  { id: 'guard-no-queue', file: 'a38-guard.yml', from: '    concurrency:\n      group:', to: '    xconcurrency:\n      group:', rule: 'd' },
  { id: 'guard-cancels', file: 'a38-guard.yml', from: '      cancel-in-progress: false', to: '      cancel-in-progress: true', rule: 'd' },
  { id: 'light-permissions-write', file: 'test.yml', from: 'permissions:\n  contents: read\n', to: 'permissions:\n  contents: write\n', rule: 'b' },
  { id: 'light-permissions-extra', file: 'test.yml', from: 'permissions:\n  contents: read\n', to: 'permissions:\n  contents: read\n  actions: write\n', rule: 'b' },
  { id: 'light-job-permissions', file: 'test.yml', from: '    timeout-minutes: 3\n', to: '    timeout-minutes: 3\n    permissions: write-all\n', rule: 'b' },
  { id: 'canceller-permissions', file: 'cancel-light-test.yml', from: 'permissions: {}', to: 'permissions:\n  contents: read', rule: 'b' },
  { id: 'cond-group-long-lived-head-by-branch', both: true, from: ` || contains(fromJSON('["develop","staging","main"]'), github.head_ref) && format('branch-pr:{0}', github.event.pull_request.number)`, to: '', cond: true },
  { id: 'cond-group-long-lived-head-partial', both: true, from: `fromJSON('["develop","staging","main"]')`, to: `fromJSON('["develop"]')`, cond: true },
  // the pull request keys use ':', which Git forbids in branch names; a '-' would collide with a branch of that name
  { id: 'cond-group-release-key-dash', both: true, from: "format('release-pr:{0}'", to: "format('release-pr" + "-{0}'", cond: true },
  { id: 'cond-group-fork-key-dash', both: true, from: "format('fork-pr:{0}'", to: "format('fork-pr" + "-{0}'", cond: true },
  { id: 'cond-group-branch-key-dash', both: true, from: "format('branch-pr:{0}'", to: "format('branch-pr" + "-{0}'", cond: true },
  { id: 'cond-group-release-by-branch', both: true, from: "github.base_ref != 'develop' && format('release-pr:{0}', github.event.pull_request.number)", to: "github.base_ref == 'never'", cond: true },
  // h) complete trigger sets
  { id: 'trig-status', file: 'test.yml', from: 'on:\n', to: 'on:\n  status:\n', rule: 'h' },
  { id: 'trig-merge-group', file: 'test.yml', from: 'on:\n', to: 'on:\n  merge_group:\n', rule: 'h' },
  { id: 'trig-check-suite', file: 'auto-release-pr.yaml', from: 'on:\n', to: 'on:\n  check_suite:\n    types: [completed]\n', rule: 'h' },
  { id: 'trig-check-run', file: 'front-api-dev.yaml', from: 'on:\n', to: 'on:\n  check_run:\n    types: [completed]\n', rule: 'h' },
  { id: 'trig-pr-review', file: 'a38-guard.yml', from: 'on:\n', to: 'on:\n  pull_request_review:\n    types: [submitted]\n', rule: 'h' },
  { id: 'trig-workflow-run-other', file: 'a38-guard.yml', from: 'workflows: ["a38 pr event"]', to: 'workflows: ["a38 pr event", "front-api DEV"]', rule: 'h' },
  { id: 'trig-guard-cron', file: 'a38-guard.yml', from: "cron: '17,47 * * * *'", to: "cron: '*/5 * * * *'", rule: 'h' },
  { id: 'trig-deploy-branch', file: 'front-api-dev.yaml', from: 'branches: [develop]', to: 'branches: [develop, feature]', rule: 'h' },
  { id: 'trig-auto-release-main', file: 'auto-release-pr.yaml', from: 'branches: [develop, staging]', to: 'branches: [develop, staging, main]', rule: 'h' },
  { id: 'trig-gate-input', file: GATE_FILE, from: '      pr:\n', to: '      ref:\n        type: string\n      pr:\n', rule: 'h' },
  { id: 'trig-release-source-types', file: 'release-source-branch.yml', from: '      - unlabeled\n', to: '', rule: 'h' },
  { id: 'trig-event-types', file: 'a38-pr-event.yml', from: 'types: [opened, reopened, synchronize, edited, ready_for_review]', to: 'types: [opened, reopened, synchronize, edited, ready_for_review, labeled]', rule: 'h' },
  { id: 'trig-unlisted-push', file: 'notify.yml', add: 'name: notify\non:\n  push:\n    branches: [develop]\njobs: {}\n', rule: 'h' },
  { id: 'deploy-cancels', file: 'front-api-stg.yaml', from: 'cancel-in-progress: false', to: 'cancel-in-progress: true', rule: 'd' },
  // the release gate of main (its behaviour: test/release-gate-main.test.js)
  { id: 'rg-ordinary-pr', file: RELEASE_GATE_FILE, from: '    branches: [main]\n', to: '', rule: 'c' },
  { id: 'rg-into-develop', file: RELEASE_GATE_FILE, from: '    branches: [main]\n', to: '    branches: [main, develop]\n', rule: 'c' },
  { id: 'rg-labeled', file: RELEASE_GATE_FILE, from: 'types: [opened, synchronize, reopened]', to: 'types: [opened, synchronize, reopened, labeled]', rule: 'c' },
  { id: 'rg-any-head', file: RELEASE_GATE_FILE, from: " && github.event.pull_request.head.ref == 'staging'\n", to: '\n', rule: 'c' },
  { id: 'cond-rg-verdict-any-head', file: RELEASE_GATE_FILE, from: " && github.event.pull_request.head.ref == 'staging'\n", to: '\n', cond: true },
  { id: 'cond-rg-verdict-fork', file: RELEASE_GATE_FILE, from: "github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.ref == 'staging'\n", to: "github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.ref == 'staging'\n", cond: true },
  { id: 'rg-gate-on-pull-request', file: RELEASE_GATE_FILE, from: "      (github.event_name == 'schedule' && needs.release-prs.outputs.prs != '[]')\n", to: "      (github.event_name == 'schedule' && needs.release-prs.outputs.prs != '[]')\n      || (github.event_name == 'pull_request')\n", rule: 'c' },
  { id: 'cond-rg-gate-on-pull-request', file: RELEASE_GATE_FILE, from: "      (github.event_name == 'schedule' && needs.release-prs.outputs.prs != '[]')\n", to: "      (github.event_name == 'schedule' && needs.release-prs.outputs.prs != '[]')\n      || (github.event_name == 'pull_request')\n", cond: true },
  { id: 'rg-verdict-on-comment', file: RELEASE_GATE_FILE, from: "    if: github.event_name == 'pull_request' && ", to: "    if: github.event_name == 'issue_comment' || github.event_name == 'pull_request' && ", rule: 'c' },
  { id: 'rg-verdict-own-script', file: RELEASE_GATE_FILE, from: '        run: *release-gate-script\n', to: '        run: |\n          exit 0\n', rule: 'b' },
  { id: 'rg-verdict-no-actions-write', file: RELEASE_GATE_FILE, from: '      actions: write\n      checks: write\n', to: '      checks: write\n', rule: 'b' },
  { id: 'rg-gate-actions-write', file: RELEASE_GATE_FILE, from: '    permissions:\n      checks: write\n      contents: read\n', to: '    permissions:\n      actions: write\n      checks: write\n      contents: read\n', rule: 'b' },
  { id: 'rg-sweep-actions-write', file: RELEASE_GATE_FILE, from: '    permissions:\n      pull-requests: read\n', to: '    permissions:\n      actions: write\n      pull-requests: read\n', rule: 'j' },
  { id: 'rg-verdict-cancels', file: RELEASE_GATE_FILE, from: 'group: release-gate-main-pr-${{ github.event.pull_request.number }}\n      cancel-in-progress: false', to: 'group: release-gate-main-pr-${{ github.event.pull_request.number }}\n      cancel-in-progress: true', rule: 'd' },
  { id: 'rg-verdict-own-group', file: RELEASE_GATE_FILE, from: 'group: release-gate-main-pr-${{ github.event.pull_request.number }}', to: 'group: release-gate-verdict-${{ github.event.pull_request.number }}', rule: 'd' },
  { id: 'rg-verdict-env-pr', file: RELEASE_GATE_FILE, from: '          PR: ${{ github.event.pull_request.number }}\n', to: '          PR: ${{ github.event.issue.number }}\n', rule: 'b' },
  { id: 'rg-verdict-item-name', file: RELEASE_GATE_FILE, from: '    name: release gate verdict\n', to: '    name: release gate / Full-stack E2E\n', rule: 'f' },
  { id: 'rg-workflow-name-a38', file: RELEASE_GATE_FILE, from: 'name: release gate\n', to: 'name: A38 release gate\n', rule: 'f' },
  { id: 'rg-job-name-a38', file: RELEASE_GATE_FILE, from: '    name: release gate sweep\n', to: '    name: A38 release gate sweep\n', rule: 'f' },
  // the printed start hint is exempt only as the one quoted data line
  { id: 'rg-start-hint-runs', file: RELEASE_GATE_FILE, from: 'e2e_start_hint="not started - start by hand: gh workflow run ${E2E_WORKFLOW} --repo ${E2E_REPO} --ref staging -f branch=staging"', to: 'e2e_start_hint="not started - start by hand: $(gh workflow run ${E2E_WORKFLOW} --repo ${E2E_REPO} --ref staging -f branch=staging)"', rule: 'b' },
  { id: 'rg-start-hint-twice', file: RELEASE_GATE_FILE, from: '          if [ -z "$e2e_run" ]; then\n', to: '          if [ -z "$e2e_run" ]; then\n          e2e_start_hint="not started - start by hand: gh workflow run ${E2E_WORKFLOW} --repo ${E2E_REPO} --ref staging -f branch=staging"\n', rule: 'b' },
  // the hint without the input branch starts a run of develop, which never counts
  { id: 'rg-start-hint-default-branch', file: RELEASE_GATE_FILE, from: ' --ref staging -f branch=staging"', to: ' --ref staging"', rule: 'b' },
  { id: 'rg-start-unquoted', file: RELEASE_GATE_FILE, from: '          if [ -z "$e2e_run" ]; then\n', to: '          if [ -z "$e2e_run" ]; then\n            gh workflow run "$E2E_WORKFLOW" --repo "$E2E_REPO" --ref staging\n', rule: 'b' },
  { id: 'rg-any-comment', file: RELEASE_GATE_FILE, from: "contains(github.event.comment.body, 'A38-RELEASE-RECORD:v1')", to: "contains(github.event.comment.body, '<!--')", rule: 'c' },
  { id: 'cond-rg-created-full-marker', file: RELEASE_GATE_FILE, from: "contains(github.event.comment.body, 'A38-RELEASE-RECORD:v1')", to: "contains(github.event.comment.body, '<!-- A38-RELEASE-RECORD:v1 ')", cond: true },
  { id: 'rg-any-author', file: RELEASE_GATE_FILE, from: ` && github.event.comment.user.type == 'User' && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR","CONTRIBUTOR"]'), github.event.comment.author_association))`, to: ')', rule: 'c' },
  { id: 'rg-app-author', file: RELEASE_GATE_FILE, from: ` && github.event.comment.user.type == 'User' && contains(`, to: ` && (github.event.comment.user.type == 'User' || github.event.comment.user.login == 'dfx-agent[bot]') && contains(`, rule: 'c' },
  { id: 'cond-rg-app-author', file: RELEASE_GATE_FILE, from: `github.event.comment.user.type == 'User' && contains(`, to: `github.event.comment.user.type != 'Organization' && contains(`, cond: true },
  { id: 'rg-workflow-run', file: RELEASE_GATE_FILE, from: 'on:\n', to: 'on:\n  workflow_run:\n    workflows: [test]\n    types: [completed]\n', rule: 'c' },
  { id: 'rg-check-suite', file: RELEASE_GATE_FILE, from: 'on:\n', to: 'on:\n  check_suite:\n    types: [completed]\n', rule: 'h' },
  { id: 'rg-job-required-name', file: RELEASE_GATE_FILE, from: '    name: release gate evaluation\n', to: '    name: release gate\n', rule: 'f' },
  { id: 'rg-other-job-required-name', file: 'auto-release-pr.yaml', from: '    name: Create Release PR\n', to: '    name: Release GATE\n', rule: 'f' },
  { id: 'rg-other-job-item-name', file: 'auto-release-pr.yaml', from: '    name: Create Release PR\n', to: '    name: release gate / release review\n', rule: 'f' },
  { id: 'rg-workflow-concurrency', file: RELEASE_GATE_FILE, from: '\npermissions: {}\n', to: '\nconcurrency:\n  group: release-gate\n  cancel-in-progress: false\n\npermissions: {}\n', rule: 'd' },
  { id: 'rg-cancels', file: RELEASE_GATE_FILE, from: '      cancel-in-progress: false', to: '      cancel-in-progress: true', rule: 'd' },
  { id: 'rg-group-per-event', file: RELEASE_GATE_FILE, from: 'group: release-gate-main-pr-${{ matrix.pr }}', to: 'group: release-gate-main-pr-${{ github.event_name }}-${{ matrix.pr }}', rule: 'd' },
  { id: 'rg-sweep-group', file: RELEASE_GATE_FILE, from: '    if: github.event_name == \'schedule\'\n', to: '    if: github.event_name == \'schedule\'\n    concurrency: release-gate-sweep\n', rule: 'd' },
  { id: 'rg-matrix-event-only', file: RELEASE_GATE_FILE, from: "github.event_name == 'schedule' && needs.release-prs.outputs.prs || ", to: '', rule: 'b' },
  { id: 'rg-matrix-fail-fast', file: RELEASE_GATE_FILE, from: '      fail-fast: false\n', to: '      fail-fast: true\n', rule: 'b' },
  { id: 'rg-dispatch-any-ref', file: RELEASE_GATE_FILE, from: " && github.ref == format('refs/heads/{0}', github.event.repository.default_branch))", to: ')', rule: 'c' },
  { id: 'cond-rg-dispatch-any-ref', file: RELEASE_GATE_FILE, from: " && github.ref == format('refs/heads/{0}', github.event.repository.default_branch))", to: ')', cond: true },
  { id: 'cond-rg-dispatch-any-branch', file: RELEASE_GATE_FILE, from: "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)", to: "contains(github.ref, github.event.repository.default_branch)", cond: true },
  { id: 'cond-rg-edited-out-full-marker', file: RELEASE_GATE_FILE, from: "contains(github.event.changes.body.from, 'A38-RELEASE-RECORD:v1')", to: "contains(github.event.changes.body.from, '<!-- A38-RELEASE-RECORD:v1 ')", cond: true },
  { id: 'rg-edited-out-ignored', file: RELEASE_GATE_FILE, from: " || contains(github.event.changes.body.from, 'A38-RELEASE-RECORD:v1')", to: '', rule: 'c' },
  { id: 'rg-recorders-from-file', file: RELEASE_GATE_FILE, from: '          RECORDERS: ${{ vars.A38_RELEASE_RECORDERS }}\n', to: '          RECORDERS: ${{ github.event.repository.default_branch }}\n', rule: 'b' },
  { id: 'cond-rg-sweep-empty', file: RELEASE_GATE_FILE, from: " && needs.release-prs.outputs.prs != '[]'", to: '', cond: true },
  { id: 'cond-rg-sweep-failed', file: RELEASE_GATE_FILE, from: "(needs.release-prs.result == 'success' || needs.release-prs.result == 'skipped')", to: "(needs.release-prs.result != 'cancelled')", cond: true },
  { id: 'cond-rg-not-cancelled', file: RELEASE_GATE_FILE, from: '!cancelled() && ', to: '', cond: true },
  { id: 'rg-sweep-any-event', file: RELEASE_GATE_FILE, from: "    if: github.event_name == 'schedule'\n", to: '    if: true\n', rule: 'c' },
  { id: 'rg-sweep-checks-write', file: RELEASE_GATE_FILE, from: '    permissions:\n      pull-requests: read\n', to: '    permissions:\n      checks: write\n      pull-requests: read\n', rule: 'j' },
  { id: 'rg-cron', file: RELEASE_GATE_FILE, from: "cron: '4,19,34,49 * * * *'", to: "cron: '*/5 * * * *'", rule: 'h' },
  { id: 'rg-no-sweep', file: RELEASE_GATE_FILE, from: "  schedule:\n    - cron: '4,19,34,49 * * * *'\n", to: '', rule: 'c' },
  { id: 'rg-no-queue', file: RELEASE_GATE_FILE, from: '    concurrency:\n      group:', to: '    xconcurrency:\n      group:', rule: 'd' },
  { id: 'rg-workflow-permissions', file: RELEASE_GATE_FILE, from: '\npermissions: {}\n', to: '\npermissions:\n  checks: write\n', rule: 'j' },
  { id: 'rg-job-write-all', file: RELEASE_GATE_FILE, from: '    permissions:\n      checks: write\n', to: '    permissions:\n      actions: write\n      checks: write\n', rule: 'b' },
  { id: 'rg-starts-workflow', file: RELEASE_GATE_FILE, from: '          case "$PR" in', to: '          gh workflow run full-stack-e2e.yml --repo DFXswiss/app\n          case "$PR" in', rule: 'b' },
  { id: 'rg-checkout', file: RELEASE_GATE_FILE, from: '    steps:\n', to: '    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1\n', rule: 'b' },
  { id: 'rg-env-repo', file: RELEASE_GATE_FILE, from: '          E2E_REPO: DFXswiss/app\n', to: '          E2E_REPO: someone/app\n', rule: 'b' },
  { id: 'rg-text-changed', file: RELEASE_GATE_FILE, from: '[ "$head" = "$head_sha" ] || continue', to: 'true', rule: 'i' },
  { id: 'checks-write-elsewhere', file: 'auto-release-pr.yaml', from: 'permissions:\n', to: 'permissions:\n  checks: write\n', rule: 'j' },
  { id: 'checks-write-all-elsewhere', file: 'front-api-dev.yaml', from: 'jobs:\n  build-and-push:\n', to: 'jobs:\n  build-and-push:\n    permissions: write-all\n', rule: 'j' },
  { id: 'no-workflow-permissions', file: 'auto-release-pr.yaml', from: 'permissions:\n', to: 'xpermissions:\n', rule: 'j' },
  { id: 'control-extra-step', file: 'auto-release-pr.yaml', from: '      - name: Open the missing release pull requests\n', to: '      - name: Extra\n        run: echo\n\n      - name: Open the missing release pull requests\n', rule: 'b' },
];

// ---------------------------------------------------------------------------
// A small evaluator of GitHub expressions (literals, property paths, ==, !=,
// !, &&, ||, parentheses, contains, format, fromJSON), to run the job
// conditions and the light group key of the workflow files against events.
// Like GitHub: string comparison and contains ignore case, && and || return
// an operand, '' / 0 / null / false are falsy.

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === "'") {
      let value = '';
      i += 1;
      for (;;) {
        if (i >= text.length) throw new Error('unterminated string');
        if (text[i] === "'" && text[i + 1] === "'") {
          value += "'";
          i += 2;
        } else if (text[i] === "'") {
          i += 1;
          break;
        } else {
          value += text[i];
          i += 1;
        }
      }
      tokens.push({ type: 'string', value });
    } else if (['==', '!=', '&&', '||'].includes(text.slice(i, i + 2))) {
      tokens.push({ type: 'op', value: text.slice(i, i + 2) });
      i += 2;
    } else if ('!(),'.includes(c)) {
      tokens.push({ type: 'op', value: c });
      i += 1;
    } else {
      const m = /^[A-Za-z_][A-Za-z0-9_.*-]*|^[0-9]+/.exec(text.slice(i));
      if (!m) throw new Error(`unexpected '${c}' in ${text}`);
      tokens.push({ type: 'word', value: m[0] });
      i += m[0].length;
    }
  }
  return tokens;
}

function evaluate(text, context) {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (value) => {
    const t = tokens[pos];
    if (value !== undefined && (!t || t.value !== value)) throw new Error(`expected ${value} in ${text}`);
    pos += 1;
    return t;
  };
  const truthy = ghTruthy;
  const equal = ghEqual;
  const resolve = (pathText) => {
    if (pathText === 'true') return true;
    if (pathText === 'false') return false;
    if (pathText === 'null') return null;
    if (/^[0-9]+$/.test(pathText)) return Number(pathText);
    let value = context;
    for (const part of pathText.split('.')) value = value === null || value === undefined ? undefined : value[part];
    return value === undefined ? null : value;
  };
  // Function names are case-insensitive in GitHub expressions.
  const call = (rawName, args) => {
    const name = rawName.toLowerCase();
    if (name === 'contains') {
      const [hay, needle] = args;
      if (Array.isArray(hay)) return hay.some((x) => equal(x, needle));
      return String(hay ?? '').toLowerCase().includes(String(needle ?? '').toLowerCase());
    }
    if (name === 'format') return ghFormat(args[0], args.slice(1));
    if (name === 'fromjson') return JSON.parse(args[0]);
    // job conditions with needs (the release gate): the run is not cancelled
    // (a context may set github.cancelled to evaluate a cancelled run)
    if (name === 'cancelled') return Boolean(context.github?.cancelled);
    if (name === 'always') return true;
    throw new Error(`unknown function ${rawName}`);
  };
  function primary() {
    const t = take();
    if (!t) throw new Error(`unexpected end of ${text}`);
    if (t.type === 'string') return t.value;
    if (t.value === '(') {
      const v = or();
      take(')');
      return v;
    }
    if (t.value === '!') return !truthy(primary());
    if (t.type === 'word' && peek()?.value === '(') {
      take('(');
      const args = [];
      if (peek()?.value !== ')') {
        args.push(or());
        while (peek()?.value === ',') {
          take(',');
          args.push(or());
        }
      }
      take(')');
      return call(t.value, args);
    }
    if (t.type === 'word') return resolve(t.value);
    throw new Error(`unexpected ${t.value} in ${text}`);
  }
  function comparison() {
    let v = primary();
    while (peek()?.value === '==' || peek()?.value === '!=') {
      const op = take().value;
      const r = primary();
      v = op === '==' ? equal(v, r) : !equal(v, r);
    }
    return v;
  }
  function and() {
    let v = comparison();
    while (peek()?.value === '&&') {
      take();
      const r = comparison();
      v = truthy(v) ? r : v;
    }
    return v;
  }
  function or() {
    let v = and();
    while (peek()?.value === '||') {
      take();
      const r = and();
      v = truthy(v) ? v : r;
    }
    return v;
  }
  const result = or();
  if (pos !== tokens.length) throw new Error(`trailing tokens in ${text}`);
  return result;
}

// Interpolate ${{ }} in a string such as a concurrency group.
const interpolate = (text, context) => String(text).replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e) => String(evaluate(e, context) ?? ''));

const REPO = 'DFXswiss/front-api';
const commentEvent = (body, association = 'MEMBER', onPullRequest = true, login = 'alice', type = 'User') => ({
  github: {
    event_name: 'issue_comment',
    repository: REPO,
    event: { issue: onPullRequest ? { number: 5, pull_request: { url: 'x' } } : { number: 5 }, comment: { body, author_association: association, user: { login, type } } },
  },
});
const prEvent = (action, { base = 'develop', head = 'feature-x', repo = REPO, number = 7 } = {}) => ({
  github: {
    event_name: 'pull_request',
    repository: REPO,
    base_ref: base,
    head_ref: head,
    ref_name: `${number}/merge`,
    sha: OTHER,
    event: { action, number, pull_request: { number, base: { ref: base }, head: { ref: head, repo: repo === null ? null : { full_name: repo } } } },
  },
});
const pushEvent = (branch) => ({ github: { event_name: 'push', repository: REPO, ref: `refs/heads/${branch}`, ref_name: branch, head_ref: '', sha: HEAD, event: {} } });
const dispatchEvent = (branch, head) => ({
  github: { event_name: 'workflow_dispatch', repository: REPO, ref: `refs/heads/${branch}`, ref_name: branch, head_ref: '', sha: HEAD, event: {} },
  inputs: { pr: '5', head },
});
const workflowRunEvent = (name, conclusion, headBranch = 'develop', event = 'pull_request') => ({
  github: { event_name: 'workflow_run', repository: REPO, event: { workflow_run: { name, event, conclusion, head_branch: headBranch, head_repository: { full_name: REPO } } } },
});

// [workflow file, job, case name, context, expected truthiness of the job if:]
const CONDITION_CASES = [
  [GATE_FILE, 'gate', 'Review 1 with compact "defects":0 runs', commentEvent(reviewBody())],
  [GATE_FILE, 'gate', 'spaced "defects": 0 is skipped', commentEvent(reviewBody().replace('"defects":0', '"defects": 0')), false],
  [GATE_FILE, 'gate', 'defects 1 is skipped', commentEvent(reviewBody({ defects: 1 })), false],
  [GATE_FILE, 'gate', 'German title runs', commentEvent(reviewBody({ title: 'Erster Review mit Example Model 4.7' }))],
  [GATE_FILE, 'gate', 'second-run title is skipped', commentEvent(reviewBody({ title: 'Second review with Review session 1' })), false],
  [GATE_FILE, 'gate', 'no marker is skipped', commentEvent(reviewBody({ marker: false })), false],
  [GATE_FILE, 'gate', 'a CONTRIBUTOR (private member) runs; the job checks the permission', commentEvent(reviewBody(), 'CONTRIBUTOR')],
  [GATE_FILE, 'gate', 'an author association NONE is skipped', commentEvent(reviewBody(), 'NONE'), false],
  [GATE_FILE, 'gate', 'the platform App dfx-agent[bot] runs', commentEvent(reviewBody(), 'NONE', true, 'dfx-agent[bot]', 'Bot')],
  [GATE_FILE, 'gate', 'another App is skipped', commentEvent(reviewBody(), 'NONE', true, 'other-app[bot]', 'Bot'), false],
  [GATE_FILE, 'gate', 'the platform App with association CONTRIBUTOR runs', commentEvent(reviewBody(), 'CONTRIBUTOR', true, 'dfx-agent[bot]', 'Bot')],
  ['a38-guard.yml', 'guard', 'a review of the platform App with association CONTRIBUTOR runs the guard', commentEvent(reviewBody(), 'CONTRIBUTOR', true, 'dfx-agent[bot]', 'Bot')],
  // a bot with the association CONTRIBUTOR or MEMBER starts neither the gate nor the guard
  ...['github-actions[bot]', 'renovate[bot]', 'dependabot[bot]'].flatMap((login) =>
    ['CONTRIBUTOR', 'MEMBER'].flatMap((association) => [
      [GATE_FILE, 'gate', `${login} with association ${association} is skipped`, commentEvent(reviewBody(), association, true, login, 'Bot'), false],
      ['a38-guard.yml', 'guard', `a review of ${login} with association ${association} is skipped`, commentEvent(reviewBody(), association, true, login, 'Bot'), false],
      ['a38-guard.yml', 'guard', `a local report of ${login} with association ${association} is skipped`, commentEvent('<!-- DFX-LOCAL-CI:v1 -->', association, true, login, 'Bot'), false],
    ]),
  ),
  [GATE_FILE, 'gate', 'a bot with association CONTRIBUTOR is skipped', commentEvent(reviewBody(), 'CONTRIBUTOR', true, 'dependabot[bot]', 'Bot'), false],
  [GATE_FILE, 'gate', 'a FIRST_TIME_CONTRIBUTOR is skipped', commentEvent(reviewBody(), 'FIRST_TIME_CONTRIBUTOR'), false],
  [GATE_FILE, 'gate', 'an issue is skipped', commentEvent(reviewBody(), 'MEMBER', false), false],
  [GATE_FILE, 'gate', 'a plain comment is skipped', commentEvent('looks good'), false],
  [GATE_FILE, 'gate', 'a manual run runs', { github: { event_name: 'workflow_dispatch' }, inputs: { pr: '5' } }],
  ['a38-guard.yml', 'guard', 'a Review 1 comment runs the guard', commentEvent(reviewBody())],
  ['a38-guard.yml', 'guard', 'a local report runs the guard', commentEvent('<!-- DFX-LOCAL-CI:v1 --> report')],
  ['a38-guard.yml', 'guard', "the guard's own comment is skipped", commentEvent('<!-- PR-GUARD:A38:v1 --> hi', 'NONE', true, 'github-actions[bot]', 'Bot'), false],
  ['a38-guard.yml', 'guard', 'a local report of the platform App runs the guard', commentEvent('<!-- DFX-LOCAL-CI:v1 -->', 'NONE', true, 'dfx-agent[bot]', 'Bot')],
  ['a38-guard.yml', 'guard', 'a review marker of another App is skipped', commentEvent(reviewBody(), 'NONE', true, 'other-app[bot]', 'Bot'), false],
  ['a38-guard.yml', 'guard', 'a bot with association CONTRIBUTOR is skipped', commentEvent(reviewBody(), 'CONTRIBUTOR', true, 'dependabot[bot]', 'Bot'), false],
  ['a38-guard.yml', 'guard', 'a plain comment is skipped', commentEvent('thanks'), false],
  ['a38-guard.yml', 'guard', 'a report of a private member (CONTRIBUTOR) runs the guard', commentEvent('<!-- DFX-LOCAL-CI:v1 -->', 'CONTRIBUTOR')],
  ['a38-guard.yml', 'guard', 'an untrusted report is skipped', commentEvent('<!-- DFX-LOCAL-CI:v1 -->', 'NONE'), false],
  ['a38-guard.yml', 'guard', 'the release signal runs', workflowRunEvent('a38 pr event', 'success')],
  ['a38-guard.yml', 'guard', 'a skipped signal is skipped', workflowRunEvent('a38 pr event', 'skipped'), false],
  ['a38-guard.yml', 'guard', 'a cancelled signal is skipped', workflowRunEvent('a38 pr event', 'cancelled'), false],
  ['a38-guard.yml', 'guard', 'a cancelled dispatched light run is skipped', workflowRunEvent('test', 'cancelled', 'feature-x', 'workflow_dispatch'), false],
  ['a38-guard.yml', 'guard', 'a successful dispatched light run is skipped (the guard follows no light run)', workflowRunEvent('test', 'success', 'feature-x', 'workflow_dispatch'), false],
  ['a38-guard.yml', 'guard', 'a signal of a feature head is skipped', workflowRunEvent('a38 pr event', 'success', 'feature-x'), false],
  ['a38-guard.yml', 'guard', 'the sweep runs', { github: { event_name: 'schedule' } }],
  ['test.yml', 'test', 'push to develop runs', pushEvent('develop')],
  ['test.yml', 'test', 'push to a feature branch is skipped', pushEvent('feature-x'), false],
  ['test.yml', 'test', 'dispatch of the head runs', dispatchEvent('feature-x', HEAD)],
  ['test.yml', 'test', 'dispatch of an older head runs (and fails in its first step, never skipped)', dispatchEvent('feature-x', OTHER)],
  ['test.yml', 'test', 'dispatch without head runs (and fails in its first step)', dispatchEvent('feature-x', '')],
  ['test.yml', 'test', 'release pull request develop -> staging runs', prEvent('opened', { base: 'staging', head: 'develop' })],
  ['test.yml', 'test', 'release pull request staging -> main runs', prEvent('synchronize', { base: 'main', head: 'staging' })],
  ['test.yml', 'test', 'feature -> staging is skipped', prEvent('opened', { base: 'staging', head: 'feature-x' }), false],
  ['test.yml', 'test', 'a fork develop -> staging is skipped', prEvent('opened', { base: 'staging', head: 'develop', repo: 'someone/front-api' }), false],
  // GitHub's == ignores case: the job runs, and its first step fails it (case-sensitive bash)
  ['test.yml', 'test', 'head Develop -> staging runs (and fails in its first step)', prEvent('opened', { base: 'staging', head: 'Develop' })],
  ['a38-pr-event.yml', 'event', 'release pull request runs the signal', prEvent('opened', { base: 'staging', head: 'develop' })],
  ['a38-pr-event.yml', 'event', 'feature -> main is skipped', prEvent('opened', { base: 'main', head: 'feature-x' }), false],
  // GitHub's == ignores case: the signal job runs, its first step fails it, and the guard skips a failed signal
  ['a38-pr-event.yml', 'event', 'head Develop -> staging runs (and fails in its first step)', prEvent('opened', { base: 'staging', head: 'Develop' })],
  ['a38-guard.yml', 'guard', 'a failed signal (case-variant head) is skipped', workflowRunEvent('a38 pr event', 'failure', 'Develop'), false],
  // the release gate of main: the release pull request into main, a release
  // record of the accepted posters, a manual run; nothing else
  ...(() => {
    const rec = '<!-- A38-RELEASE-RECORD:v1 {"kind":"release-review","head":"' + HEAD + '","result":"pass"} -->';
    const edited = (body, from) => {
      const e = commentEvent(body);
      e.github.event.action = 'edited';
      e.github.event.changes = { body: { from } };
      return e;
    };
    // the sweep job's result as the gate job sees it (skipped outside the schedule)
    const withNeeds = (context, result = 'skipped', prs = '') => ({ ...context, needs: { 'release-prs': { result, outputs: { prs } } } });
    const dispatch = (ref) => ({ github: { event_name: 'workflow_dispatch', ref, event: { repository: { default_branch: 'develop' } } }, inputs: { pr: '5' } });
    const schedule = { github: { event_name: 'schedule' } };
    const sweepCases = [
      ['the sweep job runs on the schedule', schedule],
      ['the sweep job is skipped on a pull request', prEvent('synchronize', { base: 'main', head: 'staging' }), false],
      ['the sweep job is skipped on a record comment', commentEvent(rec), false],
      ['the sweep job is skipped on a manual run', dispatch('refs/heads/develop'), false],
    ].map(([name, context, expected = true]) => [RELEASE_GATE_FILE, 'release-prs', name, context, expected]);
    const gateCases = [
      ['the sweep judges the listed release pull requests', withNeeds(schedule, 'success', '["5"]')],
      ['the sweep without an open release pull request judges nothing', withNeeds(schedule, 'success', '[]'), false],
      ['a failed sweep list judges nothing', withNeeds(schedule, 'failure', ''), false],
      ['a cancelled run judges nothing', withNeeds({ ...commentEvent(rec), github: { ...commentEvent(rec).github, cancelled: true } }), false],
      ['a manual run from the default branch runs', withNeeds(dispatch('refs/heads/develop'))],
      ['a manual run from a feature branch is skipped (it would run that branch copy of the gate)', withNeeds(dispatch('refs/heads/feature-x')), false],
      ['a manual run from staging is skipped', withNeeds(dispatch('refs/heads/staging')), false],
      ['a manual run from a tag named like the default branch is skipped', withNeeds(dispatch('refs/tags/develop')), false],
      // the release pull request's own run is the verdict job's, never the gate job's
      ['the gate job is skipped on the release pull request', withNeeds(prEvent('synchronize', { base: 'main', head: 'staging' })), false],
    ].map(([name, context, expected = true]) => [RELEASE_GATE_FILE, 'release-gate', name, context, expected]);
    const verdictCases = [
      ['release pull request staging -> main runs the verdict job', prEvent('synchronize', { base: 'main', head: 'staging' })],
      ['feature -> main skips the verdict job (no check run: the required check stays missing)', prEvent('opened', { base: 'main', head: 'feature-x' }), false],
      // GitHub's == ignores case: these run, and the gate step fails them
      // case-sensitively (test/release-gate-main.test.js), never green
      ['head Staging -> main runs the verdict job (and fails in its step)', prEvent('opened', { base: 'main', head: 'Staging' })],
      ['staging -> base Main runs the verdict job (and fails in its step)', prEvent('opened', { base: 'Main', head: 'staging' })],
      ['release pull request develop -> staging skips the verdict job', prEvent('opened', { base: 'staging', head: 'develop' }), false],
      ['a fork staging -> main skips the verdict job', prEvent('opened', { base: 'main', head: 'staging', repo: 'someone/front-api' }), false],
      ['an ordinary pull request into develop skips the verdict job', prEvent('opened'), false],
      ['a release record skips the verdict job', commentEvent(rec), false],
      ['the sweep skips the verdict job', schedule, false],
      ['a manual run skips the verdict job', dispatch('refs/heads/develop'), false],
    ].map(([name, context, expected = true]) => [RELEASE_GATE_FILE, 'release-verdict', name, context, expected]);
    return [...sweepCases, ...gateCases, ...verdictCases, ...[
      ['a pull request into main skips the gate job', prEvent('opened', { base: 'main', head: 'feature-x' }), false],
      ['an ordinary pull request into develop is skipped', prEvent('opened'), false],
      ['a release record of a member runs', commentEvent(rec)],
      // a broken record (which the gate treats as malformed) starts it too
      ['a created comment naming the marker without its syntax runs', commentEvent('<!--A38-RELEASE-RECORD:v1 { -->')],
      ['a release record of a private member (CONTRIBUTOR) runs; the job checks the permission', commentEvent(rec, 'CONTRIBUTOR')],
      // only a human GitHub user (type User) counts: no bot or App, not even the platform App
      ['a release record of the platform App is skipped', commentEvent(rec, 'NONE', true, 'dfx-agent[bot]', 'Bot'), false],
      ['a release record of the platform App with association MEMBER is skipped', commentEvent(rec, 'MEMBER', true, 'dfx-agent[bot]', 'Bot'), false],
      ['a release record of an Organization account is skipped', commentEvent(rec, 'MEMBER', true, 'some-org', 'Organization'), false],
      ['a release record of association NONE is skipped', commentEvent(rec, 'NONE'), false],
      ['a release record of another bot is skipped', commentEvent(rec, 'CONTRIBUTOR', true, 'github-actions[bot]', 'Bot'), false],
      ['a release record on an issue is skipped', commentEvent(rec, 'MEMBER', false), false],
      ['a Review 1 comment is skipped', commentEvent(reviewBody()), false],
      ['a plain comment is skipped', commentEvent('ship it'), false],
      ['a record edited away runs (its old text had the marker)', edited('withdrawn', rec)],
      // the old text needs only the marker name, not the full comment syntax
      ['a marker edited out runs (its old text named A38-RELEASE-RECORD:v1 in another form)', edited('withdrawn', 'A38-RELEASE-RECORD:v1{"kind":"release-review"}')],
      ['a broken marker edited out runs', edited('withdrawn', '<!--A38-RELEASE-RECORD:v1 {} -->')],
      ['an edit of a plain comment is skipped', edited('ship it now', 'ship it'), false],
      ['a push is skipped', pushEvent('main'), false],
    ].map(([name, context, expected = true]) => [RELEASE_GATE_FILE, 'release-gate', name, withNeeds(context), expected])];
  })(),
].map(([file, job, name, context, expected = true]) => ({ file, job, name, context, expected }));

// [case name, context, expected group of test.yml and cancel-light-test.yml]
const GROUP_CASES = [
  ['push to a feature branch', pushEvent('feature-x'), 'light-test-feature-x'],
  ['dispatch on that branch (same group: the push cancels it)', dispatchEvent('feature-x', HEAD), 'light-test-feature-x'],
  ['close of its pull request into develop (same group: the close cancels it)', prEvent('closed', { head: 'feature-x' }), 'light-test-feature-x'],
  ['push to develop', pushEvent('develop'), 'light-test-develop'],
  ['release pull request', prEvent('synchronize', { base: 'staging', head: 'develop', number: 9 }), 'light-test-release-pr:9'],
  ['close of the release pull request (not the develop push group)', prEvent('closed', { base: 'staging', head: 'develop', number: 9 }), 'light-test-release-pr:9'],
  ['close of a fork pull request whose branch is named develop', prEvent('closed', { head: 'develop', repo: 'someone/front-api', number: 11 }), 'light-test-fork-pr:11'],
  ['close of a pull request of a deleted fork', prEvent('closed', { head: 'feature-x', repo: null, number: 12 }), 'light-test-fork-pr:12'],
  ['close of a pull request main -> develop (not the main push group)', prEvent('closed', { base: 'develop', head: 'main', number: 13 }), 'light-test-branch-pr:13'],
  ['close of a pull request staging -> develop (not the staging push group)', prEvent('closed', { base: 'develop', head: 'staging', number: 14 }), 'light-test-branch-pr:14'],
  ['close of a pull request develop -> develop-based branch (not the develop push group)', prEvent('closed', { base: 'feature-base', head: 'develop', number: 15 }), 'light-test-release-pr:15'],
  ['push to main', pushEvent('main'), 'light-test-main'],
  // a branch named like a pull request key keeps its own group (Git forbids ':' in branch names)
  ['push to a branch named release-pr-42', pushEvent('release-pr-42'), ['light-test', 'release-pr-42'].join('-')],
  ['push to a branch named fork-pr-43', pushEvent('fork-pr-43'), ['light-test', 'fork-pr-43'].join('-')],
  ['push to a branch named branch-pr-44', pushEvent('branch-pr-44'), ['light-test', 'branch-pr-44'].join('-')],
  ['release pull request 42 keeps its own group', prEvent('opened', { base: 'staging', head: 'develop', number: 42 }), 'light-test-release-pr:42'],
].map(([name, context, expected]) => ({ name, context, expected }));

function runConditionCases(dir) {
  const failures = [];
  const read = (file) => YAML.parse(fs.readFileSync(path.join(dir, file), 'utf8')) ?? {};
  for (const c of CONDITION_CASES) {
    try {
      const condition = read(c.file).jobs?.[c.job]?.if;
      let runs = condition !== false;
      if (typeof condition === 'string') {
        const value = evaluate(condition, c.context);
        runs = ghTruthy(value);
      }
      if (runs !== c.expected) failures.push(`${c.file}:${c.job} ${c.name}: ${runs ? 'runs' : 'skipped'}, expected ${c.expected ? 'runs' : 'skipped'}`);
    } catch (error) {
      failures.push(`${c.file}:${c.job} ${c.name}: ${error.message}`);
    }
  }
  for (const file of [...LIGHT_FILES, ...Object.keys(CANCELLERS)]) {
    for (const c of GROUP_CASES) {
      try {
        const group = interpolate(groupOf(read(file).concurrency), c.context);
        if (group !== c.expected) failures.push(`${file} group for ${c.name}: ${group}, expected ${c.expected}`);
      } catch (error) {
        failures.push(`${file} group for ${c.name}: ${error.message}`);
      }
    }
  }
  // The first step of the light job, run with its env as GitHub sets it: a
  // dispatch of an older head fails (red, never skipped); the rest passes.
  // [name, context, exit, output of a failure]
  const RACE = /post Review 1 for the new head/;
  const RELEASE_HEAD = /::error::Only the release pull requests develop -> staging and staging -> main run test on pull_request .*case-sensitive/;
  const RELEASE_REPO = /::error::A release pull request comes from DFXswiss\/front-api itself .*case-sensitive/;
  const HEAD_STEP_CASES = [
    ['dispatch of the branch head passes', dispatchEvent('feature-x', HEAD), 0],
    ['dispatch of an older head fails', dispatchEvent('feature-x', OTHER), 1, RACE],
    ['dispatch without head fails', dispatchEvent('feature-x', ''), 1, RACE],
    ['push to develop passes', pushEvent('develop'), 0],
    ['release pull request develop -> staging passes', prEvent('opened', { base: 'staging', head: 'develop' }), 0],
    ['release pull request staging -> main passes', prEvent('synchronize', { base: 'main', head: 'staging' }), 0],
    // the job condition lets these pass (expression == ignores case); bash does not
    ['head Develop -> staging fails', prEvent('opened', { base: 'staging', head: 'Develop' }), 1, RELEASE_HEAD],
    ['develop -> base Staging fails', prEvent('opened', { base: 'Staging', head: 'develop' }), 1, RELEASE_HEAD],
    ['head STAGING -> main fails', prEvent('opened', { base: 'main', head: 'STAGING' }), 1, RELEASE_HEAD],
    ['develop -> main fails', prEvent('opened', { base: 'main', head: 'develop' }), 1, RELEASE_HEAD],
    ['feature -> staging fails', prEvent('opened', { base: 'staging', head: 'feature-x' }), 1, RELEASE_HEAD],
    ['a head repository differing only in case fails', prEvent('opened', { base: 'staging', head: 'develop', repo: 'dfxswiss/front-api' }), 1, RELEASE_REPO],
    ['a fork develop -> staging fails', prEvent('opened', { base: 'staging', head: 'develop', repo: 'someone/front-api' }), 1, RELEASE_REPO],
  ];
  for (const file of LIGHT_FILES) {
    const job = Object.values(read(file).jobs ?? {})[0] ?? {};
    const step = (job.steps ?? [])[0] ?? {};
    for (const [name, context, expected, message] of HEAD_STEP_CASES) {
      try {
        const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, interpolate(v, context)]));
        // as on a runner: GitHub's bash flags, and the variables a runner sets
        const runner = { GITHUB_ACTIONS: 'true', CI: 'true', RUNNER_OS: 'Linux', GITHUB_SHA: String(context.github?.sha ?? ''), GITHUB_EVENT_NAME: String(context.github?.event_name ?? '') };
        const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', String(step.run ?? '')], {
          encoding: 'utf8',
          env: { PATH: process.env.PATH, ...runner, ...env },
        });
        if (result.status !== expected) failures.push(`${file} first step, ${name}: exit ${result.status}, expected ${expected}`);
        if (message && !message.test(result.stdout)) failures.push(`${file} first step, ${name}: output lacks ${message} (${result.stdout.trim()})`);
      } catch (error) {
        failures.push(`${file} first step, ${name}: ${error.message}`);
      }
    }
  }
  // The first step of the event signal, run as on a runner: only the exact
  // release pull requests pass; a case variant fails (no guard run follows).
  const SIGNAL_HEAD = /::error::Only the release pull requests develop -> staging and staging -> main signal the A38 guard .*case-sensitive/;
  const SIGNAL_REPO = /::error::A release pull request comes from DFXswiss\/front-api itself .*case-sensitive/;
  const EVENT_STEP_CASES = [
    ['release pull request develop -> staging passes', prEvent('opened', { base: 'staging', head: 'develop' }), 0],
    ['release pull request staging -> main passes', prEvent('edited', { base: 'main', head: 'staging' }), 0],
    ['head Develop -> staging fails', prEvent('opened', { base: 'staging', head: 'Develop' }), 1, SIGNAL_HEAD],
    ['head STAGING -> main fails', prEvent('opened', { base: 'main', head: 'STAGING' }), 1, SIGNAL_HEAD],
    ['staging -> base Main fails', prEvent('opened', { base: 'Main', head: 'staging' }), 1, SIGNAL_HEAD],
    ['develop -> main fails', prEvent('opened', { base: 'main', head: 'develop' }), 1, SIGNAL_HEAD],
    ['a head repository differing only in case fails', prEvent('opened', { base: 'staging', head: 'develop', repo: 'dfxswiss/front-api' }), 1, SIGNAL_REPO],
  ];
  const eventJob = read('a38-pr-event.yml').jobs?.event ?? {};
  const eventStep = (eventJob.steps ?? [])[0] ?? {};
  for (const [name, context, expected, message] of EVENT_STEP_CASES) {
    try {
      const env = Object.fromEntries(Object.entries(eventStep.env ?? {}).map(([k, v]) => [k, interpolate(v, context)]));
      const runner = { GITHUB_ACTIONS: 'true', CI: 'true', RUNNER_OS: 'Linux', GITHUB_EVENT_NAME: 'pull_request' };
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', String(eventStep.run ?? '')], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, ...runner, ...env },
      });
      if (result.status !== expected) failures.push(`a38-pr-event.yml first step, ${name}: exit ${result.status}, expected ${expected}`);
      if (message && !message.test(result.stdout)) failures.push(`a38-pr-event.yml first step, ${name}: output lacks ${message} (${result.stdout.trim()})`);
    } catch (error) {
      failures.push(`a38-pr-event.yml first step, ${name}: ${error.message}`);
    }
  }
  return failures;
}

// The light workflow of develop before the gate, which branches created before
// it still carry: it has workflow_dispatch without the inputs pr and head, and
// its one job would run on a dispatch (the first part of its condition,
// `github.event_name != 'pull_request'`, is true there) without the head check
// and in an old group, which is why the gate skips it (no dispatch without
// inputs).
function checkBeforeGateFixture(text) {
  const problems = [];
  const workflow = YAML.parse(text) ?? {};
  const triggers = triggersOf(workflow);
  if (!('workflow_dispatch' in triggers)) problems.push('fixture: the light workflow before the gate must have workflow_dispatch');
  const inputs = triggers.workflow_dispatch?.inputs ?? {};
  if (inputs.pr || inputs.head) problems.push('fixture: the light workflow before the gate declares no inputs pr and head');
  const jobs = Object.keys(workflow.jobs ?? {});
  if (JSON.stringify(jobs) !== JSON.stringify(['test'])) problems.push(`fixture: jobs ${JSON.stringify(jobs)} must be exactly ["test"]`);
  if (normalise(workflow.jobs?.test?.if ?? '') !== normalise(BEFORE_GATE_IF) || !BEFORE_GATE_IF.startsWith("github.event_name != 'pull_request' || ")) {
    problems.push('fixture: the job condition must be the one that runs on workflow_dispatch');
  }
  return problems;
}

function applyMutation(source, target, m) {
  fs.cpSync(source, target, { recursive: true });
  if (m.pairs) {
    // several replacements in one file (for example opening and closing a template)
    const p = path.join(target, m.file);
    let text = fs.readFileSync(p, 'utf8');
    for (const [from, to] of m.pairs) {
      if (!text.includes(from)) return `'${from}' is not in ${m.file}`;
      text = text.replace(from, to);
    }
    fs.writeFileSync(p, text);
    return null;
  }
  if (m.both) {
    // the same change in the light workflow and its canceller (their groups stay equal)
    for (const name of [...LIGHT_FILES, ...Object.keys(CANCELLERS)]) {
      const p = path.join(target, name);
      const text = fs.readFileSync(p, 'utf8');
      if (!text.includes(m.from)) return `'${m.from}' is not in ${name}`;
      fs.writeFileSync(p, text.replace(m.from, m.to));
    }
    return null;
  }
  const file = path.join(target, m.file);
  if (m.remove) {
    if (!fs.existsSync(file)) return `${m.file} does not exist`;
    fs.rmSync(file);
    return null;
  }
  if (m.add !== undefined) {
    if (fs.existsSync(file)) return `${m.file} exists already`;
    fs.writeFileSync(file, m.add);
    return null;
  }
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(m.from)) return `'${m.from}' is not in ${m.file}`;
  fs.writeFileSync(file, text.replace(m.from, m.to));
  return null;
}

// One mutation: { row, failure } (failure null when it is caught as it must be).
function runMutation(source, m) {
  if (m.fixture) {
    const text = fs.readFileSync(BEFORE_GATE_FIXTURE, 'utf8');
    if (!text.includes(m.from)) return { failure: `mutation ${m.id} not applied: '${m.from}' is not in the fixture` };
    const caught = checkBeforeGateFixture(text.replace(m.from, m.to));
    return { row: `${m.id}: ${caught[0] ?? 'NOT CAUGHT'}`, failure: caught.length === 0 ? `mutation ${m.id} is not caught by the fixture check` : null };
  }
  const target = fs.mkdtempSync(path.join(os.tmpdir(), `mut-${m.id}-`));
  let out;
  const error = applyMutation(source, target, m);
  if (error) {
    out = { failure: `mutation ${m.id} not applied: ${error}` };
  } else if (m.allowed) {
    // a change the rule must accept: no problem at all
    const problems = check(target);
    out = { row: `${m.id}: ${problems.length === 0 ? 'allowed' : `WRONGLY REFUSED (${problems[0]})`}`, failure: problems.length > 0 ? `allowed change ${m.id} is refused: ${problems.join('; ')}` : null };
  } else if (m.cond) {
    const caught = runConditionCases(target);
    out = { row: `${m.id}: ${caught.length > 0 ? `condition case fails (${caught[0]})` : 'NOT CAUGHT'}`, failure: caught.length === 0 ? `mutation ${m.id} makes no condition or group case fail` : null };
  } else if (m.gate) {
    const caught = runGateCases(target);
    out = { row: `${m.id}: ${caught.length > 0 ? `gate case fails (${caught[0]})` : 'NOT CAUGHT'}`, failure: caught.length === 0 ? `mutation ${m.id} makes no gate case fail` : null };
  } else {
    const problems = check(target);
    const hit = problems.find((p) => p.startsWith(`${m.rule})`));
    out = { row: `${m.id}: ${hit ?? `NOT CAUGHT by rule ${m.rule}`}`, failure: hit ? null : `mutation ${m.id} is not caught by rule ${m.rule} (${problems.join('; ') || 'no problem'})` };
  }
  fs.rmSync(target, { recursive: true, force: true });
  return out;
}

const matrixWorkers = () => Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, 8));

// The matrix, split over one worker process per CPU (each takes every n-th
// mutation); rows and failures in the order of MUTATIONS. Resolves to
// { failures, rows }.
function runMutations(source, workers = matrixWorkers()) {
  const results = new Array(MUTATIONS.length);
  const collect = (failures) => {
    const rows = [];
    MUTATIONS.forEach((m, i) => {
      const r = results[i];
      if (!r) return failures.push(`mutation ${m.id} was not run`);
      if (r.row) rows.push(r.row);
      if (r.failure) failures.push(r.failure);
    });
    return { failures, rows };
  };
  if (workers === 1) {
    MUTATIONS.forEach((m, i) => (results[i] = runMutation(source, m)));
    return Promise.resolve(collect([]));
  }
  const { spawn } = require('child_process');
  const runs = [];
  for (let k = 0; k < workers; k += 1) {
    runs.push(new Promise((resolve) => {
      const child = spawn(process.execPath, [__filename, source], { env: { ...process.env, CI_START_RULE_WORKER: `${k}/${workers}` }, stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ k, code, out }));
    }));
  }
  return Promise.all(runs).then((done) => {
    const failures = [];
    for (const { k, code, out } of done) {
      let part = null;
      try {
        part = JSON.parse(out);
      } catch {
        part = null;
      }
      if (code !== 0 || !Array.isArray(part)) {
        failures.push(`matrix worker ${k}/${workers} ended with exit ${code} and no result`);
        continue;
      }
      for (const [i, r] of part) results[i] = r;
    }
    return collect(failures);
  });
}

module.exports = { check, runGateCases, runMutations, MUTATIONS, GATE_IF, GUARD_IF, LIGHT_IF, LIGHT, CONTROL, DEPLOY, SERIALIZED_CONTROL };

if (require.main === module && process.env.CI_START_RULE_WORKER) {
  // a worker of the matrix: its share of the mutations, as JSON on stdout
  const [k, n] = process.env.CI_START_RULE_WORKER.split('/').map(Number);
  const part = [];
  MUTATIONS.forEach((m, i) => {
    if (i % n === k) part.push([i, runMutation(process.argv[2], m)]);
  });
  process.stdout.write(JSON.stringify(part));
} else if (require.main === module) {
  (async () => {
    const dir = process.argv[2] ?? workflowDir;
    const problems = check(dir).map((p) => `ci_start_rule: ${p}`);
    problems.push(...runGateCases(dir).map((p) => `ci_start_rule: gate case ${p}`));
    problems.push(...runConditionCases(dir).map((p) => `ci_start_rule: condition case ${p}`));
    problems.push(...runExpressionCases().map((p) => `ci_start_rule: expression case ${p}`));
    problems.push(...checkBeforeGateFixture(fs.readFileSync(BEFORE_GATE_FIXTURE, 'utf8')).map((p) => `ci_start_rule: ${p}`));
    if (problems.length === 0 && process.argv[2] === undefined) {
      const { failures, rows } = await runMutations(dir);
      problems.push(...failures.map((p) => `ci_start_rule: ${p}`));
      // one line per row: a row message can contain a newline (a block-scalar condition)
      if (process.env.CI_START_RULE_MATRIX) for (const row of rows) console.log(row.replace(/\n/g, '\\n'));
    }
    if (problems.length > 0) {
      for (const p of problems) console.error(`FAIL: ${p}`);
      process.exit(1);
    }
    console.log('ok front-api ci start rule');
  })();
}
