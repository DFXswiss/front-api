# front-api

**Wait-endpoint exception:** API endpoints whose purpose is to wait for an event or status change (including long polling) are exempt from the 100ms response deadline. Their HTTP request may remain open for that wait; it must not be cut off at 100ms or fail review or CI solely because of that duration. This exception applies to the response-deadline rules throughout this document. Every individual wait request must be logged with its actual waiting duration; the response-deadline exception does not remove this documentation duty. All other quality requirements remain applicable. It does not permit forwarding a known endpoint. This is a rule clarification; implementing wait endpoints is separate work.

Public HTTP layer in front of the DFX backend. Listed routes (`GET`/`HEAD /` 302 to swagger, `/version`, GET/HEAD cache, optional Postgres reads for country/language) are completed locally within 100ms, never forwarded, and never wait on `BACKEND_URL` for that client request. Background cache and swagger refresh may ping the upstream HTTP backend. Unlisted traffic is forwarded to the upstream HTTP backend and is **not** an endpoint of this process.

The target for customer endpoints is [docs/target.md](docs/target.md). That page does not change the rules on this page. An endpoint follows these rules until it has moved.

## Run

After cloning the repository, start the front API and its loopback-only HTTP stub with one command:

```bash
npm start
```

The default path needs no dependency installation: the start helpers use only the Node.js standard library, and `server.js` loads `pg` only when `SQL_HOST` is set. Run `npm ci` when you want to use the test suite.

By default, the front API listens on `http://127.0.0.1:3000` and the stub listens on `http://127.0.0.1:3004`. Set `BACKEND_URL` to use an upstream HTTP backend and skip the local stub:

```bash
BACKEND_URL=http://127.0.0.1:4000 npm start
```

Local start settings:

- `PORT` sets the front API port and defaults to `3000`.
- `BIND` sets the front API bind address and defaults to `127.0.0.1` for `npm start`.
- `LOCAL_BACKEND_PORT` sets the stub port and defaults to `3004`.

Direct production start does not create a stub and remains available with an explicit upstream HTTP backend:

```bash
BACKEND_URL=http://127.0.0.1:4000 node server.js
```

Direct `node server.js` continues to default `BIND` to `0.0.0.0`; the loopback bind default applies only to `npm start`.

Optional: `PORT` (3000), `BIND` (`0.0.0.0`), `CACHE_TTL_MS` (default 300000), `CACHE_MAX`, `REQUEST_TIMEOUT_MS` (capped at 100; default 100), `UPSTREAM_CHECK_INTERVAL_MS` (default 10000), `UPSTREAM_STALE_MS` (default 30000), `SQL_HOST` / `SQL_PORT` / `SQL_DB` / `SQL_USERNAME` / `SQL_PASSWORD` / `SQL_SSL`. `FRONT_API_EXIT_AFTER_BOOT=1` is for the coverage collection run only: the process exits shortly after listen.

`FEATURE_ENV` (`loc`, `dev`, `stg` or `prd`) selects the versioned feature configuration in `config/features/` once at boot; any other set value stops the boot. While it is unset or empty, every feature is off and the boot logs one line saying so. Feature switches live only in those files; connection settings and secrets such as `BACKEND_URL`, `WALLET_API_URL` and `SQL_*` stay environment variables. No feature exists yet. See [CONTRIBUTING.md](CONTRIBUTING.md), Development and release workflow.

## Local answers

- `GET`/`HEAD /` — answered locally with 302 `Location: swagger`; HEAD has an empty body
- `GET`/`HEAD /version` — answered locally (JSON, or HTML when `Accept` includes `text/html`); HEAD has an empty body. Its `upstreams` object has one entry per upstream (today `backend`, the upstream HTTP backend) with `status`, `commit`, `startedAt` and `seenAt` from a background probe of that upstream's `GET /version` every `UPSTREAM_CHECK_INTERVAL_MS`. `status` is `up` while the last successful probe is at most `UPSTREAM_STALE_MS` old, otherwise `down`; the `/version` response itself stays `200` and never waits on an upstream.
- GET/HEAD cache (default 5 minutes) for the public prefixes `/v1/asset`, `/v1/fiat`, `/v1/country`, `/v1/language`, `/v1/statistic`, `/v1/coin`, `/v1/setting`, `/v1/bank` (only without `Authorization` and without a query string). A nested path under these prefixes is listed only if it is known from the swagger snapshot (a `get` operation in a successfully loaded `/swagger-json`); otherwise forwarded to `BACKEND_URL`. Without a loaded swagger snapshot every nested path is forwarded. Nested `GET`/`HEAD /v1/statistic/status` is always listed and is answered from the cached list-root `status` object. HEAD follows the same local rules as GET and has an empty body.
- A `200` with an empty upstream body is cached and served as an empty `200`.
- Optional Postgres reads for `GET`/`HEAD /v1/country` and `GET`/`HEAD /v1/language` when `SQL_HOST` is set
- A GET/HEAD with `Authorization` or a query string is not listed and is forwarded to `BACKEND_URL`.

