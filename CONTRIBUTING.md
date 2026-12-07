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

Use `npm start` for a one-command local start. It starts a loopback HTTP stub and then this process; setting `BACKEND_URL` uses that upstream HTTP backend without starting the stub. This convenience command does not replace the test suite, which remains the six bash commands documented below.

The 100% coverage gate applies to production JavaScript. The `scripts/` directory contains local start helpers and is not copied into the Docker image, so c8 excludes `scripts/**`. Production `server.js` must not be excluded, and production code must not be listed in `--exclude`.

The complete c8 exclude list is:

```text
--exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**'
```

The required suite is the GitHub Actions job `test`. It runs `npm ci`, then
`bash test/test-server.sh` (behaviour pins **and** the 100% coverage gate),
`bash test/test-offered-routes.sh` (usage catalog vs the served-path
allowlist), `bash test/test-main-from-develop.sh`,
`bash test/test-auto-release-pr.sh`, `bash test/test-a38-guard.sh`, and
`bash test/test-staging-from-main.sh`.
Employees are not required to run it locally; those six commands are the
local equivalent (`npm ci` first if `c8` is missing). Draft pull requests
still run `test`. This repository does not skip CI on drafts and has no
`ci:full` label.

```bash
bash test/test-server.sh
bash test/test-offered-routes.sh
bash test/test-main-from-develop.sh
bash test/test-auto-release-pr.sh
bash test/test-a38-guard.sh
bash test/test-staging-from-main.sh
```

Every production JavaScript file must stay at **100% statement, branch,
function and line coverage**. CI enforces this with `c8 --check-coverage`
(see `.c8rc.json`: `--all --include='**/*.js' --exclude='test/**' --exclude='coverage/**' --exclude='node_modules/**' --exclude='scripts/**'`,
and 100 on all four metrics). A result below 100% on any metric turns the
`test` job red. `--all` plus that include/exclude pulls every new `*.js` file
outside `test/` and `scripts/` into the report at 0% until tests exist.
Production code must not be listed in `--exclude`; `scripts/` remains the
documented exception exclude.

## Git & PRs

- Branch from `develop`. Never commit directly to `develop` or `main`.
- Feature branch names are short and unique. An 8-character work prefix plus a
  topic is fine. `feat/` and `fix/` prefixes are not required.
- Commit subjects: imperative mood, no trailing period.
- Commits must be GitHub-verified (signed with the author's GitHub-mapped
  identity). Do not rewrite already-pushed commits to re-sign.
- Open feature pull requests as drafts against `develop`.
- Squash-and-merge when merging to `develop` — the squash keeps only the PR
  title.
- Release PRs (`develop` → `main`) are created automatically — never open them
  manually.
- `staging` is moved only by the `staging-from-main.yml` workflow: it creates `staging` when absent, fast-forwards it to every new `main` head, and then starts the `front-api STG` build, which publishes the `stg` image tag. Pull requests never target `staging`.
- CI rejects a pull request into `main` unless its head is this repository's
  `develop` branch (check name `Main only from develop`). The check also rejects
  forks even if the branch is named `develop`.
- Merging into `main` publishes the production image tag; that merge is a human
  decision.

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
   affected (`BACKEND_URL`, `SQL_*`, `CACHE_*`, `UPSTREAM_*`,
   `REQUEST_TIMEOUT_MS`, `FRONT_API_EXIT_AFTER_BOOT`, `PORT`, `BIND`,
   Dockerfile, `.github/workflows`).
2. **A pin** in `test/test-server.sh` (`server.js` behaviour),
   `test/test-main-from-develop.sh` (the main-source gate),
   `test/test-auto-release-pr.sh` (the automatic release-PR body),
   `test/test-staging-from-main.sh` (the staging line and the STG image
   workflow), and/or `test/test-a38-guard.sh` (the A38 guard workflow and its
   manifest) for every behaviour the pull request changes.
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
- No magic booleans. Configuration via environment variables, not hardcoded
  values.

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
never reaches this process is not E2E of this layer. Reviewers must not
merge a change to an offered function until that E2E exists (any branch of
the named public repo).

## Development and release workflow

This repository applies the rule "DFX – Verbindlicher Entwicklungs- und
Freigabeworkflow" (DFX binding development and release workflow) of the DFX
team rule set. Its binding core, which applies here as written below except
where the paragraphs after this list keep an older rule in force or stop the
AI agent until the owner decides:

- Development, deployment and feature activation are separate steps.
- Every new feature is defined explicitly in the versioned feature
  configuration of the repository, for every environment: on in Develop, off
  in Staging and Production. A missing entry is not allowed. Staging and
  Production carry the same feature configuration, except for a temporary
  difference during an explicitly ordered release, to test the coming change
  on Staging.
- A feature is safe to merge and deploy while it is off, in frontend, backend,
  API and background processes. Existing behaviour does not change
  unintentionally.
- Activating or deactivating an existing feature is a pull request of its own
  that changes only the feature configuration it needs: no code, bug fixes,
  refactorings or unrelated configuration. Configuration changes go through
  GitHub and need a merge. An AI agent prepares such a pull request only after
  an explicit order of a person; it never decides on an activation itself.
- The AI agent develops and tests a feature locally, merges its pull request
  into `develop` (feature on) and tests it on Develop. After passing tests it
  merges `develop` into `staging` (feature off), tests on Staging that the
  feature is really off and has no unintended effect, runs regression tests of
  the existing functions, and then reports to a person that the change is
  ready for Production. The steps up to Staging run on its own within its
  existing permissions.
