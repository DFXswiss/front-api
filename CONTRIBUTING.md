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

The 100% coverage gate applies to production JavaScript. The `scripts/` directory contains local start helpers and is not copied into the Docker image, so c8 excludes `scripts/**`. Production `server.js` must not be excluded, and production code must not be listed in `--exclude`.

The complete c8 exclude list is:

```text
--exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**'
```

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
(45 minutes, set by the pinned guard template; it is no test). This repository has no heavy suite of its own; the full-stack E2E of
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

Every production JavaScript file must stay at **100% statement, branch,
function and line coverage**. CI enforces this with `c8 --check-coverage`
(see `.c8rc.json`: `--all --include='**/*.js' --exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**'`,
and 100 on all four metrics). A result below 100% on any metric turns the
`test` job red. `--all` plus that include/exclude pulls every new `*.js` file
outside `test/` and `scripts/` into the report at 0% until tests exist.
Production code must not be listed in `--exclude`; `scripts/` remains the
documented exception exclude.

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
   `release gate` runs the same way for a release record comment (any comment that names `A38-RELEASE-RECORD:v1`), which belongs on the release pull request into `main` (Test and review protocol, below); it checks out nothing and writes nothing on a pull request into another base.
2. After that comment only the light checks start by themselves; a draft
   also needs the label `ci` (GitHub compares label names without case, so
   `CI` is the same label).
3. A heavy suite starts only by hand (`workflow_dispatch` by a person or on a
   person's explicit order). No suite is deleted; each stays runnable by hand.
4. A newer commit cancels everything of the older one at once (the light
   group below). No deploy run in progress is cancelled: `front-api DEV` and `front-api PRD` have no group, so every run goes to its end; `front-api STG` queues in its group `front-api-stg`, where GitHub keeps one waiting run and a newer run (push or dispatch) replaces a still waiting one, and the last run of the group publishes its commit; a dispatch from a ref other than `staging` can replace the waiting push run and then fails its branch check, so the workflow is then run again on `staging`.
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
     a head that is a case variant of `develop` or `staging` (for example `Develop` into `staging`) passes the job conditions of `test` and `a38 pr event`, because GitHub compares strings in expressions without case, and the first step of each, a case-sensitive bash check, fails it before any checkout. Such a pull request costs only the seconds of the failing first steps of `test`, `a38 pr event` and `Release source branch`, and into `main` (a head `Staging`, or a base `Main`) also the seconds of `release gate`, whose verdict step fails it case-sensitively before it writes a check run, nothing else: the failed `a38 pr event` run starts no guard run, and no other run follows.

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
`Auto Release PR` on `develop` and `staging`, limit 4), the guard's
schedule sweep of all open pull requests at minutes 17 and 47 of each hour
(limit 45), and the sweep of `release gate` at minutes 4, 19, 34 and 49 of
each hour (`release gate sweep`, limit 3, then `release gate evaluation`,
limit 3, for each open release pull request into `main`; it writes nothing
for any other pull request).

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
`release gate` also runs for a comment: a release record comment (created, edited or deleted, any comment that names `A38-RELEASE-RECORD:v1`) of a human GitHub user (type `User`, never a bot or App) with the association `OWNER`, `MEMBER`, `COLLABORATOR` or `CONTRIBUTOR` starts `release gate evaluation` (limit 3); it checks out nothing and writes check runs only on the head of an open release pull request into `main`. `release gate` has no `workflow_run` start: a finished run of the heavy suite in DFXswiss/app starts nothing here, and its sweep (above) judges the release pull request again within 15 minutes.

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
| `release gate` (`release-gate-main.yml`), control | the release pull request `staging` → `main` (opened, synchronize, reopened; its verdict job); release record comments of a human GitHub user (type `User`, no bot or App) with the association `OWNER`/`MEMBER`/`COLLABORATOR`/`CONTRIBUTOR`; by hand from the default branch; its sweep at minutes 4, 19, 34 and 49 of each hour | job `if:` skips every other pull request, comment and branch of a dispatch, except a case variant (GitHub compares the condition without case: a branch `Staging` into `main`, or `staging` into `Main`), whose `pull_request` run fails in the verdict step's case-sensitive release check and never ends green; it writes the check runs `release gate / <item>` and `release gate` on the head of a pull request into `main` only (Test and review protocol); it starts no run (its only Actions write, in the verdict job, is the cancel of its own run while the gate is pending), and its job-level queue per pull request number never cancels a run in progress |

Light checks of this repository:

- `test` (`.github/workflows/test.yml`): `npm ci` and the seven bash commands
  above, the unit and pin tests of `server.js` with its c8 coverage gate, no
  service container, database, browser or Docker build. It has a limit of 3
  minutes and takes about 1 to 1.5 minutes.

