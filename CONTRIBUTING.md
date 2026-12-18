# Contributing

**Wait-endpoint exception:** API endpoints whose purpose is to wait for an event or status change (including long polling) are exempt from the 100ms response deadline. Their HTTP request may remain open for that wait; it must not be cut off at 100ms or fail review or CI solely because of that duration. This exception applies to the response-deadline rules throughout this document. Every individual wait request must be logged with its actual waiting duration; the response-deadline exception does not remove this documentation duty. All other quality requirements remain applicable. It does not permit forwarding a known endpoint. This is a rule clarification; implementing wait endpoints is separate work.

## Deviating From These Rules

These guidelines are binding. A pull request that knowingly does not meet one of
them must say so **explicitly in its description**, naming the rule it departs
from and the reason. An undeclared deviation is not a discussion point — the
pull request is rejected.

A declared deviation is the reviewer's call: they may accept it or refuse it at
their own discretion. Declaring one is not the same as being granted one.

## Review

Reviewers follow [REVIEW.md](REVIEW.md). A standard review starts with whether
this file was applied fully and correctly.

## Build & Test

Use `npm start` for a one-command local start. It starts a loopback HTTP stub and then this process; setting `BACKEND_URL` uses that upstream HTTP backend without starting the stub. This convenience command does not replace the test suite, which remains the seven bash commands documented below.

This process is a NestJS application in TypeScript. Production code lives in
`src/` (one Nest module per concern) and is compiled to `dist/` with
`npm run build`; `src/main.ts` is the process entry. The test suite runs
against the compiled `dist/`. `npm start` and the test suite need `npm ci`
first (it installs `c8` and `typescript`); `npm start` and the scripts that
need `dist/` build it. Where this file says `server.js` behaviour, it means the
behaviour of the process in `src/`.

The 100% coverage gate applies to all production TypeScript in `src/`. c8 measures the compiled `dist/**/*.js` and reports it against `src/` through the source maps. The `scripts/` directory contains local start helpers and is not copied into the Docker image, so c8 excludes `scripts/**`. The root gate also excludes `packages/**`: packages/core has its own 100% gate on its TypeScript sources (`packages/core/.c8rc.json`, run by `test/core-suite.sh` inside `bash test/test-server.sh`), and it is not copied into the Docker image either. Production code in `src/` must not be excluded, and production code must not be listed in `--exclude`.

The complete c8 exclude list is:

```text
--exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**' --exclude='packages/**'
```

`test/**` also covers the tooling under `test/shadow/` (the shadow comparison
of the database routes, `test/shadow/compare-master-data.js`): like
`scripts/`, it is not copied into the Docker image and is not production code.

The required suite is the GitHub Actions job `test`. It runs `npm ci`, then
`bash test/test-server.sh` (behaviour pins **and** the 100% coverage gate),
`bash test/test-offered-routes.sh` (usage catalog vs the served-path
allowlist), `bash test/test-release-source-branch.sh`,
`bash test/test-release-ancestry.sh` (the cases of
`scripts/release-ancestry.sh` on synthetic histories),
`bash test/test-auto-release-pr.sh`, `bash test/test-a38-guard.sh`, and
`bash test/test-release-environments.sh`.
The job has `timeout-minutes: 3` (see "CI runs" for the chain limits), and
every other job that starts by itself has a limit under 10 minutes, except the all-open sweep of the A38 guard
(45 minutes, set by the pinned guard template; it is no test). This repository's only heavy suite is `db routes pg` (by hand, see "CI start rule"); the full-stack E2E of
the product runs on demand in the public app repository (its CONTRIBUTING.md,
"Tests on demand"), with this repository's head of a branch or a pull request
as override.
Employees are not required to run it locally; those seven commands are the
local equivalent (`npm ci` first if `c8` or `yaml` is missing; `jq` is needed
by the CI start rule test). A pull request runs `test` only after its Review 1
comment; see "CI start rule" below. No label starts a heavy suite; there is no
`ci:full` label.

```bash
bash test/test-server.sh
bash test/test-offered-routes.sh
bash test/test-release-source-branch.sh
bash test/test-release-ancestry.sh
bash test/test-auto-release-pr.sh
bash test/test-a38-guard.sh
bash test/test-release-environments.sh
```

The suite of the shared core package `packages/core` is `test/core-suite.sh`
(build, unit tests with its own 100% coverage gate, architecture check and the
pins of its publish workflow). It runs inside `bash test/test-server.sh` as
that script's last arm `core_package`, so the `test` job and `npm test` run it
with the seven commands above. It is named `core-suite.sh`, not `test-*.sh`,
because it is no command of its own in that list; run it alone with
`bash test/core-suite.sh`.

The light job `test` starts no service (CI start rule), so its
`bash test/test-server.sh` skips `test/db-routes.pg.test.js` (arm
`db_routes_pg`) with a notice, as does every run without `TEST_SQL_HOST`. The
heavy suite `db routes pg` (`.github/workflows/db-routes-pg.yml`, only
`workflow_dispatch`) starts a `postgres:17` service, sets `TEST_SQL_HOST` and
the other `TEST_SQL_*` variables and runs `bash test/test-server.sh`, which
then also runs that test against a real Postgres; start it by hand with
`gh workflow run db-routes-pg.yml --ref <branch>` before a change of the
database routes is merged. For a local run start a throw-away
Postgres, for example
`docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17`, and
set `TEST_SQL_HOST=127.0.0.1 TEST_SQL_PASSWORD=postgres`.

Every production TypeScript file must stay at **100% statement, branch,
function and line coverage**. CI enforces this with `c8 --check-coverage`
(see `.c8rc.json`: `--all --include='dist/**/*.js' --exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**' --exclude='packages/**'`,
and 100 on all four metrics). A result below 100% on any metric turns the
`test` job red. `dist/` is the build output of `src/` (`tsconfig.json`:
`rootDir` `src`, `outDir` `dist`, source maps on), so `--all` plus that
include/exclude pulls every new `*.ts` file in `src/` into the report at 0%
until tests exist. Production code must not be listed in `--exclude`;
`scripts/` remains the documented exception exclude, and `packages/**` is
excluded only because packages/core has its own 100% gate
(`packages/core/.c8rc.json`, all four metrics, enforced by
`test/core-suite.sh`, arm `core_package` of `bash test/test-server.sh`).

### CI start rule

No CI before Review 1. The owner's CI start rule applies to every
workflow of this repository:

1. On a pull request no run that takes a runner starts before a Review 1
   comment for its **current head** exists on that pull request: no light
   check, no control or signal workflow (`a38 pr event`, `dfx pr guard`,
   `Release source branch`, analysis, review bots, notices), nothing
   started by a controller of the platform. This holds for drafts and for
   pull requests that are not drafts. The label `ci` does not lift this gate.
   A new commit voids it until a Review 1 comment names the new head.
   The two exceptions are in item 5.
   The comment runs of the review process are no CI of the change: `dfx pr guard` and `ci after review 1` run for A38 review and local-report comments (see "What still runs before Review 1").
2. After that comment only the light checks start by themselves; a draft
   also needs the label `ci` (GitHub compares label names without case, so
   `CI` is the same label).
