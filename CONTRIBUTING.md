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
local equivalent (`npm ci` first if `c8` is missing). Draft pull requests
still run `test`. This repository does not skip CI on drafts and has no
`ci:full` label.
Employees are not required to run it locally; those six commands are the
local equivalent (`npm ci` first if `c8` or `yaml` is missing). A draft pull
request without the label `ci` does not run `test`; see "CI start rule"
below. No label starts a heavy suite; there is no `ci:full` label.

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

The owner's CI start rule of 2026-12-10 applies to every workflow of this
repository:

1. A draft pull request without the label `ci` starts no CI job: no build,
   lint, test or analysis takes a runner. A run whose jobs are all skipped by
   their job-level `if:` is allowed.
2. The label `ci` (draft or not) starts only the light checks. No label ever
   starts a heavy suite.
3. A pull request that is not a draft, also a release pull request
   `develop` → `staging` or `staging` → `main`, starts only the light checks.
   Leaving draft (ready for review) starts nothing at all: the light
   workflow does not trigger on `ready_for_review`.
4. A heavy suite never starts by itself (push, pull request, label, ready for
   review, `workflow_run`, schedule, the A38 guard or a platform controller).
   It starts only by hand: `workflow_dispatch` by a person or on a person's
   explicit order. No suite is deleted; each stays runnable by hand.
5. A new commit cancels the CI of the older commit at once: every
   pull-request CI workflow has one concurrency group per pull request with
   `cancel-in-progress: true`, and a newer push to `develop`, `staging` or
   `main` cancels the older run of that branch. The deploy workflows
   (`front-api DEV`, `front-api STG`, `front-api PRD`, `core publish`) are
   never cancelled: `front-api STG` queues in its group `front-api-stg`
   (`cancel-in-progress: false`), DEV, PRD and `core publish` have no group. The control
   workflows `dfx pr guard` and `Auto Release PR` are serialized by design
   (`cancel-in-progress: false`).

Light checks of this repository (they start by themselves under points 2
and 3, and on a push to `develop`, `staging` and `main`):

- `test` (`.github/workflows/test.yml`): `npm ci` and the six bash commands
  above, the unit and pin tests of `server.js` with its c8 coverage gate, no
  service container, database, browser or Docker build. It has a limit of 3
  minutes and takes about 1 to 1.5 minutes.

Heavy suites of this repository: `db routes pg`
(`.github/workflows/db-routes-pg.yml`), the Postgres integration test of the
database routes (`test/db-routes.pg.test.js`), only by hand. The full-stack E2E of the product runs
by hand in the public app repository (its CONTRIBUTING.md, "Tests on
demand"). A new heavy suite is a workflow with `on: workflow_dispatch` (and
`workflow_call` if another manual workflow reuses it) only, with
`concurrency: group: ${{ github.workflow }}-${{ github.ref }}` and
`cancel-in-progress: true`; it is started with
`gh workflow run <file> --ref <branch>` or in Actions → the workflow → Run
workflow. `test` can also be started that way
(`gh workflow run test.yml --ref <branch>`).

Control workflows build and test nothing and keep running by themselves:
`a38 pr event`, `dfx pr guard`, `Release source branch` and `Auto Release PR`.
Deploy workflows: `front-api DEV`, `front-api STG`, `front-api PRD` and
`core publish` (the core package to npmjs on a push to `main` that changes
`packages/core`; no group, never cancelled).

How a pull request gets its checks: a draft runs nothing until Review 1 is
done and a person or agent sets the label `ci`; then `test` runs, the guard
sees the review record and the green required check and leaves draft, and
the pull request stays Ready, because leaving draft starts no new run. The
light workflow has no `ready_for_review` trigger on purpose, by the shared
CI start rule of the five repositories: leaving draft must not start CI (the
light checks of a draft come from the label `ci`), and where a guard acts
with an App token, a run started by its Ready would make it return a
pull request of a Triage or fork author to draft and set it Ready again once
green, without end. In this repository the guard acts with `GITHUB_TOKEN`
(`a38-guard.yml`), whose Ready starts no run at all. A commit pushed to a
draft without `ci` gives only another skipped run; only the label `ci` gives
a draft its real run. A person
who marks a draft without `ci` Ready gets no run: the newest `test` run of
the head stays the skipped draft run. The guard holds a Ready set by hand
when the author has write access or a collaborator with write access marked
it Ready, even while CI is not green; only a conflict or a review problem
sends such a pull request back to draft. It then stays Ready on the skipped
run, which GitHub counts as passing. Before it is merged, someone sets the
label `ci` (or pushes a commit while it is not a draft) to get a real
`success` run of `test` on the head; a pull request held Ready whose newest
`test` check is skipped is not merged (REVIEW.md item 2). A
release pull request is opened as a draft by the release automation with
`GITHUB_TOKEN`. Its `pull_request` runs (`test`, `a38 pr event`, `Release
source branch`) are created and held for approval ("Action required"); only
a person approves them (the guard approves no held run of a head in this
repository). Once approved, `test` ends `skipped` while the release pull
request is a draft without `ci`. That run is newer than the push run of the
head branch on the same commit, so it is the `test` check that counts, and
the skip is no evidence (REVIEW.md item 2). The guard's lifecycle does not
act on pull requests into `staging` and `main` (they are under
`a38.exclude` in `.github/pr-guard.json`): no automatic Ready and no write
hold; a release pull request stays as it was left. The order is: a person
approves the held runs; then the label `ci` is set, a real `success` run of
`test` on the head is awaited, the pull request is marked Ready (which
starts no run) and merged under the merge conditions below (`staging` →
`main` only by a person).