Heavy suites of this repository: none. The full-stack E2E of the product runs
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
The control workflow `release-gate-main.yml` is pinned the same way, and its step's behaviour runs against a fake `gh` in `test/release-gate-main.test.js` with a mutation matrix of its own (`RELEASE_GATE_MATRIX=1 node test/release-gate-main.test.js` prints it).
Which job runs what: the light job `test` runs `bash test/test-a38-guard.sh`, which runs `node test/ci-start-rule.test.js` and `node test/release-gate-main.test.js`, each with its cases and its whole mutation matrix, split over one worker process per CPU. The release gate's matrix runs, per mutation, only the static checks and the one case named for it in `CATCH` (`test/release-gate-main.test.js`), and a mutation that case no longer catches fails it; a new mutation names the case written for it. Both fit the limit of `test` (3 minutes); no part of them is a heavy suite. With a path argument (`node test/release-gate-main.test.js <workflow>`, `node test/ci-start-rule.test.js <dir>`) a file runs its checks and cases only.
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
- Each release record comment starts `release gate` (3), which may queue
  behind the gate run of the same pull request (3 or 6): 9 minutes. The
  release pull request into `main` starts its verdict job (6: it judges, and
  while the gate is pending it cancels its own run and waits at most 300
  seconds for the cancel), which may queue behind a gate run of the same pull
  request (3): 9 minutes. Its sweep at minutes 4, 19, 34 and 49 of each hour
  lists the open release pull requests into `main` (3) and judges each in the
  same queue (3 + 3): 9 minutes. It writes the check runs `release gate /
  <item>` and `release gate`, a required check of `main` once an admin has
  set it (Test and review protocol).
- `test` and its canceller share one group per head branch (or release pull
  request); `a38 pr event` and `Release source branch` have one group per
  workflow and pull request; all with `cancel-in-progress: true`: a newer
  commit cancels every run of the older one, and the run of the head is
  never cancelled, except while a pull request has a merge conflict: GitHub then starts no `pull_request` run, so the older runs of a conflicted release pull request go on to their end (see the canceller limits above). The deploy workflows and `Auto Release PR` cancel no run in progress: a group with `cancel-in-progress: false` holds one running and one waiting run, and a newer run replaces a still waiting one. The guard likewise never cancels a run in progress; a newer run replaces a waiting run of the same key, and the newest run decides.
- The guard's queue key is the head SHA of the `a38 pr event` run on `workflow_run` (release pull requests only), else the pull request number of the comment or of the dispatch input `pr`, else the run ID; the sweep has a queue of its own. The guard does not read `workflow_run.pull_requests`: GitHub fills that list with the open pull requests whose head branch matches the run's branch, whatever the event, so a dispatched light run of an open pull request of this repository names that pull request there too; the guard follows no light run.
- `Release source branch` 5; `front-api DEV` and `front-api PRD` 4 (no
  queue); `Auto Release PR` 4 (may queue: 4 + 4); the canceller 1 (always
  skipped).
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
are opened by `Auto Release PR` with `GITHUB_TOKEN` as drafts, and GitHub
creates no workflow run for an event of `GITHUB_TOKEN`: the bot's `opened`
and every head the bot pushes start no `pull_request` run at all, so there
is no run to approve, also none of `test`, `a38 pr event`, `Release source
branch` or `release gate`. A release pull request gets its runs only from an
event of a person: a person closes and reopens it (`reopened`), or a
person's commit lands on its head branch (`synchronize`); then `test` runs
on the release head (draft or not, no label needed), together with the other
release runs. Editing its title or body starts none of them.
The guard's lifecycle does not act on pull requests into `staging` and
`main` (`a38.exclude` in `.github/pr-guard.json`), so nothing leaves draft
by itself and marking it Ready starts no run. The order is: a person closes
and reopens the release pull request after the bot's last head; a real
`success` run of `test` on the head is awaited, the pull request is marked
Ready and merged under the merge conditions below (`staging` → `main` only
by a person).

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
  Publishing that tag is not the production rollout, which needs two SSH
  approvals from two different approver devices (Development and release
  workflow, Production rollout).
- Every job that reads a secret other than `GITHUB_TOKEN` names its GitHub
  environment (`production`, `staging` or `development`) and starts with a
  `Check publish branch` step that refuses every ref except that environment's
  branch. The publishing secrets live only in those environments once an admin
  has applied the GitHub settings listed in README.md (Release environments);
  until then they are repository secrets that any job can read.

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

## Test and review protocol (A38)