3. A heavy suite starts only by hand (`workflow_dispatch` by a person or on a
   person's explicit order). No suite is deleted; each stays runnable by hand.
4. A newer commit cancels everything of the older one at once (the light
   group below). No deploy run in progress is cancelled: `front-api DEV`, `front-api PRD` and `core publish` have no group, so every run goes to its end; `front-api STG` queues in its group `front-api-stg`, where GitHub keeps one waiting run and a newer run (push or dispatch) replaces a still waiting one, and the last run of the group publishes its commit; a dispatch from a ref other than `staging` can replace the waiting push run and then fails its branch check, so the workflow is then run again on `staging`.
   No workflow trigger has a `paths` or `paths-ignore` filter: on a release pull request or a pushed branch, a newer commit that drops every matching change would start no newer run, and the run of the older commit would not be cancelled.
   The cancellers have four limits, each described with the canceller below: (1) a pull request with a merge conflict starts no `pull_request` run, so closing it fires no canceller; (2) a newer commit on `develop` or `staging` that leaves a release pull request conflicted starts no newer run there, so its older runs go on to their end; (3) a skip instruction in a commit message (`[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]`, or the trailer `skip-checks: true`/`skip-checks:true`) skips the cancellers of that commit, in the head commit of a pull request the close canceller too; (4) a branch created before this rule has no canceller and the old group until `develop` is merged into it once.
5. Two exceptions, and no other:
   - The release pull requests `develop` → `staging` and `staging` → `main`,
     opened by the release automation from this repository's own branches.
     By the rules of this repository they get no review comments, so they
     keep their light checks automatically, with no Review 1 comment and no
     label.
   - Second, narrow exception, a fail-closed exception submitted to the owner for confirmation: a non-release pull request into `staging` or `main` runs `Release source branch`, which fails in its first step without checkout (about 10 seconds).
     Such a pull request is not allowed. `Release source branch` is a
     required check of `staging` and `main`; a skipped job would count as
     passed and let it through, and no runner-free way keeps it blocked, so
     the check runs there fail closed. Nothing else runs on it, with one bounded case:
     a head that is a case variant of `develop` or `staging` (for example `Develop` into `staging`) passes the job conditions of `test` and `a38 pr event`, because GitHub compares strings in expressions without case, and the first step of each, a case-sensitive bash check, fails it before any checkout. Such a pull request costs only the seconds of the failing first steps of `test`, `a38 pr event` and `Release source branch`, nothing else: the failed `a38 pr event` run starts no guard run, and no other run follows.

A Review 1 comment for the head is an issue comment on the pull request by
an author with write, maintain or admin permission on this repository, that
holds `<!-- A38-REVIEW:v1 -->`, a first-review title of any reviewer, and in
its JSON `"head":"<40-hex>"` equal to the current head SHA of the pull
request and `"defects":0` (exactly one head value and no other defects
value), and whose JSON is no second run. Every Review 1 comment the A38 guard
counts qualifies, not only those of the platform: the title starts with
`First review with ` or `Erster Review mit ` followed by the reviewer; a local
review run names its reviewer (for example a model name), the platform names
`Review session <ID>`. A second run is a JSON with a lane `conformity-b` or
`logic-b` or the key `blocks_merge` (the guard's second-run fields).

**The gate** is the workflow `ci after review 1`
(`.github/workflows/ci-after-review-1.yml`). It runs from the default branch
on every new issue comment, but its one job takes a runner only for a
comment on a pull request that holds `<!-- A38-REVIEW:v1 -->` and the title
prefix `First review with ` or `Erster Review mit ` (any reviewer) and the
text `"defects":0` (exactly so, without spaces), and whose poster is a human (user type not `Bot`) with the author association `OWNER`, `MEMBER`, `COLLABORATOR` or `CONTRIBUTOR` (the job then checks the write permission) or the platform App `dfx-agent[bot]` (user type `Bot`, any association, no write check); every other comment gives a
skipped job (no runner). `CONTRIBUTOR` is in that list because an organization member with private membership shows as `CONTRIBUTOR`; the association alone never counts, the poster's permission does.
The association never admits a bot: GitHub gives an App or bot account the association `CONTRIBUTOR` once one of its commits is on the default branch (in this repository `dfx-agent[bot]` and `github-actions[bot]` comment with `NONE` today, which can change with any merged bot commit), so every job condition and the gate's comment filter take the association list only for a poster whose user type is not `Bot`, and a bot only by the exact login `dfx-agent[bot]`; `renovate[bot]`, `dependabot[bot]` and `github-actions[bot]` start neither the gate nor the guard, with any association.
Platform App allowlist: a comment of the platform App `dfx-agent[bot]` (user type `Bot`) also counts, in the gate's and the guard's job condition and in the gate's job without the collaborator permission read, because that App authors pull requests and posts their Review 1 and local CI report comments (the guard counts only the author's review comments) and is no collaborator. Any other bot is refused, also one whose association is `CONTRIBUTOR`.
The job checks out
nothing and runs no pull request code: with `gh api` it reads the pull
request and the comment, rejects a second run, and checks that the comment's JSON names the current
head with 0 defects, that the pull request is open, that its head is a branch
of this repository, that its base is `develop` and, on a draft, that it carries the label `ci`.
The gate dispatches only for a pull request into `develop`; for any other base (a stacked pull request into a feature base, or a forbidden one into `staging` or `main`) it logs a notice and dispatches nothing, because the dispatched run's group is its head branch and only the close of a pull request into `develop` uses that group, so the close of any other pull request would not cancel the run.
The gate also refuses a back-merge, a pull request into `develop` whose head is `develop`, `staging` or `main`, compared without case so that `Staging` or `DEVELOP` is refused too, with a notice and no dispatch: the dispatched run would join the push group of that branch (GitHub compares group names without case), and the close of the pull request, keyed `branch-pr:<number>`, would not cancel it. Before it counts the comment it reads the poster's permission (`gh api repos/<repo>/collaborators/<login>/permission`); only `write`, `maintain` or `admin` count, otherwise it logs a notice and dispatches nothing. It decides on the `permission` field of that answer, so a custom repository role on the write base counts and a role named like write on a read base does not.
Then it
starts every light workflow on the head branch with
`gh workflow run <file> --ref <head branch> -f pr=<number> -f head=<head sha>`
(`GITHUB_TOKEN` with `actions: write`; a `workflow_dispatch` from that token
does start runs). A dispatch is never skipped, because a skipped required check counts as passed.
The gate workflow sets `permissions: {}`; its one job has exactly `actions: write`, `contents: read`, `issues: read` and `pull-requests: read`, and its script holds no `${{ }}` expression (every value comes through the step env).
When the branch moved between the gate's check and the dispatch (`inputs.head` is not `github.sha`), the first step of `test`, before any checkout, fails the run: "the branch moved after the gate's check; post Review 1 for the new head".
This costs seconds of a runner only in that race; the newer commit needs its own Review 1 comment.
The failed run starts no further run: the guard does not follow `test` runs (its `workflow_run` names only `a38 pr event`), and no other workflow listens to a light run. The accepted cost of the race is exactly one `test` job that takes a runner for a few seconds (its first step fails before any checkout) and a red `test` check on the newer commit until its own Review 1 comment dispatches the real run.

Where each run takes its workflow file from: the gate (`issue_comment`) and the guard (`issue_comment`, `schedule`, `workflow_run`) always run the file of the default branch. A dispatch runs the file of the ref it names, so the gate's dispatch of `test` runs the `test.yml` of the head branch, and a person starts the gate by hand on the default branch. The canceller runs the file of the event's commit: on `push` the pushed commit, on `pull_request` closed the pull request's commit as for every `pull_request` event. A branch whose files lack the canceller therefore cancels nothing.
A pull request's own changes to workflow files take effect before Review 1: the `push` and `pull_request` runs of a commit use the workflow files of that commit, so a commit that adds or changes a workflow with `push` or `pull_request` triggers can start a run that takes a runner before any Review 1 comment exists.
The claim that a dispatch reaching a moved head fails in its first step holds only while the new tip keeps that first step of `test`: a dispatch runs the workflow file of the branch's new tip, not the one the gate read.
Changes to workflow files (`.github/workflows/`) therefore need the review of a person before they are merged, also when no CI ran on them.
Skip instructions in commit messages (`[skip ci]` and the others listed in the canceller limits below) stop the cancellers; such markers must not be used in this repository.

Before each dispatch the gate reads the light workflow file as the head has
it (`gh api repos/<repo>/contents/.github/workflows/<file>?ref=<head sha>`).
The gate dispatches only a light workflow file whose `workflow_dispatch` declares the inputs `pr` and `head`, always with them; it never dispatches without inputs, because an older light workflow would run without the head check and in an old group that no newer commit cancels.
Any other file (an older one without these inputs, one without `workflow_dispatch`, or no file at the head) is skipped with the notice to take `develop` into the branch once, then post Review 1 for the new head; any other failure to read the file or to dispatch fails the gate run.

Old branches and required checks: a branch created from `develop` before the gate has the old light workflow without these inputs, so the gate skips it and the required check `test` does not run on that branch. Its pull request events use the workflows of the merge with `develop` (no run before Review 1).
For such a branch the owner's order is to take `develop` into it once (a merge of `develop`), then post Review 1 for the new head; after that the gate dispatches as usual.

**How to start CI on a pull request:**

- Post the Review 1 comment for the head. A pull request that is not a draft
  then gets its light checks within seconds.
- The order is binding on a draft: set the label `ci` first, then post the Review 1 comment.
  The label alone starts nothing, and no workflow triggers on `labeled` (it
  would take a runner when the label comes before Review 1); there is no
  schedule that looks for it either. If the order was reversed, a person starts the gate by hand (`gh workflow run ci-after-review-1.yml -f pr=<number>`) or posts the Review 1 comment again.
- A person can run the gate by hand at any time, on the default branch
  (without `--ref`, `gh` dispatches the default branch; a dispatch runs the
  file of the ref it names). It then looks for a Review 1 comment for the
  current head among all comments of the pull request:
  `gh workflow run ci-after-review-1.yml -f pr=<number>`.
- A person can also start a light workflow directly, without the gate:
  `gh workflow run test.yml --ref <head branch> -f pr=<number> -f head=<head sha>`
  (or Actions → `test` → Run workflow with those inputs). Without the
  current head SHA as `head` the job fails in its first step (never skipped).
- A pull request from a fork gets no dispatch (its head branch is not in
  this repository). Its head is never pushed to a branch of this repository
  and never dispatched as it is: that would run the fork's workflows and
  scripts with this repository's rights and secrets. A person with write access takes the change into a branch of this repository by a new commit, only after a review confirms that no `.github/` change and no workflow or script change of the fork is taken over unreviewed.
  That branch gets its own pull request, and its CI follows the gate.

**What still runs before Review 1:** no CI on a pull request into
`develop`; only the comment runs of the review process below. The one CI run is the second, narrow exception of
item 5, a fail-closed exception submitted to the owner for confirmation: a non-release pull request into `staging` or `main` runs `Release source branch`, which fails in its first step without checkout (about 10 seconds; limit 5).
A push to a
feature branch and the close of a pull request start `cancel older test run`, whose only job is skipped
(`if: false`, no runner). Not pull request runs: the push runs on
`develop`, `staging` and `main` (`test` about 1 to 1.5 minutes, limit 3;
`front-api DEV` and `front-api PRD` limit 4, `front-api STG` limit 2;
`Auto Release PR` on `develop` and `staging`, limit 4) and the guard's
schedule sweep of all open pull requests at minutes 17 and 47 of each hour
(limit 45).

Comment runs of the review process: `dfx pr guard` and `ci after review 1` run for A38 review and local-report comments of a human poster with the association `OWNER`, `MEMBER`, `COLLABORATOR` or `CONTRIBUTOR`, or of the platform App `dfx-agent[bot]`, as part of the review process, not as CI of the change. The association does not make a comment count: the gate counts a human poster's Review 1 comment only after the write check (`permission` `admin`, `maintain` or `write`).
The guard runs (limit 3) for a comment of a human poster with the association `OWNER`, `MEMBER`, `COLLABORATOR` or `CONTRIBUTOR`, or of the platform App `dfx-agent[bot]` (user type `Bot`, any association),
that carries `<!-- A38-REVIEW:v1 -->` or the local CI report marker
`<!-- DFX-LOCAL-CI:v1 -->`; such a comment may come before Review 1 (a review
comment with defects, a local report). The gate runs (limit 2) only for a
comment of those posters that carries `<!-- A38-REVIEW:v1 -->`, a first-review
title prefix and the text `"defects":0`; its job counts a human poster's comment only after the write check, and the App's comment without it.
Neither checks out or runs code of
the pull request; every other comment gives a skipped job (no runner).
The guard follows no light run: its `workflow_run` branch runs only for a successful `a38 pr event` run of a release pull request, never for a cancelled, skipped or failed run. `a38 pr event` succeeds only for an exact release pull request: its first step fails a case-variant head such as `Develop` (item 5), so that run starts no guard run.

Each workflow and its decision:

| Workflow | Starts on a pull request | Decision |
|---|---|---|
| `test` (`test.yml`), light | only by the gate (`workflow_dispatch` of the head), and on the release pull requests | no `pull_request` trigger for ordinary pull requests; `pull_request` only into `staging` and `main`, and its job checks the release head; push to `develop`, `staging`, `main`; no `labeled` trigger |
| `ci after review 1` (`ci-after-review-1.yml`), gate | on a Review 1 comment (job skipped for every other comment) | dispatches the light workflows, only for a pull request into `develop` |
| `cancel older test run` (`cancel-light-test.yml`), canceller | on the close of a pull request, and on a push to other branches; its job is always skipped (no runner) | enters the light group so a newer commit or the close cancels the light run (not while a pull request has a merge conflict: GitHub then starts no `pull_request` run; skip instructions and branches created before this rule are further limits, see the canceller) |
| `a38 pr event` (`a38-pr-event.yml`), control | release pull requests only | `pull_request` only into `staging` and `main`, and its job checks the release head; its first step repeats that check case-sensitively and fails a case-variant head (seconds, no checkout, no guard run follows); an ordinary pull request into `develop` gets no run |
| `dfx pr guard` (`a38-guard.yml`), control | comments with a marker it consumes, of a human poster with the association `OWNER`/`MEMBER`/`COLLABORATOR`/`CONTRIBUTOR` or of the platform App `dfx-agent[bot]` (user type `Bot`, any association); the successful event signal of a release pull request | job `if:` skips every other comment and every other `workflow_run`; its job-level concurrency keeps a skipped run out of the queue; the schedule and a dispatch also run it |
| `Release source branch` (`release-source-branch.yml`), control | pull requests into `staging` and `main` only | it is the required check that rejects a non-release pull request into `staging` or `main`; skipped, it would count as passed, so it runs (fail closed) on every pull request there, the second, narrow exception of item 5 (a fail-closed exception submitted to the owner for confirmation); an ordinary pull request into `develop` never starts it |
| `Auto Release PR` (`auto-release-pr.yaml`), control | never (push to `develop`/`staging`, dispatch) | runs on a push to `develop` or `staging` and by hand; no pull request event |
| `front-api DEV` / `STG` / `PRD`, deploy | never (push, dispatch) | runs on a push to its branch and by hand; `DEV` and `PRD` have no group, so every run goes to its end; `STG` queues in its group `front-api-stg`: no run in progress is cancelled, a newer run (push or dispatch) replaces a still waiting run, and the last run of the group publishes its commit; a dispatch from a ref other than `staging` fails its branch check, so the workflow is then run again on `staging` |
| `core publish` (`core-publish.yaml`), deploy | never (push, dispatch) | runs on every push to `main` (no paths filter) and by hand; `build` then `publish`, which publishes the shared core package only when its version is new and refuses every branch except `main`; no group, so every run goes to its end |

Light checks of this repository:

- `test` (`.github/workflows/test.yml`): `npm ci` and the seven bash commands
  above, the unit and pin tests of `server.js` with its c8 coverage gate, no
  service container, database, browser or Docker build. It has a limit of 3
  minutes and takes about 1 to 1.5 minutes.

Heavy suites of this repository: `db routes pg`
(`.github/workflows/db-routes-pg.yml`), the Postgres integration test of the
database routes (`test/db-routes.pg.test.js`), only by hand. The full-stack E2E of the product runs
by hand in the public app repository (its CONTRIBUTING.md, "Tests on
demand"). A new heavy suite is a workflow with `on: workflow_dispatch` (and
`workflow_call` if another manual workflow reuses it) only, with a
branch-keyed group (`concurrency: group: ${{ github.workflow }}-${{ github.ref }}`,
`cancel-in-progress: true`) and a runner-free canceller like
`cancel-light-test.yml` (push and `pull_request` closed, one skipped job,
never a required check name); it is started with
`gh workflow run <file> --ref <branch>` or in Actions → the workflow → Run
workflow.

The workflows follow one pattern. A light workflow triggers on `push` to
exactly `develop`, `staging` and `main`, on `workflow_dispatch` with the
inputs `pr` and `head`, and on `pull_request` with `branches: [staging,
main]` and the types `opened, synchronize, reopened` only (no `labeled`, no
`ready_for_review`). Its job condition is true only for a push to those
branches, for a release pull request (base `staging` with head `develop`, or
base `main` with head `staging`, head repository this repository) and for a
dispatch. Its first step, `Require the dispatched head to be the branch head`,
runs before any checkout and fails a dispatch whose `inputs.head` is not
`github.sha`. That step has exactly the keys `name`, `env` and `run` (no `continue-on-error`, `shell`, `timeout-minutes` or `working-directory`), and neither the job nor the workflow sets `continue-on-error` or `defaults`, so nothing turns its failure into a pass.
On a `pull_request` event the first step repeats the release check of the job condition in bash, which compares case-sensitively: GitHub compares strings in expressions without case, so a head branch `Develop` or a base `Staging` passes the job condition; the step fails the run before any checkout unless base and head are exactly `staging` and `develop` or `main` and `staging` and the head repository is exactly this repository. The first step of `a38 pr event` makes the same check; the cost of such a case variant is stated in item 5.
A light job has no `needs`: a dependency that fails or is skipped would skip it, and a skipped required check counts as passed.
Every job and step condition of every workflow is checked as written, before any normalising: a value with `${{` counts only when it is exactly `${{ … }}`, because a padded or block-scalar template (`"${{ … }} "`, `" ${{ … }}"`, `|` with a template) becomes `format(…)`, which is always true.
The stable control workflow files are pinned as whole files in `test/ci-start-rule.test.js`: `ci-after-review-1.yml`, `cancel-light-test.yml`, `a38-guard.yml`, `a38-pr-event.yml` and `release-source-branch.yml`, each by the SHA-256 of its content with whitespace normalised, so any change to them, also of a comment, needs a visible update of that pin in the same pull request; `test.yml` keeps its structural checks.
The gate step is pinned exactly in `test/ci-start-rule.test.js`: its keys (`name`, `env`, `run`), its env and its whole `run` text (equal to a constant after whitespace is normalised), so no line of the gate script can be added, changed or removed without changing that test; its behaviour is also run against a fake `gh`.
The gate starts runs only with its one pinned dispatch (`gh workflow run` of each file of its single `LIGHT_WORKFLOWS` list in the step env, never reassigned): no other `gh workflow`/`gh run` command, no writing `gh api` call (`-X`, `--method`), no `curl` or `wget`.
A light job uses only the actions pinned exactly (name and commit) in `test/ci-start-rule.test.js`, today `actions/checkout` and `actions/setup-node` at the commits in `test.yml`; every other `uses:`, local and `docker://` ones included, and a reusable workflow at job level are refused, because a remote action can run a `pre:` hook before the fail-closed first step and change its environment through `$GITHUB_ENV` or `$GITHUB_PATH`, or start a container.
The workflow- and job-level `env` of a light job must equal an exactly pinned map in `test/ci-start-rule.test.js` (empty today), names and values, because inherited variables such as `BASH_ENV`, `ENV`, `SHELLOPTS`, `BASHOPTS`, `BASH_FUNC_*` or `PATH` would reach that first step.
No later step of a light job runs after a failed step, by a rule that does not depend on any event. A later step's condition (with `${{ }}` unwrapped, function names in any case) without a status function is allowed, because GitHub reads it as `success() && …`.
With a status function it is allowed only as exactly `success()` or a top-level conjunction that starts with `success() &&` (also `success() && (…)`, and the whole in parentheses); everything else is refused, for example `always()`, `Always()`, `cancelled()` (it runs after a failed first step when the run is then cancelled), `!success()`, `success() || true`, `always() == 1` or `always() && github.ref == 'refs/heads/main'`, except a cleanup step listed exactly in `test/ci-start-rule.test.js` (none today).
A condition that contains `${{` counts only when it is exactly `${{ … }}` with nothing before or after it, not even a space or the trailing newline of a `|` block scalar: GitHub keeps text outside the template, turns the value into `format(…)` without the implicit `success() &&`, and the step runs. Unbalanced parentheses are refused.
After one outer `${{ }}` around the whole condition is removed, a condition that still contains `${{` or `}}` anywhere, also inside a string such as `success() && '${{ always() }}'`, is refused: GitHub's template reader turns such a value into `format(…)`, drops the implicit `success() &&` and runs the step.
Its group is one string
per head branch, a pull request into a base other than `develop` keyed by its number (`release-pr:<number>`: the release pull requests, and any other pull request into `staging`, `main` or a feature base, which the gate never dispatches) and a fork pull
request by its number (so a fork branch named like a branch of this
repository never cancels its runs). A pull request whose head is `develop`, `staging` or `main` is keyed by its number as well (`branch-pr:<number>`), so its close never cancels the push run of that branch.
The pull request keys (`release-pr:<number>`, `fork-pr:<number>`, `branch-pr:<number>`) use `:`, which Git forbids in branch names, so no branch shares a group with a pull request.
GitHub compares concurrency group names without case: branches whose names differ only in case share one light group and cancel each other's runs, so no two branch names may differ only in case, and no branch may be a case variant of `develop`, `staging` or `main` (for example `Develop`), whose runs would share the group of that long-lived branch.
Exception: a pull request that GitHub reports as conflicting starts no `pull_request` run, so closing it does not fire the canceller; its light run is then cancelled only by a push to its branch or by a newer dispatch of `test` on that branch (both use the branch's group).
Exception for release pull requests: GitHub starts no `pull_request` run while a pull request has a merge conflict, so when a newer commit on `develop` or `staging` leaves a release pull request conflicted, no `synchronize` run joins its groups (`test` in `release-pr:<number>`, `a38 pr event` and `Release source branch` per pull request); the older runs go on to their end, and their check runs stay on the old head, where they count for nothing on the new one. The release pull request gets its runs again once the conflict is resolved.
Exception for skip instructions: a commit message with `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]` or `[actions skip]`, or the trailer `skip-checks: true` or `skip-checks:true`, skips the `push` and `pull_request` workflow runs of that commit (GitHub docs, "Skipping workflow runs"). In a pushed commit it skips that push's canceller, so the light run of the older commit is not cancelled; in the head commit of a pull request it also skips the pull request's `pull_request` runs, the close canceller included, so closing such a pull request cancels nothing. Such instructions must not be used in this repository.
Exception for branches created before this rule: their own commits carry the old `test.yml`, whose group is `test-<pull request number or ref>`, and no canceller, until `develop` is merged into the branch once. A run started there by hand runs in that old group, which neither the light group nor the canceller enters, so until that merge a newer commit or the close cancels no such run (the gate dispatches nothing for such a branch).
The group:
`light-test-${{ github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository && format('fork-pr:{0}', github.event.pull_request.number) || github.base_ref != 'develop' && format('release-pr:{0}', github.event.pull_request.number) || contains(fromJSON('["develop","staging","main"]'), github.head_ref) && format('branch-pr:{0}', github.event.pull_request.number)) || github.head_ref || github.ref_name }}`
with `cancel-in-progress: true`. Its canceller (`cancel-light-test.yml`)
runs on `push` with `branches-ignore: [develop, staging, main]` and on `pull_request` with `types: [closed]`, so a newer commit and the close of a pull request both cancel its light run (within the two conflict limits above, and the limits for skip instructions and for branches created before this rule); it has exactly
the same group with `cancel-in-progress: true` and one job skipped by
`if: false`, whose name is no required check name (a skipped required check
counts as passed). A new light workflow is added to the gate's
`LIGHT_WORKFLOWS`, gets its own canceller and is listed in
`test/ci-start-rule.test.js`.

Fail closed on the race: when the gate's dispatch reaches a branch that moved
after its check, `test` on the newer commit is red (its first step fails),
never skipped, so it never counts as passed. That commit gets its own Review 1
comment, whose dispatch gives the real run. A branch created before the gate
gets no dispatch (its old light workflow has neither the inputs nor this step); take `develop` into it once.

`test/ci-start-rule.test.js` (arm `ci_start_rule` of
`test/test-a38-guard.sh`) parses every workflow with a YAML parser and fails
when any job can take a runner on a pull-request-related event
(`pull_request*`, `issue_comment`, `workflow_run`, `check_run`,
`check_suite`, `status`, `merge_group`) of an ordinary pull request without
the gate: every such job must be the exact gate job, the exact guard marker
condition, release-pull-request-only (the exact release condition; `Release
source branch` is the listed fail-closed exception) or skipped. It pins the
gate condition, its triggers and permissions, its dispatch command and head
check, its list of light workflows, the light job condition with the
dispatch head check, the light trigger set, the light and canceller groups
(equal), that no job other than the owner of a required check carries a
required check name, the control steps and actions, the deploy and
serialized control groups, and the earlier rules (no service, container,
Docker, browser or workflow start outside the gate and the deploy notice; no
schedule or `workflow_run` outside control; no label other than `ci`). It
pins the complete trigger set of every workflow in an allowlist (push
branches, pull request bases and types, crons, `workflow_run` sources, input
names); an unlisted workflow may start only by hand, and no workflow may use
`status`, `check_suite`, `check_run`, `merge_group`, `pull_request_target` or
`pull_request_review`. It pins that the gate has no concurrency group (a
skipped run of an ordinary comment must never replace a waiting gate run).
It evaluates the job conditions of the gate, the guard, `test` and
`a38 pr event` against sample events (for example a review comment with the
spaced `"defects": 0` gives a skipped gate job), and the light group of
`test.yml` and its canceller (a push, a dispatch and the close of the pull
request of one branch share one group; a release pull request and a fork
pull request have their own). It pins the whole `run` text of the first step of `test` (equal to a constant after whitespace is normalised) and the job's `runs-on`, and runs that step as GitHub does, `bash --noprofile --norc -eo pipefail`, with `GITHUB_ACTIONS`, `GITHUB_SHA` and `RUNNER_OS` set as on a runner (a dispatch of an older or no head fails, a dispatch of
the branch head, a push and a release pull request pass, and a pull request whose base, head or head repository differs from a release pull request, also only in case, fails). It also runs the gate's shell against a fake `gh` (among the cases a private member with write permission, a poster with read or triage, the platform App, and a failed permission read), checks the fixture of the light workflow before the gate, and proves every
rule with a mutation matrix: each mutation alone, on a copy of the
workflows, must fail the check or a gate case
(`CI_START_RULE_MATRIX=1 node test/ci-start-rule.test.js` prints it). A new
workflow is added to one of its lists in the same pull request.

#### Default CI budget

All automatic CI triggered by one push to a branch or one pull request update must use **at most 10 runner-minutes in
total**. Sum the running time of all jobs across workflows, including parallel jobs and automatic follow-ups. Queue
time does not count.

Choose automatic checks by the risk of the change, the value of early feedback and the runner time they cost.
Prioritize fast checks that catch consequential failures and avoid duplicate work. Move all work beyond the budget to
manually triggered workflows. Required checks remain required even when run manually.

### CI runs

Every workflow runs on GitHub-hosted runners (`ubuntu-latest`, and
`ubuntu-24.04-arm` for the image builds); there is no self-hosted runner.
Every run that a pull request, a comment or a push starts
ends within ten minutes, together with the runs it starts and the waiting in
concurrency groups. Each job has a `timeout-minutes` that keeps it there:

- A Review 1 comment starts the gate (2) and through it `test` (3): 5
  minutes. The guard runs beside them on the same comment (3), and may
  queue behind the guard run of the same pull request (3): 6 minutes. A
  finished `test` run starts no guard run (the owner's lean-CI rule): the
  sweep at minutes 17 and 47 of each hour picks it up. Only
  the scheduled or dispatched sweep of all open pull requests has 45.
- A release pull request starts `test` (3), `Release source branch` (5) and
  the event signal `a38 pr event` (1), whose completion starts the guard on
  `workflow_run` (3), which may queue behind the guard run of the same head
  (3): 7 minutes.
- A push to `staging` starts `test` (3; a newer push to the same branch
  cancels the older run), `front-api STG` (2, may queue: 2 + 2) and `Auto
  Release PR`.
- `test` and its canceller share one group per head branch (or release pull
  request); `a38 pr event` and `Release source branch` have one group per
  workflow and pull request; all with `cancel-in-progress: true`: a newer
  commit cancels every run of the older one, and the run of the head is
  never cancelled, except while a pull request has a merge conflict: GitHub then starts no `pull_request` run, so the older runs of a conflicted release pull request go on to their end (see the canceller limits above). The deploy workflows and `Auto Release PR` cancel no run in progress: a group with `cancel-in-progress: false` holds one running and one waiting run, and a newer run replaces a still waiting one. The guard likewise never cancels a run in progress; a newer run replaces a waiting run of the same key, and the newest run decides.
- The guard's queue key is the head SHA of the `a38 pr event` run on `workflow_run` (release pull requests only), else the pull request number of the comment or of the dispatch input `pr`, else the run ID; the sweep has a queue of its own. The guard does not read `workflow_run.pull_requests`: GitHub fills that list with the open pull requests whose head branch matches the run's branch, whatever the event, so a dispatched light run of an open pull request of this repository names that pull request there too; the guard follows no light run.
- `Release source branch` 5; `front-api DEV` and `front-api PRD` 4 (no
  queue); `Auto Release PR` 4 (may queue: 4 + 4); the canceller 1 (always
  skipped).
- A push to `main` (or a dispatch) starts `core publish`: `build` (4) then
  `publish` (4), 8 minutes, no queue.
- After a published image, the image jobs notify the deployment environment
  by `repository_dispatch`. That starts a run in another repository, outside
  this repository and outside these chains.

Required checks: `test` on `develop`; on `staging` and `main` `test` (the
run of the release pull request's head) and `Release source branch`. All of
them are light or control checks; the CI start rule made no required check
optional. Check runs belong to a commit, not to a pull request: before its
Review 1 comment an ordinary pull request starts no `test` run itself, but its
head commit may already show a `test` check, for example a run on another
branch or pull request with the same commit, and GitHub's required check may
then show it green.
Such a check does not count for the review or the merge: only a `test` run on that head dispatched by the gate `ci after review 1` or started by a person for that head counts (REVIEW.md, item 2).
The release pull requests
are opened with `GITHUB_TOKEN` as drafts, so their `pull_request` runs are
created and held for approval: only a person clicks "Approve workflows to
run" (the guard approves no held run of a head in this repository). Once
approved, `test` runs on the release head (draft or not, no label needed).
The guard's lifecycle does not act on pull requests into `staging` and
`main` (`a38.exclude` in `.github/pr-guard.json`), so nothing leaves draft
by itself and marking it Ready starts no run. The order is: a person
approves the held runs; a real `success` run of `test` on the head is
awaited, the pull request is marked Ready and merged under the merge
conditions below (`staging` → `main` only by a person).

A slow job is made faster, not given a higher limit. Each pushed branch has
a `test` group of its own (never one per commit): a newer push to the same
branch cancels the older run, and one commit that reaches `develop` and
`main` runs once per branch. Arm `ci_workflows` pins the exact limit of every
job and these groups.

The job that runs pull request code (`test`) reads no secret, gets a
read-only token (`contents: read`) and checks out without persisted
credentials; `Release source branch` also has a read-only token, reads no
secret and checks out without persisted credentials. Two workflows have a
write token on comment events, both from the default branch and neither
checks out or runs pull request code: the A38 guard (`a38-guard.yml`), with
the write scopes its guide requires, a trusted action pinned to a reviewed
commit, on `workflow_run` of the permissionless event signal
`a38-pr-event.yml` (GitHub restricts `pull_request_target` on public
repositories) and on `issue_comment`; and the gate
(`ci-after-review-1.yml`), with `actions: write` only, to dispatch the light
workflows.

Every action from outside this repository is pinned to a full commit SHA.
Third-party actions carry their tag as a comment; the guard is pinned to its
reviewed commit of `DFXswiss/agent`. Arm `ci_workflows` of
`test/test-a38-guard.sh` pins these rules, the pull request chain sums and the two queue sums.

## Git & PRs

- Branch from `develop`. Never commit directly to `develop`, `staging` or
  `main`.
- Feature branch names are short and unique. An 8-character work prefix plus a
  topic is fine. `feat/` and `fix/` prefixes are not required.
- Commit subjects: imperative mood, no trailing period.
- Commits must be GitHub-verified (signed with the author's GitHub-mapped
  identity). Do not rewrite already-pushed commits to re-sign.
- Open feature pull requests as drafts against `develop`.
- Squash-and-merge when merging to `develop` — the squash keeps only the PR
  title.
- Release PRs (`develop` → `staging` and `staging` → `main`) are created
  automatically by `.github/workflows/auto-release-pr.yaml` — never open them
  manually. They are merged with a merge commit, never squashed or rebased.
- CI rejects a pull request into `staging` unless its head is this
  repository's `develop` branch, and one into `main` unless its head is this
  repository's `staging` branch (check name `Release source branch`). The
  check also rejects forks even if the branch has the expected name, and a
  release into `main` whose `staging` head carries a non-merge commit that is
  neither on `main` nor on `develop`.
- The same check runs `scripts/release-ancestry.sh` on both release pull
  requests: head and base must have exactly one merge base, and a release into
  `main` fails when `main` has a commit outside the `staging` head that is no
  release merge of `staging`. GitHub judges a pull request against one merge
  base; with two (for example after `staging` was recreated from `main` while
  releases still went `develop` -> `main`) it may report a conflict for content
  that merges cleanly (DFXswiss/app#1854). GitHub starts no `pull_request`
  run while it reports a pull request as conflicting, so in that state the
  check has no run (a missing required check blocks the merge; it does not
  pass). The signal then is `auto-release-pr.yaml`: it runs the same script
  on every push to `develop` or `staging`, before it handles a pair, and its
  run fails loudly when the script does not hold. The
  repair the script prints is a merge commit built locally (`git merge
  origin/main` on a branch of `staging`, merged into `staging` through a pull
  request), because a pull request between the two branches on GitHub shows
  the same false conflict.
- Merging into `staging` publishes the `stg` image tag; merging into `main`
  publishes the production image tag, and that merge is a human decision.
  Publishing that tag is not the production rollout, which needs two valid
  approvals from whitelisted keys (Development and release workflow,
  Production rollout).
- Every job that reads a secret other than `GITHUB_TOKEN` names its GitHub
  environment (`production`, `staging` or `development`) and starts with a
  `Check publish branch` step that refuses every ref except that environment's
  branch. The publishing secrets live only in those environments once an admin
  has applied the GitHub settings listed in README.md (Release environments);
  until then they are repository secrets that any job can read.
- Every push to `main` also runs `core-publish.yaml`, which publishes the
  shared core package `@dfx.swiss/api-core` to npmjs once per version (a
  version already on npmjs is skipped): raise its version in the pull request
  that changes `packages/core` (packages/core/README.md, Versioning).

## Local CI report (A38)

Pull requests in this repository follow the A38 process.
The process is pinned at commit 3528240c62d72e8f50f8ec5ddda0c4d213f0f04a.
The standard is [docs/a38.md](https://github.com/DFXswiss/agent/blob/3528240c62d72e8f50f8ec5ddda0c4d213f0f04a/docs/a38.md).
The guard guide is [docs/a38-guard.md](https://github.com/DFXswiss/agent/blob/3528240c62d72e8f50f8ec5ddda0c4d213f0f04a/docs/a38-guard.md).
The configuration is `.github/a38.json` and `.github/pr-guard.json`.
This page is a pointer to that process, not a copy of it.
The guard workflow leaves draft after the review record is valid and the required checks are green.
A draft that a person sets stays draft until a person marks the pull request Ready or a first-run review comment posted after that draft names the current head.

- A pull request lands complete or it does not land. Findings raised in review
  on your own pull request are fixed in that pull request — never deferred to a
  follow-up unless the reviewer grants that in writing on the pull request.
- A defect in code a pull request touches is reported with the same evidence
  whether the change introduced it or it was already there. Fixing versus
  deferring a pre-existing bug is a separate reviewer grant.

## PR description form

The visible summary is an EN/DE block, at most four sentences per language. The
rest goes in `<details>`. Labels stand alone on their line; leave a blank line
between the languages; leave a blank line after `</summary>` so GitHub renders
Markdown inside the details. The same rule in the one line the pull request
text checks read:

Visible summary: at most four sentences of English, then at most four sentences of German, labeled `EN:` / `DE:` on their own lines.

```
EN:
English text

DE:
Deutscher Text

<details>
<summary>Details</summary>

Full explanation.

</details>
```

This is a public repository: English in commit messages, code comments, and the
details body. The `DE:` block is the German summary only.

## PR Completeness

When applicable, every pull request must include:

1. **Environment / image / workflow updates** when boot or the image is
   affected (`BACKEND_URL`, `SQL_*`, `FRONT_API_DB_*`, `CACHE_*`, `UPSTREAM_*`,
   `REQUEST_TIMEOUT_MS`, `FRONT_API_EXIT_AFTER_BOOT`, `PORT`, `BIND`,
   Dockerfile, `.github/workflows`).
2. **A pin** in `test/test-server.sh` (`server.js` behaviour),
   `test/test-release-source-branch.sh` (the release source gate),
   `test/test-release-ancestry.sh` (`scripts/release-ancestry.sh`),
   `test/test-auto-release-pr.sh` (the automatic release pull requests),
   `test/test-a38-guard.sh` (the A38 guard workflow and its
   manifest), and/or `test/test-release-environments.sh` (the image
   workflows and publishing secrets bound to environments and branches) for
   every behaviour the pull request changes.
3. **Swagger allowlist** update when the set of paths this process answers
   itself changes (`isServedPath`, `isLocallyFilledPath`, `CACHE_PREFIXES`).
4. **`offered-routes.json`** update for every path this process answers
   itself: a `usedIn` pointer (public consumer repo + file, or
   `unidentified: true` with a note) and an `e2e` pointer
   (frontend-inclusive E2E in a public repo + file, or `unidentified: true`
   with a note). CI checks the catalog is complete and the fields are
   present. CI does **not** run foreign E2E suites — reviewers do, per
   [REVIEW.md](REVIEW.md). The E2E need not live on that other repository's
   default branch: a pointer is `repo` + `path` (default branch), `repo` +
   `branch` + `path` (a branch of that repository) or `repo` +
   `pullRequest` + `path` (the head of that pull request, also when its head
   branch lives in a fork); `branch` and `pullRequest` exclude each other,
   and `test/offered-routes.test.js` refuses any other form. An `unidentified` row is catalog-complete for CI and is
   **not** a grant to change that path. Private repositories are not named.
5. **A note in the PR body** when the outward behaviour of this layer changes
   (cache, 503 bodies, `x-front-api`, which paths are answered here versus
   forwarded). Do not name private repositories. Do not name unknown routes.
   Public consumer paths belong in `offered-routes.json`.
6. **Feature configuration** updates when a feature switch is added or
   removed or its selection changes (`FEATURE_ENV`, `src/feature/features.ts`,
   `config/features/`, the Dockerfile lines that copy them), with a pin in
   `test/features.test.js` (arm `feature_config` of `test/test-server.sh`).
   Switching an existing switch on or off is not such a change: it is the
   one-line pull request of "Switch changes" (Development and release
   workflow) and needs no pin.
7. **A pin** in `test/core-suite.sh` for every change of the shared core
   package (`packages/core`), its architecture check or its publish workflow.

Missing any applicable item = changes requested.

## Before Merge

- Remove merge markers, commented-out code, and stale comments.
- Resolve TODO comments if possible.
- No `console.log` on the production path. `console.error` and boot logs are
  allowed (this process logs with `console.error`; the Nest logger prints
  only its own errors and warnings).
- Code comments in English.

## General Principles

- **Clarity over cleverness** — readable code beats short but obscure
  expressions.
- **Consistency** — same patterns everywhere.
- **Minimal changes** — do not rebuild what already works.
- **No over-engineering** — do not add layers this process does not need.

## This process

- This process answers a **fixed listed set** (`offered-routes.json`,
  `isServedPath`). A listed route is **finished here** from local state
  (version, fresh GET/HEAD cache, optional Postgres). It is
  **forbidden** to document a route here and then forward that request to
  `BACKEND_URL`.
- A listed client request must **never wait** on `BACKEND_URL`. A cache miss
  or missing database row is `503` `not served`
  immediately. Background refresh may ping `BACKEND_URL` off the request path
  and must not delay the response. GET/HEAD `/` is local `302` `Location: swagger`
  and is not a JSON cache root.
- Listed GET/HEAD paths are exact `/`, `/version`, each `CACHE_PREFIXES`
  entry itself, and `/v1/statistic/status` (derived from the cached list
  root). A nested path under a listed prefix
  (`path.startsWith(p + '/')`) is listed only if it is known from the swagger
  snapshot (a `get` operation in a successfully loaded snapshot, templates such
  as `{id}` excluded); otherwise forwarded to `BACKEND_URL`. This process only
  answers what it can actually fill (`isLocallyFilledPath`); there is no
  forwarding list.
- A GET/HEAD on a listed path is listed only without a non-empty `Authorization` and
  without a query string. An `Authorization` header that is empty or holds
  only whitespace counts as absent (decided by the owner: the app's SDK sends an
  empty header for visitors without a session); a non-empty `Authorization`
  still makes the request unlisted. With a non-empty `Authorization` or a
  query string it is unlisted and forwarded to
  `BACKEND_URL` like every other unlisted request, with no 100ms rule. A listed
  request still never reads a cache entry for another query or another caller.
  This forwarding of listed paths with a non-empty `Authorization` or a query string
  (introduced in #25) is a **temporary owner exception**, not the target rule:
  its reversal is tracked, and the target is that every customer endpoint,
  including authenticated and filtered calls, is answered from local state
  ([docs/target.md](docs/target.md)). Until then it stays binding as written
  here and in [REVIEW.md](REVIEW.md) item 12. The exception is the single
  generic check in `isKnownLocalRequest`; do not add further forwarding
  conditions for listed paths (other headers, methods, or per-route
  forwarding), and do not cite it as precedent for forwarding a listed route.
- HEAD on a listed path is listed. It follows the same local body rules as GET
  and sends an empty response body.
- While the switch `walletLoginMetrics` is on, `POST` and `OPTIONS` of exactly
  `/v1/telemetry/wallet-login` (no query string, with or without
  `Authorization`) are listed: a record of
  [docs/wallet-login-metrics.md](docs/wallet-login-metrics.md), checked and
  logged locally, never forwarded. It is part of `isKnownLocalRequest`; while
  the switch is off the path is unlisted.
- Unlisted requests (everything for which `isKnownLocalRequest` is false)
  are forwarded to `BACKEND_URL`. Those routes are **not** endpoints of this process; they belong to the upstream HTTP backend.
  Forwarding an unknown route does not make it a listed route. Unknown routes are **never named**
  in this repository: they are only the complement of the listed allowlist.
  Forwarded requests have **no** 100ms rule. Do not attach the 100ms budget
  to the forward path.
- The swagger snapshot is an **allowlist** of paths this process serves, not a
  denylist. It is read in the background only to find listed nested paths to
  pre-fill; this process no longer serves it. When the upstream exposes no
  swagger snapshot, no nested path is listed and all of them are forwarded.
- Never serve an expired cache body.
- Every **known** HTTP response from this process must complete within
  **100ms**. That bound is technical and always enforced, not a target. The
  process must cut a known request so the client never waits longer (`503`
  `response deadline exceeded`) and must emit an `ERROR` log. It is
  **forbidden** to add code on a known route that cannot finish in that
  budget: forwarding to the backend, unbounded awaits, blocking work,
  uncapped outbound waits, sleeps, or any other path that would let a ping
  of a known route exceed 100ms. `REQUEST_TIMEOUT_MS` may only lower
  background outbound waits for cache/swagger refresh, never raise them
  above 100ms. Do not attach that budget to forwarded unknown requests.
- Do not expose internals in responses (SQL credentials, backend hosts, or
  other secrets).
- Database routes (`src/db-read/`, README.md Database routes) keep the
  100ms rule by never touching the database on the request path: a request
  reads only the body of the last background read, which is at most
  `CACHE_TTL_MS` old, or gets `503` `not served` at once. Reads run only in
  the background timer, one pass at a time; there is no read on a miss, no
  await on the request path and no fallback to the upstream cache or to
  `BACKEND_URL`. Every connection is capped (acquire 90 ms,
  `statement_timeout` 90 ms, at most 4 connections), and the boot never
  waits on the database. The entities are read-only declarations on the base
  classes of `@dfx.swiss/api-core`: no `synchronize`, no migrations, no writes;
  a read selects exactly the columns its mapper reads and keeps the
  upstream's query shape (no order of its own), and the body is the mapper's
  output serialized compactly like the upstream's. A new database route
  needs the same: a core mapper, an equal answer in the shadow comparison
  (`test/shadow/compare-master-data.js`), and a pin in
  `test/db-routes.test.js`.

## Naming & code style

- camelCase, American English, methods are verbs, positive boolean names.
- Always `===`. Use `??`, not `||`. Guard clauses and early returns. Split
  nested ternaries into named intermediates.
- Trailing commas in multi-line literals.
- No magic booleans. Connection settings, secrets and runtime settings come
  from environment variables, not hardcoded values. Feature switches live in
  the versioned files under `config/features/` and are read only through
  `isFeatureEnabled` (Development and release workflow).

## Public repository hygiene

Never name private or internal repositories, internal hostnames, or
infrastructure internals in code, comments, docs, commit messages, PR titles,
PR bodies, or PR comments. Phrase generically ("the deployment environment",
"the infrastructure config"). Functional workflow values such as `runs-on`
labels are allowed; descriptive hostnames are not.

## Testing

Pin tests live under `test/`. A failure mode is tested at the lowest layer that
can express it (here: the Node helper and/or grep pins, not a production HTTP
round-trip). A behaviour change without a new or updated pin is incomplete even
if CI is green.

There is no production code in this repository that may ship below 100%
coverage. The coverage gate is the CI job, not a review courtesy.

`test/routing-matrix.test.js` (arm `routing_matrix` of `test/test-server.sh`)
crosses every `offered-routes.json` path, an unsupported nested path under every
prefix row, the method, `Authorization` (absent, empty, whitespace, set), the query string
and the swagger snapshot, once with every feature off and once with the switch
`walletLoginMetrics` on through a test fixture (never through the position of an
environment file). For each row it asserts `isKnownLocalRequest` and the
real round-trip: a local answer without a backend call, or exactly one forward.
`isKnownLocalRequest` is the one predicate that decides local versus forwarded;
prefix membership or a cache entry alone never makes a request local. A change
to which requests are answered here updates the expected rule in that file in
the same pull request.

A new `test/test-*.sh` is added to `test.yml`, the npm `test` script, the
`.github/a38.json` command and the command list under Build & Test (arm
`suite_wiring` of `test/test-a38-guard.sh`). Every arm in a script's
`# Arms:` header is the last word of its line and labels at least one `fail`
in that script (arm `arms_asserted`).

There is no **known** HTTP response this process may take longer than 100ms
to finish. Known/listed routes are never forwarded. Unknown/unlisted requests
are forwarded and are not in that budget. Nested paths under a listed prefix
are listed only if known from the swagger snapshot; otherwise forwarded. HEAD
on listed paths is listed; a listed path with a non-empty `Authorization` or
a query string is not (an empty or whitespace-only `Authorization` counts as
absent).
`test/test-server.sh` pins `MAX_RESPONSE_MS = 100`, the inbound deadline on
known routes, that known routes are not forwarded, that unknown routes are
forwarded and belong to the upstream HTTP backend, the `ERROR` log, and the
background outbound cap. The Node suite
rejects any **known-route** helper round-trip over 100ms. A miss is a red
`test` job, not a review note.

Every path this process answers itself also needs **frontend E2E** coverage:
a real UI flow that hits that function, listed in `offered-routes.json`.
Those tests usually live in the consumer repository (for example
`DFXswiss/app` `e2e-stack/specs/buy.spec.ts`). This repository's CI
enforces the catalog, not the foreign suite. A mocked API intercept that
never reaches this process is not E2E of this layer. Nobody, neither a
reviewer nor an AI agent, merges a change to an offered function until that
E2E exists (on the default branch, a named branch or the head of a named pull
request of the named public repo).

`test/features.test.js` (arm `feature_config` of `test/test-server.sh`) pins
the versioned feature configuration: one file per environment, exactly the
keys of `FEATURES` with boolean values, `stg.json` equal to `prd.json` (the
raw files compared in every key and value, each differing switch named, no
allowlist; Feature configuration, Staging equals Production), the
refusal of an unknown `FEATURE_ENV`, every feature off while it is unset, and
the accessor. These checks hold whatever the current values are. Tests do not
copy the value of a switch per environment (no value pins); where a value must
be guarded, review guards it ("Switch changes", Development and release
workflow).

`test/db-routes.test.js` (arm `db_routes` of `test/test-server.sh`) pins the
database routes in both positions of the feature `dbMasterData` and of
`FRONT_API_DB_ROUTES` (with and without the route, unknown entries, no
`SQL_HOST`), the answer before the first read, after it, after a failed or
slow read and after `CACHE_TTL_MS`, a database that is down since boot, and
that a route outside the list keeps the cache behaviour.
`test/db-routes.pg.test.js` (arm `db_routes_pg`) runs the reads as a
read-only role against a real Postgres.

## Development and release workflow

This repository applies the rule "DFX – Verbindlicher Entwicklungs- und
Freigabeworkflow" (DFX binding development and release workflow) of the DFX
team rule set. Its binding core applies here as written below; where this
repository cannot meet a point today, the deviations after the list name it.

- Development, deployment and feature activation are separate steps.
- Branch flow: feature branch → `develop` → `staging` → `main`. `develop`
  deploys Develop (DEV) only, `staging` deploys Staging (STG) only, and `main`
  is the branch of Production.
- Deployments to Develop and Staging are automatic today: no manual step and
  no approval between a merge and the rollout to the environment of that
  branch. Planned: a two-key gate for all environments, Develop and Staging
  included (decided by the owner on 2026-12-12). Production is rolled out only
  after two valid approvals from whitelisted keys (decided by the owner on
  2026-12-14); a merge into `main` is not the production rollout (Production
  rollout, below).
- The release pull requests `develop` → `staging` and `staging` → `main` are
  opened only by the repository's release automation, never by hand and never
  by an AI agent, also not through the API.
- Every new feature is defined explicitly in the versioned feature
  configuration of the repository (Feature configuration, below), for every
  environment: on in Develop, off in Staging and Production. A missing entry is
  not allowed. Staging and Production always carry the same feature
  configuration, without exception (Feature configuration, Staging equals
  Production).
- A feature is safe to merge and deploy while it is off, in frontend, backend,
  API and background processes. Existing behaviour does not change
  unintentionally. A feature that is off is off everywhere: its entry points
  refuse, its jobs, observers, alerts, mails and logs are off, and nothing
  calls its client. Tests cover both positions of the switch.
- Activating or deactivating an existing feature is a pull request of its own
  that changes only the line of that switch in each environment file the step
  needs, and nothing else ("Switch changes", below): no code, bug fixes,
  refactorings, tests, documents or unrelated configuration. Configuration
  changes go through GitHub and need a merge. An AI agent prepares such a pull request only after an
  explicit order of a person; it never decides on an activation or a
  deactivation itself.
- A person or an AI agent may merge a pull request into `develop`, and the
  release pull request from `develop` into `staging`. An AI agent merges once
  every condition is met on the current head of that pull request: the
  reviews the A38 process requires for that pull request (the Review 1 and
  Review 2 comments) name exactly that head and report no blocking finding,
  the local CI report is there where the A38 process requires one, every
  required check is green (red, error, cancelled, skipped or absent is not
  green), the pull request is out of draft and GitHub reports it mergeable
  without a conflict, every commit is signed and GitHub-verified, and no
  review comment is left unanswered. It merges with one explicit merge at
  exactly that head, never through auto-merge, and never approves its own
  pull request. If a condition cannot be met, it does not merge and reports
  what is missing. A person may merge into `develop` and `staging` under the
  same conditions.
- An AI agent never merges into `main`, the production branch of this
  repository. Merging into `main` publishes the production image tag; that
  merge is a human decision, and it is not the production rollout.
- The AI agent develops and tests a feature locally, merges its pull request
  into `develop` (feature on) and tests it on Develop. After passing tests it
  merges the release pull request from `develop` into `staging` (feature off),
  tests on Staging that the
  feature is really off and has no unintended effect, runs regression tests of
  the existing functions, and then reports to a person that the change is
  ready for Production. The steps up to Staging run on its own within its
  existing permissions.
- An activation follows the same path: a person orders it explicitly, the AI
  agent opens the isolated pull request with the configuration change for
  Staging and Production, merges it into `develop` (no new function test
  there, the feature is already on and tested) and then the release pull
  request into `staging`, tests the activated function and runs regression tests on Staging, and
  reports that the activation is ready for Production.
- After a failed test an AI agent neither moves on to the next release stage
  nor reports the change or the activation as ready for Production; on errors
  it gives no release recommendation.
- Only a person merges into `main`; a feature is on in Production only once
  that commit is rolled out after the two approvals.
- Emergency exception: switching a process or a feature off at runtime without
  a pull request (an operational kill switch that can only switch off), and
  later back to the value of its file, is an explicit exception to this rule
  for emergencies. Whoever uses it must follow up with a configuration pull
  request. Switching a feature on beyond the value of its file is never
  possible without a pull request; a runtime override may only switch further
  off.
- Still open in the rule: technical enforcement through GitHub permissions and
  CI checks, and the test procedure for a deactivation.

### Feature configuration

This repository follows the DFX feature configuration model of the DFX team
rule set:

- **Files.** `config/features/dev.json`, `config/features/stg.json` and
  `config/features/prd.json`, one per environment, plus
  `config/features/loc.json` for local runs and `config/features/test.json`
  for test harnesses (E2E stacks such as DFXswiss/app `e2e-stack`; every feature on, never deployed, outside
  the Staging-equals-Production comparison). They hold only non-secret boolean
  switches. Connection settings and secrets stay environment variables
  (README.md).
- **Key set.** `FEATURES` in `src/feature/features.ts` is the one list of
  feature names. Every file has exactly those keys and only boolean values.
  The files are JSON read at run time, so a test and a boot check take the
  place of a compile check:
  `test/features.test.js` (arm `feature_config` of `test/test-server.sh`) fails
  on a missing or extra key, a non-boolean value, an unknown environment name,
  a `stg.json` that differs from `prd.json`, and a `test.json` that does not
  switch every feature on; `loc.json` is checked for its
  keys but not compared. When `FEATURE_ENV` is set, the boot refuses the
  selected file if it has a missing or extra key or a non-boolean value.
- **Selection.** The process selects its environment once, at boot, from
  `FEATURE_ENV` (`loc`, `dev`, `stg`, `prd` or `test`). A set value that is not one of
  them stops the boot; there is no permissive fallback. While `FEATURE_ENV` is
  unset or empty, the process selects the all-off configuration, and the boot logs one
  line (`feature config: FEATURE_ENV unset, every feature off`). A
  deployment that sets no `FEATURE_ENV` keeps every feature off, so it runs
  as before the features existed. The switches are listed in
  `src/feature/features.ts`. The all-off selection does not read any file;
  it stays all off whatever `config/features/` holds.
- **Accessor.** Code reads a switch only through `isFeatureEnabled(name)`
  of `FeatureService` (`src/feature/feature.service.ts`), never a file
  directly. An unknown name throws.
- **New features.** A new feature is `true` in `dev.json` and `test.json` and
  `false` in `stg.json` and `prd.json`, with tests for both positions.
- **Runtime overrides.** One may be added only if it can switch a feature
  off and never on. The one override is `FRONT_API_DB_ROUTES` (README.md,
  Database routes): it names which database routes of `dbMasterData` are
  answered from the database. It can only narrow what the feature allows,
  and it is the operational kill switch of the emergency exception: removing
  a path from it (recreating the container with the new value, no code
  deploy) switches that route back to the cache. While `dbMasterData` is off
  it switches nothing on.
- **Staging equals Production.** Decided by the owner on 2026-12-14, verbatim: "die
  Feature Schalter müssen zwischen PRD und STG immer identsich sein, wenn es
  nicht identisch ist, ist es ein bug! bitte sicherstellen dass das als Regel
  definiert und korrekt umgesetzt ist" (the feature switches of PRD and STG
  must always be identical; a difference is a bug). There is no exception: no
  allowlist, no test exception, no second file, no override that switches a
  feature on and no environment variable that sets a feature switch (apart
  from the emergency off-switch of Development and release workflow,
  Emergency exception, which can only switch off and stays as written; its
  follow-up configuration pull request changes `stg.json` and `prd.json`
  together).
  Interpretation (by the session that implemented the rule; the owner may
  correct it): the rule applies to the versioned files at every commit of
  every branch, so `stg.json` equals `prd.json` in every switch, key set and
  value. An activation or deactivation pull request therefore changes the line
  of that switch in `stg.json` and in `prd.json` together, and the only
  difference left is one in time: for the versioned files between the
  deployment of `staging` and the merge into `main`, for the running
  Production until its rollout (Production rollout, below), and for an
  emergency switch-off until its follow-up configuration pull request. A
  difference between `stg.json` and `prd.json` themselves is a bug and is
  fixed in a pull request of its own: because Production is live, the fix
  normally sets the Staging value to the Production value; where that would
  switch a feature on or off that no person ordered, or where the Production
  value is the mistaken one, a person decides which value is right.
  Enforced by `test/features.test.js` (arm `feature_config` of
  `test/test-server.sh`, job `test` of `.github/workflows/test.yml`): it
  compares the parsed `config/features/stg.json` and
  `config/features/prd.json` as a whole, every key of either file and every
  value, and fails with the name and both values of each differing switch.

The features are `dbMasterData`: `GET`/`HEAD /v1/country` and
`/v1/language` from the database (README.md, Database routes), and
`walletLoginMetrics`: `POST`/`OPTIONS /v1/telemetry/wallet-login` answered here
(docs/wallet-login-metrics.md). The list is `FEATURES` in
`src/feature/features.ts`; their values per environment are in `config/features/`.
`WALLET_API_URL` and `SQL_HOST` are connection settings: they say where the
wallet upstream and the Postgres database are, and the `503` of the wallet
paths without a valid `WALLET_API_URL` follows from the missing connection.
Without `SQL_HOST` no route is answered from the database, also while
`dbMasterData` is on. They stay environment variables.

Deviations of today's state from the model and the rule:

- No deployment sets `FEATURE_ENV` yet, so every deployment runs with every
  feature off. Setting `FEATURE_ENV` per deployment (`dev` for Develop, `stg`
  for Staging, `prd` for Production) is follow-up work in the deployment
  environment, outside this repository. Until then a feature that is on in
  `dev.json` is not on in Develop. Recommendation: once every deployment sets
  it, make an unset `FEATURE_ENV` stop the boot as well.
- In effect `WALLET_API_URL`, `SQL_HOST` and `FRONT_API_DB_ROUTES` still
  decide per environment whether the wallet paths and the database routes
  answer (the last two only within `dbMasterData`), and they can change
  without a pull request; their values per environment are not in this
  repository. They are not turned into feature switches, because that would
  need those values and could change behaviour in a running deployment.
  Which nested GET paths under a listed prefix this process answers itself
  follows the upstream's swagger snapshot, outside this repository.

### External providers: mocks on Develop and Staging

Decided by the owner on 2026-12-14, verbatim, in two statements: "[...]
Externe Anbieter wie Banken und Mails müssen mittels Mocks abgedeckt werden, so
dass man alles vollständig simulieren kann." and "[...] Das sollte klar als
Regel definiert sein, dass es auf Staging und Develop mit Mocks abgedeckt wird.
Alles, was wir mit Tests abdecken können, wird mit Tests abgedeckt. Externe
Anbieter wie Banken, die werden mit Mocks abgedeckt." (first statement:
external providers such as banks and mail must be covered by mocks, so that
everything can be simulated completely; second statement: it should be defined
clearly as a rule that it is covered with mocks on Staging and Develop;
whatever can be covered by tests is covered by tests; external providers such
as banks are covered with mocks). The test-suite part
of this rule stands in the public app repository (DFXswiss/app,
CONTRIBUTING.md, "What 100 % means").

- On Staging and Develop, external providers are covered by mocks, so that
  everything can be simulated completely.
- Whatever can be covered by tests is covered by tests.

Interpretation (by the session that wrote this rule; the owner may correct it):

- **Upstreams of the same environment.** The upstream HTTP backend
  (`BACKEND_URL`, the DFX API), the wallet upstream (`WALLET_API_URL`) and the
  Postgres database (`SQL_*`) of a deployment are internal services of the same
  environment, not external providers: where this process uses one of them on
  Develop or Staging, it is that environment's instance, never a mock of it and
  never another environment's. The external providers behind those services,
  such as banks, exchanges, mail, KYC, screening and chains, must be covered by
  those services under the same rule.
- **External providers of this process.** An outbound integration of this
  process that is not such an upstream of the same environment is an external
  provider. On Develop and Staging it must be covered by a mock or a
  simulator, so that every flow can be simulated completely, and no listed
  route, forwarded path or background refresh may be off there because an
  external provider is absent.
- **Tests.** In the test suites, too, every external provider is replaced by a
  mock (the test-suite rule named above); this repository's suites also
  replace the upstreams with loopback HTTP backends and fake Postgres pools. A
  simulator counts as a mock. "The provider is switched off in the test
  environment" is not a mock; a disabled provider leaves the function
  untested.
- **No real effect outside Production.** A non-production host (Develop,
  Staging, a local run or a test) must never reach a real external provider
  with real effect, and never a mainnet. Production must never reach a mock or
  a simulator.
- **Test networks and sandboxes.** Whether a public test network or a
  provider's sandbox counts as a simulator or as a real provider is not decided
  here; the owner decides that.
- **Staging equals Production.** A feature switch never differs between
  `stg.json` and `prd.json` for want of a provider (Feature configuration,
  Staging equals Production): a provider that is absent on Develop or Staging
  is covered by its mock or simulator, never by a switch that differs; Staging
  must reach the mock where Production reaches the real provider.

This process has no external provider of its own today: `server.js` reaches
only `BACKEND_URL`, `WALLET_API_URL` and Postgres. Deviations of today's state
from this rule (their fixes are follow-up work in the deployment environment,
outside this repository, unless an entry names a change here):

- A Develop or Staging deployment that leaves `WALLET_API_URL` (or gives it no
  valid URL) or `SQL_HOST` unset where Production's is set answers `503` on
  the paths of that upstream (`/v1/wallet` and the paths under it;
  `/v1/country` and `/v1/language` on a cache miss), so those paths cannot be
  simulated there, against the owner's aim that everything can be simulated
  completely (decision above). The values per deployment are not in this
  repository, so it cannot show whether a Develop or Staging deployment does
  so.
- Nothing in the code checks that `BACKEND_URL`, `WALLET_API_URL` and
  `SQL_HOST` of a Develop or Staging deployment name that environment's
  services and not another environment's, and while no deployment sets
  `FEATURE_ENV` the process does not know its environment. Recommendation: a
  check of the upstreams per environment in the deployment configuration; a
  check at boot,
  once every deployment sets `FEATURE_ENV`, must not bring host names into this
  repository (Public repository hygiene).

### Switch changes

This applies to every per-environment on/off value of this repository: the
feature switches in `config/features/` and any comparable per-environment
switch added later.

- **One line.** Switching a feature on or off in an environment is a change
  of exactly one line of code: the line of that switch for that environment
  in its versioned configuration file (`config/features/<env>.json`). That
  line is the single source of the value there.
- **Nothing else.** Nothing else changes with it: no test, fixture, contract,
  snapshot or document.
- **Several environments.** Switching the same feature in several
  environments together is one such line per environment and nothing more.
  An activation or deactivation in Staging and Production changes the line of
  that switch in `stg.json` and in `prd.json` together, because the two files
  stay equal. The explicit order of a person, the isolation of the pull
  request, the emergency exception and the equality of `stg.json` and
  `prd.json` stay as written above.
- **`test.json` is no switch file.** `config/features/test.json` is the switch
  set of test harnesses and switches every feature on by definition; it is
  never switched in a one-line pull request. A new feature adds its `true`
  line there together with its key. "Every feature on in `test.json`" is a
  structural rule, not a position of an environment.
- **Mechanism tests, no value pins.** Tests check the mechanism of the
  switches, never the shipped value of a real switch. They check structural
  rules that hold whatever the values are: every key in every file, boolean
  values, an unknown environment refused, and dependencies between files such
  as `stg.json` equal to `prd.json` and every feature on in `test.json`.
  Where a value must be guarded, review
  guards it, not a copy in a test. A test that needs a switch in a given
  position sets it itself (for example with fixture files) or reads the value
  from the configuration file; it does not assert the position of an
  environment.
- **No position statements.** Documents, README.md, comments and examples
  name the switch and point to `config/features/`; they do not state which
  environment has it on or off. Describing what a switch does, and what each
  of its positions does, is fine. A rule that a document describes the
  current state does not require updating the position of a switch.
- **A bigger diff is a bug.** A pull request that needs more than these lines
  for a switch change shows a bug (a value pin, a position statement or a
  value copied elsewhere), which is fixed in a pull request of its own, not in
  the switch pull request.

### Branches and environments

Every pull request targets `develop`. The release path is `develop` -> `staging` -> `main`: a push to `develop` deploys DEV and a push to `staging` deploys STG; a push to `main` only publishes the image `:latest`, and PRD is rolled out only after two valid approvals from whitelisted keys (see Production rollout below). `.github/workflows/auto-release-pr.yaml` runs after every push to `develop` or `staging` (and by hand) and opens the release pull requests `develop` -> `staging` and `staging` -> `main` whenever the head has commits the base lacks and no such pull request is open; nobody opens a release pull request by hand. The check `Release source branch` fails a pull request into `staging` whose head is not this repository's `develop` and one into `main` whose head is not this repository's `staging`. Release pull requests are merged with a merge commit. An AI agent may merge into `develop` and, under the conditions of this file, the release pull request `develop` -> `staging`; only a person merges `staging` -> `main`.

| Environment | Branch | Feature configuration |
|---|---|---|
| Develop (DEV) | `develop`, after a merge of a feature pull request | `FEATURE_ENV=dev` |
| Staging (STG) | `staging`, after a merge of the release pull request from `develop` | `FEATURE_ENV=stg` (equal to `prd.json`) |
| Production | `main` (image `:latest`), rolled out only after two valid approvals from whitelisted keys | `FEATURE_ENV=prd` |

Each push to one of these branches publishes the image of its environment
only (`develop` → `:beta`, `staging` → `:stg`, `main` → `:latest`, each
with the git SHA) and notifies the deployment environment, with no manual
step in between. For Develop and Staging that is the whole release today
(planned: a two-key gate for all environments); for Production it is not
(see Production rollout below). Host names of the environments follow
`<env>-<service>.<zone>`, never `<env>.<service>.<zone>`; this repository
names no host.

Deviations of today's state from this flow, outside this repository's files:

- The workflows run only while GitHub Actions are enabled for this repository.
  While they are disabled, no check runs, so no pull request meets the merge
  conditions above, no release pull request is opened, and no image tag is
  published, so no test on Develop or Staging is possible.
- Each image workflow notifies the deployment environment only while
  `DISPATCH_TOKEN` and `DISPATCH_REPO` are set; otherwise it ends green with a
  warning. A published tag therefore does not show that an environment runs
  it, and `/version` reports a fixed `commit` value, not the build. A test on
  Develop or Staging counts as passed for a commit only with proof that the
  environment ran that commit.
- The image workflows can also be started by hand (`workflow_dispatch`); only
  `front-api STG` checks its branch. A manual run of `front-api DEV` or
  `front-api PRD` publishes its tag from any branch without a merge, and no
  workflow prevents a direct push to `staging` or `main`. Who may push, run a
  workflow by hand or merge into `staging` and `main`, and whether the
  source-branch check of Git & PRs blocks a merge, depend on GitHub settings
  of the repository (rulesets and required checks), which are not in its
  files. The check `Release source branch` blocks a merge only while it is a
  required check of `staging` and `main`.
- The deployment environment sets no `FEATURE_ENV` yet (Feature configuration,
  above).

### Production rollout

Production is rolled out only after exactly two valid approvals from
whitelisted keys (decided by the owner on 2026-12-14). Nothing requires the
two approvals to come from two different devices or two different persons. A
merge into `main` by a person is not the production rollout.

Today Develop and Staging deploy automatically from `develop` and `staging`,
without an approval. Planned: Develop and Staging also need two key
approvals; a two-key gate for all environments is designed and built in a
task of its own (decided by the owner on 2026-12-12).

- `front-api PRD` (`.github/workflows/front-api-prd.yaml`) only publishes the
  image `:latest` with the git SHA. Publishing `:latest` is no production
  rollout, and neither the published tag nor the notice to the deployment
  environment may roll Production out.
- A pull agent on the production host that follows `:latest` would roll out
  without the two approvals, so such an agent must not be armed there.
- Open point: no tool for the two approvals exists yet. Without both
  approvals, Production of this service is not rolled out. Until the tool
  exists, it is rolled out only by hand, after the two approvals.