The workflows follow one pattern. A light workflow triggers on
`pull_request` with the types `opened, synchronize, reopened, labeled` only
(never `ready_for_review`), on `push` to its long-lived branches and on
`workflow_dispatch`; its group is
`${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}`;
and every job has the gate
`if: github.event_name != 'pull_request' || !github.event.pull_request.draft || contains(github.event.pull_request.labels.*.name, 'ci')`.
GitHub compares these names without case, so `CI` and `ci` are the same
label. Every `labeled` event, of any label, re-runs the light checks of a
pull request that is not a draft or carries `ci` (allowed by point 3); it
never skips them there. This matters because a required check counts only
the newest check suite of a workflow on a commit, and a job skipped by `if:`
reports success: a skipped suite would hide an older red run of the same
head. A skipped run arises only on a draft without `ci`; a draft cannot be
merged, and the guard does not leave draft on a skipped run by itself. A
pull request marked Ready by hand under the write hold can keep the skipped
run as its newest `test` check; GitHub counts it as passing, so it is no
evidence, and such a pull request gets the label `ci` (or a new commit
pushed while it is not a draft) and a real `success` run before it is
merged.
`test/ci-start-rule.test.js` (arm `ci_start_rule` of
`test/test-a38-guard.sh`) parses every workflow with a YAML parser and fails
on a job outside its light, control and deploy lists that starts by itself,
on a light workflow with a trigger other than `pull_request`, `push` with
listed branches out of `develop`, `staging` and `main`, `workflow_dispatch`
and `workflow_call`, or without `workflow_dispatch` or `push`, on a light,
control or deploy job with services or a container, on a Docker build or a
`uses: docker://` step outside the image build of a deploy job, on a light
job that drives a browser (`playwright install`, `playwright test`,
puppeteer, `browser-actions/`, cypress) or starts a service
(`systemctl start`, `service … start`, `pg_ctl`), on a light, control or deploy job
that starts another workflow run (`gh workflow run`, `gh run rerun`, a
dispatch other than the image-published notice of a deploy job, a local
workflow outside the light set), on a control job whose steps differ from
its listed steps or that runs npm, npx, node, yarn, pnpm, make, docker or
`bash test/` or uses an unlisted action, on a missing gate or pull request
types other than exactly the four above, on a concurrency group of a
workflow that is not deploy or serialized control other than exactly
`${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}`
(pull request workflows, control included) or
`${{ github.workflow }}-${{ github.ref }}` (push only) with
`cancel-in-progress: true`, on a deploy or serialized control
workflow that cancels (`front-api STG` keeps group `front-api-stg` and
`Auto Release PR` group `auto-release-pr`, both with
`cancel-in-progress: false`), and on a
schedule, a `workflow_run` or a label other than `ci` outside the control
workflows. A new workflow is added to one of its lists in the same pull
request.

### CI runs

Every workflow runs on GitHub-hosted runners (`ubuntu-latest`, and
`ubuntu-24.04-arm` for the image builds); there is no self-hosted runner.
Every run that a pull request, a comment or a push starts
ends within ten minutes, together with the runs it starts and the waiting in
concurrency groups. Each job has a `timeout-minutes` that keeps it there:

- A pull request that is not a draft, or carries the label `ci`, starts
  `test` (3 minutes; a new commit cancels the older run); every pull request
  starts the event signal `a38 pr event` (1), whose completion starts the
  guard on `workflow_run` (3), which may queue behind the guard run of the
  same head (3): 7 minutes. The guard has 3 minutes per event; only the
  scheduled or dispatched sweep of all open pull requests has 45. A finished
  `test` run starts no guard run (the guard's `workflow_run` names only the
  event signal, the owner's lean-CI rule of 2026-12-09): the sweep at minutes
  17 and 47 of each hour picks it up.
- A push to `staging` starts `test` (3; a newer push to the same branch
  cancels the older run), `front-api STG` (2, may queue: 2 + 2) and `Auto
  Release PR`.
- `test`, `a38 pr event` and `Release source branch` have one concurrency
  group per workflow and pull request or branch, never per commit, with
  `cancel-in-progress: true`: a newer commit cancels every run of the older
  one, and the run of the head is never cancelled. The deploy workflows and
  `Auto Release PR` never cancel a run.
- `Release source branch` 5; `front-api DEV` and `front-api PRD` 4 (no
  queue); `Auto Release PR` 4 (may queue: 4 + 4).
- A push to `main` that changes `packages/core` (or a dispatch) starts
  `core publish`: `build` (4) then `publish` (4), 8 minutes, no queue.
- After a published image, the image jobs notify the deployment environment
  by `repository_dispatch`. That starts a run in another repository, outside
  this repository and outside these chains.

Required checks: `test` on `develop`; on `staging` and `main` `test` (the
newest `test` run of the release pull request's head, a real run once it
carries `ci`) and `Release source branch`. All of them are light or control checks; the CI start rule
made no required check optional. The release pull requests are opened with
`GITHUB_TOKEN` as drafts, so their `pull_request` runs are created and held
for approval: only a person clicks "Approve workflows to run". While the
release pull request is a draft without `ci`, the approved `test` ends
`skipped`; being newer than the push run of the head branch on the same
commit, that skipped run is the `test` check that counts, and it is no
evidence. The guard's lifecycle does not act on pull requests into `staging`
and `main` (`a38.exclude`), so nothing leaves draft by itself and marking it
Ready starts no run. A person approves the held runs; then the label `ci` is
set, a real `success` run of `test` on the head is awaited, the pull request
is marked Ready (which starts no run) and merged under the merge conditions
below (`staging` → `main` only by a person).

A slow job is made faster, not given a higher limit. Each pushed branch has
a `test` group of its own (never one per commit): a newer push to the same
branch cancels the older run, and one commit that reaches `develop` and
`main` runs once per branch. Arm `ci_workflows` pins the exact limit of every
job and these groups.

The job that runs pull request code (`test`) reads no secret, gets a
read-only token (`contents: read`) and checks out without persisted
credentials; `Release source branch` also has a read-only token, reads no
secret and checks out without persisted credentials. The one deliberate
exception with a write token on pull request events is the A38 guard (`a38-guard.yml`): it runs on `workflow_run`
of the permissionless event signal `a38-pr-event.yml` (GitHub restricts
`pull_request_target` on public repositories) and on `issue_comment`, from the
default branch, with the write scopes its guide requires, but it is a
trusted action pinned to a reviewed commit and checks out and runs no pull
request code.

Every action from outside this repository is pinned to a full commit SHA.
Third-party actions carry their tag as a comment; the guard is pinned to its
reviewed commit of `DFXswiss/agent`. Arm `ci_workflows` of
`test/test-a38-guard.sh` pins these rules, the pull request chain sum and the two queue sums.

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
- Every job that reads a secret other than `GITHUB_TOKEN` names its GitHub
  environment (`production`, `staging` or `development`) and starts with a
  `Check publish branch` step that refuses every ref except that environment's
  branch. The publishing secrets live only in those environments once an admin
  has applied the GitHub settings listed in README.md (Release environments);
  until then they are repository secrets that any job can read.
- A merge into `main` that changes `packages/core` also publishes the shared
  core package `@dfx.swiss/api-core` to npmjs (`core-publish.yaml`), once per
  version: raise its version in the pull request that changes it
  (packages/core/README.md, Versioning).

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
Markdown inside the details.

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
6. **Feature configuration** updates when a feature switch or its selection
   changes (`FEATURE_ENV`, `src/feature/features.ts`, `config/features/`, the Dockerfile
   lines that copy them), with a pin in `test/features.test.js` (arm
   `feature_config` of `test/test-server.sh`).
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
  only whitespace counts as absent (owner decision: the app's SDK sends an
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
and the swagger snapshot. For each row it asserts `isKnownLocalRequest` and the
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
keys of `FEATURES` with boolean values, `stg.json` equal to `prd.json`, the
refusal of an unknown `FEATURE_ENV`, every feature off while it is unset, and
the accessor. A change of a switch value updates the pins and documents that
state that value in the same pull request.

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
  is Production.
- Deployments are fully automatic: no manual step and no approval between a
  merge and the rollout to the environment of that branch.
- The release pull requests `develop` → `staging` and `staging` → `main` are
  opened only by the repository's release automation, never by hand and never
  by an AI agent, also not through the API.
- Every new feature is defined explicitly in the versioned feature
  configuration of the repository (Feature configuration, below), for every
  environment: on in Develop, off in Staging and Production. A missing entry is
  not allowed. Staging and Production carry the same feature configuration,
  except for a temporary difference during an explicitly ordered release, to
  test the coming change on Staging.
- A feature is safe to merge and deploy while it is off, in frontend, backend,
  API and background processes. Existing behaviour does not change
  unintentionally. A feature that is off is off everywhere: its entry points
  refuse, its jobs, observers, alerts, mails and logs are off, and nothing
  calls its client. Tests cover both positions of the switch.
- Activating or deactivating an existing feature is a pull request of its own
  that changes only the feature configuration it needs: no code, bug fixes,
  refactorings or unrelated configuration. Test pins and documents that state
  the value of that switch are part of the feature configuration it needs and
  change in the same pull request. Configuration changes go through GitHub and
  need a merge. An AI agent prepares such a pull request only after an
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
  merge is a human decision.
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
- Only a person merges into production; only that merge activates a feature in
  Production.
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
  `config/features/loc.json` for local runs. They hold only non-secret boolean
  switches. Connection settings and secrets stay environment variables
  (README.md).
- **Key set.** `FEATURES` in `src/feature/features.ts` is the one list of
  feature names. Every file has exactly those keys and only boolean values.
  The files are JSON read at run time, so a test and a boot check take the
  place of a compile check:
  `test/features.test.js` (arm `feature_config` of `test/test-server.sh`) fails
  on a missing or extra key, a non-boolean value, an unknown environment name,
  and a `stg.json` that differs from `prd.json`; `loc.json` is checked for its
  keys but not compared. When `FEATURE_ENV` is set, the boot refuses the
  selected file if it has a missing or extra key or a non-boolean value.
- **Selection.** The process selects its environment once, at boot, from
  `FEATURE_ENV` (`loc`, `dev`, `stg` or `prd`). A set value that is not one of
  them stops the boot; there is no permissive fallback. While `FEATURE_ENV` is
  unset or empty, the process selects the all-off configuration, which equals
  `prd.json` as long as no feature is on in Production, and the boot logs one
  line (`feature config: FEATURE_ENV unset, every feature off`). A
  deployment that sets no `FEATURE_ENV` keeps every feature off, so it runs
  as before the features existed. The
  all-off selection does not read `prd.json`; it stays all off after an
  activation in Production.
- **Accessor.** Code reads a switch only through `isFeatureEnabled(name)`
  of `FeatureService` (`src/feature/feature.service.ts`), never a file
  directly. An unknown name throws.
- **New features.** A new feature is `true` in `dev.json` and `false` in
  `stg.json` and `prd.json`, with tests for both positions.
- **Runtime overrides.** One may be added only if it can switch a feature
  off and never on. The one override is `FRONT_API_DB_ROUTES` (README.md,
  Database routes): it names which database routes of `dbMasterData` are
  answered from the database. It can only narrow what the feature allows,
  and it is the operational kill switch of the emergency exception: removing
  a path from it (recreating the container with the new value, no code
  deploy) switches that route back to the cache. While `dbMasterData` is off
  it switches nothing on.

The one feature is `dbMasterData`: `GET`/`HEAD /v1/country` and
`/v1/language` from the database (README.md, Database routes). It is on in
`dev.json` and `loc.json` and off in `stg.json` and `prd.json`.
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
- The rule allows Staging and Production to differ for a while during an
  ordered release. Here `stg.json` and `prd.json` stay equal in every commit,
  and the test enforces that: the activation pull request changes both files,
  and the difference arises only while `staging` already holds that commit and
  `main` does not yet. Recommendation: keep it that way.

### Branches and environments

Every pull request targets `develop`. The release path is `develop` -> `staging` -> `main`: a push to `develop` deploys DEV, a push to `staging` deploys STG and a push to `main` deploys PRD. `.github/workflows/auto-release-pr.yaml` runs after every push to `develop` or `staging` (and by hand) and opens the release pull requests `develop` -> `staging` and `staging` -> `main` whenever the head has commits the base lacks and no such pull request is open; nobody opens a release pull request by hand. The check `Release source branch` fails a pull request into `staging` whose head is not this repository's `develop` and one into `main` whose head is not this repository's `staging`. Release pull requests are merged with a merge commit. An AI agent may merge into `develop` and, under the conditions of this file, the release pull request `develop` -> `staging`; only a person merges `staging` -> `main`.

| Environment | Branch | Feature configuration |
|---|---|---|
| Develop (DEV) | `develop`, after a merge of a feature pull request | `FEATURE_ENV=dev` |
| Staging (STG) | `staging`, after a merge of the release pull request from `develop` | `FEATURE_ENV=stg` (equal to `prd.json`) |
| Production | `main`, after a person merges the release pull request from `staging` | `FEATURE_ENV=prd` |

Each push to one of these branches publishes the image of its environment
only (`develop` → `:beta`, `staging` → `:stg`, `main` → `:latest`, each
with the git SHA) and notifies the deployment environment, with no manual
step in between. Host names of the environments follow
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