Only fresh cache hits are served for known GETs. The cache is filled in the
background, not during a client request. After the TTL the next known GET
is `503` `not served` until a background refresh succeeds — never an
expired cache body, never a live backend wait on that request.

Everything this process does not list is forwarded to `BACKEND_URL` with
no 100ms rule. Those routes belong to the upstream HTTP backend, not to this process.
This repository does not name them.
`/v1/wallet` and paths under `/v1/wallet/` are forwarded to `WALLET_API_URL`, or answered 503 when that URL is missing and not forwarded to `BACKEND_URL`.

Every **known** HTTP response must finish within 100ms. Forwarding a known
route is forbidden because that cannot guarantee 100ms. A slower known
response is a hard bug: the process answers `503` `response deadline
exceeded`, emits an `ERROR` log, and CI fails.

## Branches and releases

Pull requests always target `develop`.

- `develop` is the integration branch and deploys DEV only. Every feature pull request is merged here, and every push to it publishes the image tag `beta` (see Images).
- `staging` holds the release candidate for production and deploys STG only. It receives `develop` only through a release pull request, and every push to it publishes the image tag `stg`.
- `main` is production. It receives `staging` only through a release pull request, and every push to it publishes the production image.

Every deployment runs by itself after the merge, with no manual step or approval before the rollout: each branch builds one image and pushes its tag, and the DEV and STG hosts fetch their tag themselves (no workflow deploys to them).

The release path is `develop` → `staging` → `main`. Only the `Auto Release PR` workflow opens the release pull requests, as drafts (a push to `develop` opens `develop` → `staging`, a push to `staging` opens `staging` → `main`); no person and no AI agent opens one. An AI agent may merge a pull request into `develop` and the release pull request into `staging` once every merge condition of [CONTRIBUTING.md](CONTRIBUTING.md) (Git & PRs) is met on its current head: the required reviews passed with no blocking finding, the local CI report where A38 requires one, all required checks green, mergeable, signed commits, no unanswered review comment; for the release pull request into `staging` also its author is `github-actions[bot]` (the `Auto Release PR` workflow) and its head is this repository's `develop`, otherwise the agent does not merge it. Nothing takes that release pull request out of draft by itself: whoever merges it marks it ready once every other condition is met, which runs the check `Release source branch`. Only the owner merges the release pull request into `main`. The check `Release source branch` rejects a pull request into `staging` whose head is not this repository's `develop`, and one into `main` whose head is not this repository's `staging`; whether such a pull request is the automatic release PR is a reviewer check ([REVIEW.md](REVIEW.md), item 3).

## Images

One image build per branch. Push to `develop` builds and publishes `dfxswiss/front-api:beta` (DEV) and the git SHA; push to `staging` builds and publishes `dfxswiss/front-api:stg` (STG) and the git SHA. The DEV and STG workflows only build and push: they deploy nothing and notify nothing, and the DEV and STG hosts fetch their tag themselves. Push to `main` publishes `dfxswiss/front-api:latest` and the git SHA, then notifies the configured infrastructure repo (`DISPATCH_TOKEN` + `DISPATCH_REPO`); if those secrets are unset, the image is still published.

This repository does not describe a particular deployment environment.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Reviewers follow [REVIEW.md](REVIEW.md).
Every path this process answers itself is listed in [offered-routes.json](offered-routes.json)
with a public usage pointer and a frontend E2E pointer, or `unidentified: true`
plus a note when none is named.