- An activation follows the same path: a person orders it explicitly, the AI
  agent opens the isolated pull request with the configuration change for
  Staging and Production, merges it into `develop` (no new function test
  there, the feature is already on and tested) and then into `staging`,
  tests the activated function and runs regression tests on Staging, and
  reports that the activation is ready for Production.
- After a failed test an AI agent neither moves on to the next release stage
  nor reports the change or the activation as ready for Production; on errors
  it gives no release recommendation.
- Only a person merges into production; only that merge activates a feature in
  Production.
- Technical enforcement of this rule through GitHub permissions and CI checks,
  and the test procedure for a deactivation, are still open.

**Feature configuration files of this repository:** none. This process has no
versioned feature configuration. Its settings are environment variables of the
deployment environment (README.md), and their values per environment are not
in this repository. Most are connection and runtime settings, and
`FRONT_API_EXIT_AFTER_BOOT` is for the coverage run only (README.md), but two
of them switch a function in effect: while `WALLET_API_URL` is unset or not a
valid URL, the wallet paths that README.md describes answer `503`; while
`SQL_HOST` is set (with `SQL_PORT`, `SQL_DB`, `SQL_USERNAME` and
`SQL_PASSWORD`; without them the process does not start), a cache miss on
`/v1/country` and `/v1/language` is read from Postgres (`503` when that read
fails), while it is unset such a miss answers `503`. A third switch lies
outside this repository: which nested GET paths under a listed prefix this
process answers itself follows the upstream's swagger snapshot. These switches
are not versioned and can change in any environment, Production included,
without a pull request or a merge, so this differs from the rule; whether
Staging and Production have the same values for them cannot be checked from
this repository. Naming & code style asks for configuration through environment
variables, not hardcoded values. Whether a versioned feature configuration
file fits that rule is for the owner to decide; that open question does not
lift the rule's requirement for an entry. Until the owner decides, a change
that adds a new feature cannot meet the rule here, because it needs an entry
the repository cannot hold: the AI agent does not merge such a change into
`develop` and reports to a person. An ordered activation or deactivation
cannot be a configuration pull request either: the AI agent stops and
reports.

**Branches and environments as configured in `.github/workflows`:**

| Environment | Branch | What publishes its image |
|---|---|---|
| Develop | `develop` | push to `develop`: `front-api DEV` publishes `:beta` |
| Staging | `staging` | push to `main`: `staging-from-main.yml` fast-forwards `staging` to the new `main` head, then `front-api STG` publishes `:stg`; `front-api STG` also runs on any other push to `staging` |
| Production | `main` | push to `main`: `front-api PRD` publishes `:latest` |

These workflows run only while GitHub Actions are enabled for this
repository. While they are disabled, no image tag is published and no check
runs, so the AI agent cannot test on Develop either; it reports that and moves
on to no further stage. Each image workflow notifies the deployment
environment only while `DISPATCH_TOKEN` and `DISPATCH_REPO` are set; otherwise
it ends green with a warning, so a published tag does not show that an
environment runs it, and `/version` reports a fixed `commit` value, not the
build. A test on Develop therefore does not show by itself that it ran against
the merged commit; the AI agent does not count it as passed for that commit
without that proof and reports that. Each of the three image workflows can
also be started by hand (`workflow_dispatch`); only `front-api STG` checks its
branch. The check `Main only from develop` fails a pull request into `main`
whose head is not this repository's `develop`; it blocks a merge only where
GitHub settings require it, which are not in the repository's files.
Git & PRs allows only the automatic release pull request into `main`.

This flow differs from the rule. The rule merges `develop` into `staging` and
tests a change on Staging before a person merges it into production. Here
Git & PRs lets only `staging-from-main.yml` move `staging`, so `staging` takes
a commit only after it is on `main` and the `:stg` image holds what `main`
holds (or an older head). Only the written rules (Git & PRs, README.md
"Images", REVIEW.md item 8) state that older rule; no workflow enforces it: no
workflow prevents a direct push to `staging` or a pull request into it,
`front-api STG` publishes such a push or merge as `:stg`, and
`staging-from-main.yml` rejects such a `staging` on the next push to `main`
only when it has diverged from that `main` head or holds commits that are not
on `main`; a pushed commit that later becomes part of `main` is fast-forwarded
without an error. Git & PRs lets no pull request target `staging`, and no
stage between Develop and Production runs an unreleased change with its
feature off. The AI agent therefore cannot run the Staging step of the rule
here: it reports that and does not report a change as ready for Production
on the rule's terms. A manual run of `front-api PRD` or `front-api DEV`
publishes its tag from any branch without a merge, so the production tag is
not tied to a merge into `main` by a person. No workflow prevents a direct
push to `main`, which publishes `:latest` too, and `Main only from develop`
checks only the head branch, not who merges; whether only a person can merge
into `main` depends on GitHub settings of the repository, which are not in
its files.

Where this section and an older rule of this file, [REVIEW.md](REVIEW.md) or
[README.md](README.md) differ (what moves `staging` and from which branch, the
release path from `develop` to `main`, configuration through environment
variables), the older rule stays in force until the owner decides; for a merge
such a rule reserves for a person, the AI agent stops and reports, and a
person merges.
