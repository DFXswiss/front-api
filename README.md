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

Optional: `PORT` (3000), `BIND` (`0.0.0.0`), `CACHE_TTL_MS` (default 300000), `CACHE_MAX`, `REQUEST_TIMEOUT_MS` (capped at 100; default 100), `SQL_HOST` / `SQL_PORT` / `SQL_DB` / `SQL_USERNAME` / `SQL_PASSWORD` / `SQL_SSL`. `FRONT_API_EXIT_AFTER_BOOT=1` is for the coverage collection run only: the process exits shortly after listen.

## Local answers

- `GET`/`HEAD /` — answered locally with 302 `Location: swagger`; HEAD has an empty body
- `GET`/`HEAD /version` — answered locally (JSON, or HTML when `Accept` includes `text/html`); HEAD has an empty body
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
`/v1/wallet` and paths under `/v1/wallet/` are forwarded to `WALLET_API_URL`, or answered 503 when that URL is missing and not forwarded to `BACKEND_URL`. This prefix is matched without regard to case.

Every **known** HTTP response must finish within 100ms. Forwarding a known
route is forbidden because that cannot guarantee 100ms. A slower known
response is a hard bug: the process answers `503` `response deadline
exceeded`, emits an `ERROR` log, and CI fails.

## Request paths

Before routing, every HTTP request path is checked. The process answers `400` with the JSON body `{"statusCode": 400, "message": "invalid path"}` and forwards nothing when the path:

- does not start with `/` (for example an absolute request target `http://host/...`),
- contains `//`,
- has a `.` or `..` segment,
- contains `%2f`, `%2e` or `%5c` in any case,
- contains a backslash,
- contains a `#` (for example `/v1/wallet#x`, which an upstream reads as `/v1/wallet`),
- contains a `;` (for example `/v1/wallet;x`, which upstreams that strip path parameters read as `/v1/wallet`),
- contains any other character outside the RFC 3986 path characters (`A`–`Z`, `a`–`z`, `0`–`9`, `-`, `.`, `_`, `~`, `!`, `$`, `&`, `'`, `(`, `)`, `*`, `+`, `,`, `=`, `:`, `@`, `/`, `%`), for example a space, `[`, `]`, `|`, a control character or a non-ASCII character such as a no-break space; such characters must be percent-encoded,
- contains a `%` that is not followed by two hex digits (for example `%%377`).

A percent-encoded unreserved character (`A`–`Z`, `a`–`z`, `0`–`9`, `-`, `.`, `_`, `~`) is decoded once before routing, and the decoded path is checked again. The path is also rejected if the decoded path still holds an escape of an unreserved character, so no second decoding step by an upstream can turn the path into a different route. The local-or-forward decision and the wallet-or-backend decision are made on that path, and exactly that path is forwarded. The query string is not checked and is forwarded unchanged.

Upgrade requests (for example WebSocket) go through the same check. An upgrade with an invalid path is closed locally and is never tunnelled to `BACKEND_URL`.

## Forwarding headers

On every forwarded HTTP request, including upgrades tunnelled to `BACKEND_URL`, the client's `X-Forwarded-For`, `X-Real-IP` and `Forwarded` headers are removed, and `X-Forwarded-For` is set to the socket address of the connection. `CF-Connecting-IP` is forwarded unchanged.

## Images

Push to `develop` publishes `dfxswiss/front-api:beta` and the git SHA. Push to `main` publishes `dfxswiss/front-api:latest` and the git SHA. The `staging-from-main.yml` workflow fast-forwards `staging` to every new `main` head and then starts the STG build, which publishes `dfxswiss/front-api:stg` and the git SHA; nothing else moves `staging`, and pull requests never target it. After a successful push the workflow notifies the configured infrastructure repo (`DISPATCH_TOKEN` + `DISPATCH_REPO`). If those secrets are unset, the image is still published.

This repository does not describe a particular deployment environment.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Reviewers follow [REVIEW.md](REVIEW.md).
Every path this process answers itself is listed in [offered-routes.json](offered-routes.json)
with a public usage pointer and a frontend E2E pointer, or `unidentified: true`
plus a note when none is named.