This repository follows the A38 test and review protocol: the standard's
section "Test and review protocol" ([docs/a38.md](https://github.com/DFXswiss/agent/blob/develop/docs/a38.md#test-and-review-protocol))
and its ADR-1065 in `DFXswiss/agent`. This section is a pointer to that
protocol with this repository's row, not a copy of it. The protocol
complements the rules of this file and replaces none: "No CI before
Review 1" and "a heavy suite starts only by hand" (CI start rule, above)
hold exactly as written.

| Repository | Branches | Light checks of a feature pull request and their touched-test selector | Heavy suites (by hand; mandatory in stage 3) | Stage 3 heavy suites enforced by |
| --- | --- | --- | --- | --- |
| `DFXswiss/front-api` | develop, staging, main | `test` (the whole suite) | `Full-stack E2E` of the app at this head | the check run `release gate` (with one check run `release gate / <item>` per item), once it is a required check of `main` (admin setting below); until then the person who merges |

**Stage 1, feature pull request into `develop`.** After the Review 1 comment
of the head the gate dispatches `test`, which runs the whole light suite
(the seven bash commands of Build & Test) on every pull request. There is no
selection, so every light test the change touches runs, whatever the change:
fail closed by construction. Limits: this repository has no heavy test of its
own; the heavy test that a change of an offered route touches is the
frontend E2E of `offered-routes.json`, which runs in the app repository's
`Full-stack E2E`. It stays a manual start and runs at the latest in stage 3.

**Stage 2, release pull request `develop` -> `staging`.** Only the light
checks of the release pull request's own run (`test`, `Release source
branch`), as before. No review comments and no heavy suite.

**Stage 3, release pull request `staging` -> `main`.** Before every merge, on
exactly its head:

1. the light checks `test` and `Release source branch` (required checks of
   `main`, as before);
2. the heavy suite: a person starts `Full-stack E2E` of the public app
   repository for this head, for example
   `gh workflow run full-stack-e2e.yml --repo DFXswiss/app --ref develop -f branch=staging -f front_api=<head sha>`;
   only a run on the release stack counts: the input `branch` is `staging`,
   no override of app, wallet-api or the API, front-api either not
   overridden or overridden with exactly the head, and its job
   `Resolve heads` logged `Branch staging: app <sha>, API <sha>,
   wallet-api <sha>, front-api <head>` (the gate reads the step's input
   lines and that line from the log, and any other run is no evidence);
   the newest such run (of any status, ordered by the start of its newest
   attempt, so a re-run counts as new), started by hand (event `workflow_dispatch`,
   never a `pull_request` run) in the app repository itself from its
   `develop`, `staging` or `main`, decides. A run's `head_branch` also
   carries a tag name (a run started with `--ref refs/tags/staging` shows
   `staging`), and such a tag can point at a commit with any workflow file;
   so a run counts only when the compare of its commit with
   `refs/heads/<head_branch>` of the app repository says `identical` or
   `ahead` (the commit is on that branch). Any other status, or a failed
   compare, makes the run no evidence. The deciding run must be completed and
   have succeeded: a later failed or cancelled release-stack run withdraws an
   earlier success, and so does a later one that is still queued or in
   progress, also a re-run of the deciding run. A run's stack is the one its
   newest attempt resolved; while that attempt has resolved none, a run not
   completed counts as pending, and a completed run counts when an earlier
   attempt resolved the release stack (a re-run cancelled before
   `Resolve heads` still withdraws). A completed run that never resolved its
   heads tested nothing and is no evidence. The item `release gate /
   Full-stack E2E` is pending with "not started - start by hand: gh workflow
   run full-stack-e2e.yml --repo DFXswiss/app --ref staging -f
   branch=staging" while there is no such run (a printed hint: the gate
   starts nothing; the input `branch` defaults to `develop`, whose run never
   counts, and `front_api` stays empty, which resolves the head of
   `staging`, the release head), pending with
   "running (attempt N)" while the deciding run is queued or running, success
   when it completed with `success`, every job of its newest attempt
   succeeded and that attempt has the suite's summary job named exactly
   `Full-stack E2E (branch staging, app <sha>, api <sha>, wallet-api <sha>,
   front-api <this head>)` with the commits of the resolved line (the job
   `result` of `full-stack-e2e.yml`), and failure ("failed: <conclusion>;
   start a new run by hand", or "failed: no summary job of the release
   stack") otherwise, until a newer run decides;
3. the release review: one review run of the diff between `main` and the
   head, posted on the release pull request without the A38 review marker
   (so it is no Review 1 or Review 2 comment, and item 5 of the CI start rule
   holds), naming the head and reporting no defect, with the release review
   record below;
4. the Cloudflare security review of the range from the tip of `main` to the
   head, after the organization's internal security-audit procedure, posted
   on the release pull request with the head, the range and the result, and
   with the Cloudflare security review record below. Proposed pass criterion
   (waiting for the owner's confirmation): the run is complete, both
   validators passed, and no confirmed finding of severity critical, high or
   medium whose root cause the range introduced or changed is open on the
   head.

A new head needs 2, 3 and 4 again (the security review over the added commits
only), with records that name the new head.

**Release records.** A record is one machine-readable marker in a comment on
the release pull request, exactly in this form (one marker per comment,
exactly the keys `kind`, `head` and `result`; `kind` exactly
`release-review` or `cloudflare-security-review`, `head` a 40-hex SHA,
`result` exactly `pass` or `fail`; any other value makes the comment
malformed). The gate validates these values before anything else reads
them, and it never prints comment text into its log or a check run: only
the validated values, the GitHub login and fixed texts.

```text
<!-- A38-RELEASE-RECORD:v1 {"kind":"release-review","head":"<40-hex head SHA>","result":"pass"} -->
<!-- A38-RELEASE-RECORD:v1 {"kind":"cloudflare-security-review","head":"<40-hex head SHA>","result":"pass"} -->
```

A record counts only when all of these hold:

- its poster is a human GitHub user (account type `User`); no bot or App
  counts, also not the platform App `dfx-agent[bot]`, whose comments the gate
  `ci after review 1` and the guard accept;
- records count only from logins in the Actions repository variable `A38_RELEASE_RECORDERS`,
  which only an admin can change (Settings → Secrets and variables →
  Actions → Variables): a JSON array of logins (`["alice","bob"]`) or logins
  separated by commas (`alice, bob`), compared without case. Unset, empty or
  malformed (any entry that is no login) lets no record count. No file of any
  branch counts: `develop` can be changed by pull requests of agents, so a
  list in the repository would not hold. The list exists because the
  platform's agent accounts are users of type `User` with write access;
- the poster has `write`, `maintain` or `admin` permission (the gate reads
  it, as the gate `ci after review 1` does). Only an answer whose status is
  exactly HTTP 404 means "no collaborator" (the record does not count); any
  other failure of that read decides nothing: both record items fail, and no
  older record counts in its place.

The gate reads the comments in their order (time, then id). A clean record
is an unedited comment, not posted through an App, that counts as above and
names this head. Per kind, each listed recorder's newest entry counts. An
entry is either a clean record (`pass` or `fail`) or a taint of that
recorder (below), which counts as "blocked" for both kinds at its place. A
kind passes only when no recorder's newest entry is a `fail` or "blocked",
and at least one recorder's newest entry is `pass`. Its item (`release gate
/ release review`, `release gate / Cloudflare security review`) is success
then, failure with the fixed reason when a newest entry is a `fail` or
"blocked" (or the recorder variable lists no valid recorder), and pending
("not recorded yet") while no counted record exists. Another
recorder's `pass` never overrides a `fail` or a block; a recorder corrects
their own record, and lifts their own block, with a newer clean record of
each kind.

A taint is any comment of a listed recorder (`A38_RELEASE_RECORDERS`) on the
release pull request that was edited (`updated_at` differs from
`created_at`) or posted through an App (`performed_via_github_app` is set),
whatever it shows now: the API cannot show the old body, so an edit may have
removed or broken a newer `fail` record, and an older `pass` must not count
again ("edited record - post a new record comment"). An unedited comment of
a listed recorder that names the marker `A38-RELEASE-RECORD:v1` but holds no
record that parses (no or several markers, broken JSON, other keys, or any
occurrence of the marker name that is not part of the one exact record, such
as `<!-- A38-RELEASE-RECORD:v1 { -->` next to a valid record) is a taint as
well ("malformed record - post a new record comment"). A taint is that
recorder's "blocked" entry for both kinds; the same recorder lifts it with a
newer clean record of each kind. Comments of anyone else
neither count nor block: the repository is public, and a stranger must not
be able to block a release by posting and editing a comment. The record
states the poster's result of that review; the gate does not judge the
review's content.

**The release gate.** The workflow `release gate` (`release-gate-main.yml`)
judges stage 3 on the head and writes one check run per item on that
commit, `release gate / Full-stack E2E` (item 2), `release gate / release
review` (item 3) and `release gate / Cloudflare security review` (item 4),
each `success`, `failure` or pending (a check run in progress), and the
overall check run `release gate`, the required check: `success` only when
every item is `success` and the head is this repository's `staging`,
`failure` when any item fails (or the head is another one), pending
otherwise. Each check run links the run that decides it (else the gate's
run); its text is fixed, printable ASCII and at most 140 characters. The
items are posted first and the overall check run last. An evaluation that
stops before it judged posts the overall check run as `failure`. Its gate
job (`release gate evaluation`) runs on a release record comment (created,
edited, deleted, also when an edit removed the marker), by hand from the
default branch only (`gh workflow run release-gate-main.yml -f pr=<number>`
dispatches the default branch; a dispatch with `--ref` of another branch
judges nothing, since it would run that branch's copy of the file), and
every 15 minutes as a sweep: the job `release gate sweep` lists the open
release pull requests into `main`, and the gate judges each again. Its
verdict job (`release gate verdict`) runs on the release pull request into
`main` (opened, synchronize, reopened). A run in the app repository starts
nothing here, so the sweep, or a person's manual run, picks up a new run of
the heavy suite: a later failed or running run withdraws a success within 15
minutes.
It posts a check run only when its state or its text differs from the
newest check run of that name on the head, so the sweep adds no check run to
an unchanged head (GitHub caps the checks of one commit). An item that links
a run of its own (the deciding `Full-stack E2E` run) compares that link too,
so "running (attempt N)" or "failed: ..." never keeps the link of a run that
no longer decides; a check run that links the gate's own run does not
compare the link, since every run of the gate has another one. A head the gate
never judged has no check run `release gate`, which blocks the merge while
the check is required. On a `pull_request` event the verdict job never ends
green without judging once it runs: a closed pull request, or a case variant
of the release pull request that passes the job condition (`Staging` into
`main`, `staging` into `Main`, compared case-sensitively in the step), fails
the job. A pull request into `main` from any other head does not run the
verdict job at all: its job condition skips it, and GitHub counts a skipped
required workflow as passed. Such a pull request is failed by the second
required workflow, `Release source branch` (admin settings below), and it
gets no check run `release gate`, so the required check stays missing. This
also covers a crafted pull request into `main` whose head is the release
head's commit under another branch name: its skipped gate run is green on
that commit, but `Release source branch` runs on it too and fails on the
same commit (case "Crafted pull request on the release head's commit"
below). It starts no heavy suite, checks out nothing and runs no code of the
pull request. No job is named like a check run of the gate (a skipped job of
that name would count as passed), and no workflow, job or check name carries
the protocol's name. Every trigger, the sweep included, judges one pull
request in the job-level group `release-gate-main-pr-<number>`, which never
cancels a run in progress; the gate job judges one pull request per matrix
entry, and the verdict job joins the same group. It shares no group with the
heavy suite. Item 1 stays with the required checks `test` and `Release
source branch`.
The verdict job ends the release pull request's own run (`pull_request`) by
the overall state, so that run's result carries the verdict: green only on
`success`, red on a `failure`, and while the gate is pending it cancels its
own run through the API (`actions: write`, which only this job has), so the
required workflow shows "cancelled", never success; if the cancel fails or
does not land within 300 seconds, the job fails. Such a run judges exactly
the head of its event and fails without judging when the pull request has
moved on (the run of the new head decides); comment, manual and sweep runs
end green and leave the verdict in the check runs. Once stage 3 holds, a
person re-runs that failed or cancelled `pull_request` run (Actions → the
run → Re-run jobs) or a new head starts a new one. Nothing becomes mergeable
earlier than before: a pending gate never passes the required workflow.

The release pull request has no such run by itself: the release automation
opens it with `GITHUB_TOKEN`, and GitHub starts no workflow for an event
caused by `GITHUB_TOKEN`, so neither its opening nor a head that the bot
pushes with that token (a push to `staging` by `GITHUB_TOKEN`) creates a
`pull_request` run of this gate, and there is nothing to re-run. The order on
the release pull request into `main` is therefore:

1. A person creates an event on the current head: close the release pull
   request and reopen it (`reopened`), or a new commit that a person brings
   to `staging` (`synchronize`). Editing its title or body does not do it:
   this gate starts on `pull_request` only for `opened`, `synchronize` and
   `reopened` (`test/ci-start-rule.test.js` pins that set), and a workflow
   that a ruleset requires runs only on those three types as well. The run
   of that event judges the head; it is cancelled while stage 3 is pending
   and fails when an item failed.
2. The evidence and the records come in: the heavy suite runs, the release
   review and the Cloudflare security review are posted with their records.
   The comment runs and the sweep update the check runs in the meantime.
3. A person re-runs that `pull_request` run (Actions → the run → Re-run
   jobs). Its result is the verdict the required workflow of `main` reads.

The same holds after every head the bot pushes: a person closes and reopens
the release pull request to get a `pull_request` run of that head (only
close and reopen, or a new commit, starts it; "CI runs" above states the
same for `test`).

Forging, stated plainly: any account that can push a branch to this
repository can add a workflow to that branch that writes a `success` check
run or status named `release gate` on the release head, and GitHub
shows its source as GitHub Actions, the same as the real gate. The expected
source GitHub Actions does not tell the two apart. Rule j of
`test/ci-start-rule.test.js` and the default-branch-only dispatch bind only
the reviewed files, never a branch's own workflow file. The check run alone
therefore does not hold against a writer.

Admin settings, all required:

1. In the ruleset of `main`, rule "Require status checks to pass", the check
   `release gate` with the expected source GitHub Actions (README.md,
   Release environments, step 7), instead of the former `Release gate
   (main)`. The item check runs `release gate / <item>` are information and
   need not be required: the overall check run is success only when all of
   them are.
2. A ruleset "Require workflows to pass" for pull requests into `main` of
   this repository that pins two workflows on the default branch (better: at
   a reviewed commit SHA, so a later change of `develop` does not change
   them):
   - `.github/workflows/release-gate-main.yml`: GitHub runs that pinned file
     for the release pull request and blocks the merge until its run passed;
     a branch's own workflow file cannot stand in for that result, because
     GitHub runs the pinned file, not the branch's. Another run of the same
     pinned file can, if GitHub matches required runs by commit (see "Crafted
     pull request on the release head's commit" below). This is the setting
     that makes the gate hold against a forged check run.
   - `.github/workflows/release-source-branch.yml`: its one job has no
     job-level condition and runs on every pull request into `main`, and its
     first step fails, case-sensitively and before any checkout, every head
     other than this repository's `staging`. The gate's verdict job is skipped
     for such a pull request, and a skipped required workflow counts as
     passed; this second workflow is what fails it.

Crafted pull request on the release head's commit (unverified GitHub
behaviour): a person with write access opens a pull request into `main` from
another branch that points at the same commit as the release head. The
verdict job skips it, and that skipped, green run of `release-gate-main.yml` is on
the same commit as the release pull request's failed verdict run. If "Require
workflows to pass" matches required runs by commit rather than by pull
request (not verified), the green run could stand in for the failed one. The
mitigation in place: `release-source-branch.yml`, the second pinned required
workflow, has no job-level condition, runs on that crafted pull request too
and fails on the same commit (its head is not `staging`). So whichever run is
newest on that commit, at least one required workflow on it is red, and the
merge stays blocked. Only a fail-closed run of the gate on every pull request
into `main` (a run of a few seconds, an exception to "no CI before Review 1"
and therefore not made here) would close the case fully;
`test/test-a38-guard.sh` checks the part this repository controls
(`release-source-branch.yml` has one job without a job-level condition), and
`test/ci-start-rule.test.js` fails a job-level condition there (mutation
`release-source-job-if`).

Re-runs and order: every run of the gate, the release pull request's own
`pull_request` run, its re-run and the run of the pinned required workflow
included, judges in the same job-level group `release-gate-main-pr-<number>`,
which never runs two judgements of one pull request at once. So no
`pull_request` run can post a `success` over a newer `failure` of a comment
or sweep run; each run judges the state at its own time and posts after the
runs before it.

Where the ruleset "Require workflows to pass" is not available (it is an
organization ruleset, and not every GitHub plan offers it), the gate does not hold against
a writer who forges the check run: the person who merges then checks stage 3
on the head themselves, and the check run is only an aid.

The variable `A38_RELEASE_RECORDERS` is the third admin setting: until an
admin sets it, no record counts and the gate stays red.

Limits of the gate:

- After the verdict: once the required workflow's `pull_request` run has
  passed, later records or runs of the heavy suite change only the check run
  `release gate`, which is forgeable; the passed required run stays
  passed. The person who merges checks that check run on the head at merge
  time, or closes and reopens the release pull request for a fresh required
  run.
- Pending check runs (unverified GitHub behaviour): a pending item is a
  check run in progress written with `GITHUB_TOKEN`; the gate replaces it by a
  newer check run of the same name, and GitHub shows the newest one. Whether
  GitHub links such a check run to its `details_url` or to the workflow run
  that wrote it is not verified; the text names the deciding run as well.
- The cancel of the verdict run: while the gate is pending the required
  workflow shows "cancelled" and blocks the merge; a person re-runs it once
  the gate holds. If GitHub does not cancel the run within 300 seconds, the
  run fails instead, which blocks the merge as well.
- Records: the same write access that can forge a check run can post a
  record; the recorder variable limits counted records to named persons.
- Edited comments: any edited, App-posted or malformed comment of a listed
  recorder blocks both kinds for that recorder until the same recorder posts
  a newer clean record of each kind; a stranger's comments never block.
- Edits within the same second, a residual gap: an edit made within the same
  second as the comment's creation leaves `updated_at` equal to `created_at`
  and is invisible to the gate.
- Deleted records, a residual gap: a deleted comment leaves no trace in the
  API. Whoever holds a token that may delete issue comments of this
  repository (`issues: write`, also a workflow on a pushed branch) can delete
  a `fail` record (or a tainted comment), and then any `pass` of that kind
  can count: an older `pass` of the same recorder, or the `pass` of another
  recorder that the deleted entry held back.
  The gate cannot detect that; only the restriction of write access and of
  workflow changes (CI start rule) limits it.
- Staleness: a `success` stays on its head until the gate runs again: on a
  record comment, a manual run or the next sweep (at most 15 minutes).
- Evidence of the heavy suite: the gate reads, from the log of the app's job
  `Resolve heads`, the step's input lines (`BRANCH`, `APP`, `WALLET_API`,
  `FRONT_API`, `BACKEND`; GitHub may leave empty ones out) and the line
  `Branch staging: app <sha>, API <sha>, wallet-api <sha>, front-api <sha>`
  of the runs created after the head commit (at most 100, of any status,
  newest start first). If that format changes, or the log is gone, no run
  counts and the gate fails closed. A re-run of a run created before the head
  commit is not in that list, so it neither counts nor withdraws. The resolved app, API and wallet-api commits are the
  heads of their `staging` when that run started; the gate does not compare
  them with later heads.
- A runner that dies while it judges (the job's time limit, an outage)
  posts nothing, so the previous verdict of that head stays until the next
  judgement (a record comment, a manual run, or the sweep within 15 minutes).
  An error the script sees posts the overall check run as `failure`. The
  required workflow's own `pull_request` run still fails when its runner
  dies.

Where two rules meet (each kept):

- Item 1 of the CI start rule (no control workflow before Review 1) and the
  gate's comment run: the gate runs for a release record comment only, which
  belongs on the release pull request; on a pull request into another base it
  reads it with the API and ends without writing anything, a comment run of
  the review process like `dfx pr guard`.
- Item 5 of the CI start rule (release pull requests get no review comments)
  and the release review: the release review carries no A38 review marker, so
  it is no Review 1 or Review 2 comment and starts no gate.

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
   affected (`BACKEND_URL`, `SQL_*`, `CACHE_*`, `UPSTREAM_*`,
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
   default branch. An `unidentified` row is catalog-complete for CI and is
   **not** a grant to change that path. Private repositories are not named.
5. **A note in the PR body** when the outward behaviour of this layer changes
   (cache, 503 bodies, `x-front-api`, which paths are answered here versus
   forwarded). Do not name private repositories. Do not name unknown routes.
   Public consumer paths belong in `offered-routes.json`.
6. **Feature configuration** updates when a feature switch is added or
   removed or its selection changes (`FEATURE_ENV`, `features.js`,
   `config/features/`, the Dockerfile lines that copy them), with a pin in
   `test/features.test.js` (arm `feature_config` of `test/test-server.sh`).
   Switching an existing switch on or off is not such a change: it is the
   one-line pull request of "Switch changes" (Development and release
   workflow) and needs no pin.

Missing any applicable item = changes requested.

## Before Merge

- Remove merge markers, commented-out code, and stale comments.
- Resolve TODO comments if possible.
- No `console.log` on the production path. `console.error` and boot logs are
  allowed (this process has no separate logger).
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
- A GET/HEAD on a listed path is listed only without `Authorization` and
  without a query string. With either it is unlisted and forwarded to
  `BACKEND_URL` like every other unlisted request, with no 100ms rule. A listed
  request still never reads a cache entry for another query or another caller.
  This forwarding of listed paths with `Authorization` or a query string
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

There is no production JavaScript in this repository that may ship below 100%
coverage. The coverage gate is the CI job, not a review courtesy.

`test/routing-matrix.test.js` (arm `routing_matrix` of `test/test-server.sh`)
crosses every `offered-routes.json` path, an unsupported nested path under every
prefix row, the method, `Authorization` (absent, empty, set), the query string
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
on listed paths is listed; a listed path with `Authorization` or a query
string is not.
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
E2E exists (any branch of the named public repo).

`test/features.test.js` (arm `feature_config` of `test/test-server.sh`) pins
the versioned feature configuration: one file per environment, exactly the
keys of `FEATURES` with boolean values, `stg.json` equal to `prd.json`, the
refusal of an unknown `FEATURE_ENV`, every feature off while it is unset, and
the accessor. These checks hold whatever the current values are. Tests do not
copy the value of a switch per environment (no value pins); where a value must
be guarded, review guards it ("Switch changes", Development and release
workflow).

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
  included (decided by the owner on 2026-12-12). Production is rolled out only after two SSH approvals from two
  different approver devices; a merge into `main` is not the production
  rollout (Production rollout, below).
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
  that commit is rolled out after the two device approvals.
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
- **Key set.** `FEATURES` in `features.js` is the one list of feature names.
  Every file has exactly those keys and only boolean values. This is plain
  JavaScript, so a test and a boot check take the place of a compile check:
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
  line (`feature config: FEATURE_ENV unset, every feature off`). No feature
  exists yet, so an unset `FEATURE_ENV` and each of the four values select
  the same empty configuration: a deployment that sets none of them runs
  exactly as before this configuration existed. The
  all-off selection does not read `prd.json`; it stays all off after an
  activation in Production.
- **Accessor.** Code reads a switch only through `isFeatureEnabled(name)`
  from `server.js`, never a file directly. An unknown name throws.
- **New features.** A new feature is `true` in `dev.json` and `false` in
  `stg.json` and `prd.json`, with tests for both positions.
- **Runtime overrides.** This process has none. One may be added only if it
  can switch a feature off and never on.

The feature list is empty today: no existing function of this process is a
feature in this sense, and the mechanism, files and tests are in place for the
first one. `WALLET_API_URL` and `SQL_HOST` are connection settings: they say
where the wallet upstream and the Postgres database are, and the `503` of the
wallet paths without a valid `WALLET_API_URL`, or of a cache miss on
`/v1/country` and `/v1/language` without `SQL_HOST`, follows from the missing
connection. They stay environment variables.

Deviations of today's state from the model and the rule:

- No deployment sets `FEATURE_ENV` yet, so every deployment runs with every
  feature off. Setting `FEATURE_ENV` per deployment (`dev` for Develop, `stg`
  for Staging, `prd` for Production) is follow-up work in the deployment
  environment, outside this repository. Until then a feature that is on in
  `dev.json` is not on in Develop. Recommendation: once every deployment sets
  it, make an unset `FEATURE_ENV` stop the boot as well.
- In effect `WALLET_API_URL` and `SQL_HOST` still decide per environment
  whether the wallet paths and the Postgres reads answer, and they can change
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

### Switch changes

This applies to every per-environment on/off value of this repository: the
feature switches in `config/features/` and any comparable per-environment
switch added later.

- **One line.** The line of a switch in the file of an environment is the
  single source of its value there. Switching a switch on or off in one
  environment is a pull request that changes exactly that one line and
  nothing else. Where the workflow switches several environment files
  together (an activation changes `stg.json` and `prd.json` together, because
  they stay equal), the pull request changes exactly the line of that switch
  in each of those files and nothing else. The explicit order of a person,
  the isolation of the pull request, the emergency exception and the equality
  of `stg.json` and `prd.json` stay as written above.
- **No value pins.** Tests do not copy the value of a switch per environment.
  They check structural rules that hold whatever the values are: every key in
  every file, boolean values, an unknown environment refused, and
  dependencies between files such as `stg.json` equal to `prd.json`. Where a
  value must be guarded, review guards it, not a copy in a test. A test that
  needs a switch in a given position sets it itself (for example with fixture
  files) or tests the behaviour in the position the file has; it does not
  assert the position of an environment.
- **No position statements.** Documents, README.md, comments and examples do
  not state which environment has a switch on or off; they name the switch
  and refer to `config/features/`. Describing what a switch does, and what
  each of its positions does, is fine. A rule that a document describes the
  current state does not require updating the position of a switch.
- **Transition.** Existing value pins and position statements are removed by
  a separate cleanup pull request. Until then a switch pull request whose CI
  would fail on an existing pin may update that pin only (no documents,
  comments or other files); a position statement that becomes stale is left
  to the cleanup and is not a defect of the switch pull request.

### Branches and environments

Every pull request targets `develop`. The release path is `develop` -> `staging` -> `main`: a push to `develop` deploys DEV and a push to `staging` deploys STG; a push to `main` only publishes the image `:latest`, and PRD is rolled out only after two SSH approvals from two different approver devices (see Production rollout below). `.github/workflows/auto-release-pr.yaml` runs after every push to `develop` or `staging` (and by hand) and opens the release pull requests `develop` -> `staging` and `staging` -> `main` whenever the head has commits the base lacks and no such pull request is open; nobody opens a release pull request by hand. The check `Release source branch` fails a pull request into `staging` whose head is not this repository's `develop` and one into `main` whose head is not this repository's `staging`. Release pull requests are merged with a merge commit. An AI agent may merge into `develop` and, under the conditions of this file, the release pull request `develop` -> `staging`; only a person merges `staging` -> `main`.

| Environment | Branch | Feature configuration |
|---|---|---|
| Develop (DEV) | `develop`, after a merge of a feature pull request | `FEATURE_ENV=dev` |
| Staging (STG) | `staging`, after a merge of the release pull request from `develop` | `FEATURE_ENV=stg` (equal to `prd.json`) |
| Production | `main` (image `:latest`), rolled out only after two SSH approvals from two different approver devices | `FEATURE_ENV=prd` |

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

Production is rolled out only after two SSH approvals from two different
approver devices. A merge into `main` by a person is not the production
rollout.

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
- Open point: no tool for the two device approvals exists yet. Without both
  approvals, Production of this service is not rolled out. Until the tool
  exists, it is rolled out only by hand, after the two approvals.
