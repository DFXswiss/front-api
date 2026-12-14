#!/usr/bin/env bash
# local one-command start (stub + process)          local_start
# Pin test + 100% coverage gate for production JS (c8).
#
# Arms:
#   local one-command start (stub + process)          local_start
#   listed path with Authorization or a query is forwarded  listed_auth_query_forward
#   a path outside the allowlist is forwarded        unknown_forward
#   a client that left logs no proxy error; a refused backend does  client_gone_quiet
#   a closed reused upstream connection: GET sent again, PUT not  stale_socket_retry
#   expired GET /v1/asset after TTL → 503            ttl_expire
#   200 with an empty upstream body is cached        empty_body_cache
#   /version reports upstreams from background probe  upstream_status
#   default CACHE_TTL_MS is 5 minutes                cache_ttl_default
#   attachRequestTimeout on background refresh only  refresh_timeout
#   no in-memory special-case book / stale cache     quotes_gone
#   known GET ≤ 100ms; unknown is forwarded          max_response_100
#   known miss is 503 not served                     known_local
#   nested path not fillable here is forwarded       nested_unfillable_forward
#   method x Authorization x query x path x swagger table  routing_matrix
#   unsafe path → 400; route on the forwarded path   path_canonical
#   X-Forwarded-For from the socket, client copy off  forwarded_for
#   c8 100% lines/functions/branches/statements      coverage_100
#   c8 --all includes every new production .js file  coverage_all
#   versioned feature configuration selected at boot  feature_config
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/.." && pwd)
server_js="$repo_root/server.js"
test_js="$repo_root/test/server.test.js"
wf="$repo_root/.github/workflows/test.yml"
pkg="$repo_root/package.json"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[ -f "$server_js" ] || fail "missing: $server_js"
[ -f "$test_js" ] || fail "missing: $test_js"
grep -q 'function isServedPath' "$server_js" || fail "isServedPath missing"
grep -q 'if (!isServedPath(p)) continue' "$server_js" || fail "swagger snapshot must allowlist served paths"
if grep -q 'low.includes' "$server_js"; then
  fail "swagger snapshot must not denylist unserved routes"
fi
for banned in quoteBook refreshQuoteBook QUOTE_BOOK_REFRESH RAM_GET_PATHS scaleQuote isQuoteFresh pairKey rememberQuote EXACT_PUT_PATHS QUOTE_TTL_MS; do
  if grep -q "$banned" "$server_js"; then
    fail "quotes_gone: server.js must not contain $banned"
  fi
done
if grep -qE "x-front-api': 'stale'|\"x-front-api\": \"stale\"" "$server_js"; then
  fail "quotes_gone: server.js must not serve stale cache"
fi
grep -Fq 'attachRequestTimeout(req, REQUEST_TIMEOUT_MS, () => {' "$server_js" || fail "refresh_timeout: background outbound requests must use attachRequestTimeout"
[ "$(grep -c 'attachRequestTimeout(' "$server_js")" -eq 2 ] || fail "refresh_timeout: attachRequestTimeout must have one definition and one background call only"
grep -q 'unknown_forward' "$test_js" || fail "unknown_forward: pin missing"
grep -Fq "if (!isClientGone) console.error('proxy error', req.method, route, detail, err.message);" "$server_js" || fail "client_gone_quiet: a proxy error must be logged only while the client is still there"
grep -Fq "const RETRY_METHODS = ['GET', 'HEAD', 'OPTIONS'];" "$server_js" || fail "stale_socket_retry: only methods without a body may be sent again"
grep -Fq 'http.request(isRetry ? { ...opts, agent: false } : opts' "$server_js" || fail "stale_socket_retry: the retry must take a new connection"
grep -q 'stale_socket_retry' "$test_js" || fail "stale_socket_retry: pin missing"
grep -Fq 'if (!res.writableEnded) isClientGone = true;' "$server_js" || fail "client_gone_quiet: a response closed before it ended must mark the client gone"
grep -q 'client_gone_quiet' "$test_js" || fail "client_gone_quiet: pin missing"
grep -q 'isWalletPath' "$test_js" || fail "wallet_forward: pin missing"
grep -Fq 'wallet-api unavailable' "$test_js" || fail "wallet_forward: 503 pin missing"
grep -Fq 'wallet-api unavailable' "$server_js" || fail "wallet_forward: 503 production pin missing"
grep -Fq ", 'wallet'," "$server_js" || fail "wallet_forward: via pin missing"
grep -q 'function proxyWallet' "$server_js" || fail "wallet_forward: proxy missing"
grep -Fq "path === '/v1/wallet'" "$server_js" || fail "wallet_forward: path missing"
grep -Fq "path.startsWith('/v1/wallet/')" "$server_js" || fail "wallet_forward: prefix missing"
grep -Fq "split('?')[0].toLowerCase();" "$server_js" || fail "path_canonical: wallet decision must be case-insensitive"
grep -q 'function canonicalRequestTarget' "$server_js" || fail "path_canonical: canonical target helper missing"
grep -q 'function isSafePath' "$server_js" || fail "path_canonical: safe path check missing"
grep -Fq 'const ENCODED_SEPARATOR = /%(2f|2e|5c)/i;' "$server_js" || fail "path_canonical: %2f/%2e/%5c in any case must be rejected"
grep -Fq "if (!path.startsWith('/')) return false;" "$server_js" || fail "path_canonical: absolute request targets must be rejected"
grep -Fq "if (path.includes('//')) return false;" "$server_js" || fail "path_canonical: // must be rejected"
grep -Fq "if (path.includes('\\\\')) return false;" "$server_js" || fail "path_canonical: backslash must be rejected"
grep -Fq "if (path.includes('#')) return false;" "$server_js" || fail "path_canonical: # must be rejected"
grep -Fq "if (path.includes(';')) return false;" "$server_js" || fail "path_canonical: ; must be rejected"
grep -Fq "const PATH_CHARS = /^[A-Za-z0-9\\-._~!\$&'()*+,=:@%/]*\$/;" "$server_js" || fail "path_canonical: only RFC 3986 path characters without ; may pass"
grep -Fq 'if (!PATH_CHARS.test(path)) return false;' "$server_js" || fail "path_canonical: isSafePath must reject characters outside the path set"
grep -Fq "if (ENCODED_SEPARATOR.test(path)) return false;" "$server_js" || fail "path_canonical: isSafePath must reject encoded separators"
grep -Fq "segment !== '.' && segment !== '..'" "$server_js" || fail "path_canonical: dot segments must be rejected"
grep -Fq 'const MALFORMED_ESCAPE = /%(?![0-9A-Fa-f]{2})/;' "$server_js" || fail "path_canonical: a % without two hex digits must be rejected"
grep -Fq 'if (MALFORMED_ESCAPE.test(path)) return false;' "$server_js" || fail "path_canonical: isSafePath must reject malformed escapes"
grep -Fq 'if (!isSafePath(path) || !isSafePath(decoded) || hasUnreservedEscape(decoded)) return null;' "$server_js" || fail "path_canonical: decoded path must be checked again and decoded exactly once"
grep -Fq "message: 'invalid path'" "$server_js" || fail "path_canonical: 400 JSON body missing"
grep -q 'function applyCanonicalTarget' "$server_js" || fail "path_canonical: single canonical target step missing"
grep -Fq 'const canonicalTarget = canonicalRequestTarget(req.url);' "$server_js" || fail "path_canonical: check must run before routing"
grep -Fq 'req.url = canonicalTarget;' "$server_js" || fail "path_canonical: routing and forwarding must use the same target"
[ "$(grep -cF 'canonicalRequestTarget(req.url)' "$server_js")" = 1 ] || fail "path_canonical: request targets are checked in exactly one place"
if ! awk '/^const server = http.createServer/,/^}\);$/' "$server_js" | head -n 3 | grep -Fq 'applyCanonicalTarget(req)'; then
  fail "path_canonical: the path check must be the first step of the request handler"
fi
if ! awk '/server.on\('\''upgrade'\''/,/^}\);$/' "$server_js" | head -n 4 | grep -Fq 'applyCanonicalTarget(req)'; then
  fail "path_canonical: the path check must be the first step of the upgrade handler"
fi
if grep -Fq "(url ?? '/').split('?')[0].toLowerCase()" "$server_js" || grep -Fq "req.url ?? '/'" "$server_js"; then
  fail "path_canonical: routing after applyCanonicalTarget must not re-add a missing-url fallback"
fi
grep -q 'path_canonical' "$test_js" || fail "path_canonical: pin missing"
grep -Fq "'/v1/%%377allet/config'" "$test_js" || fail "path_canonical: decode-built wallet escape test missing"
grep -Fq "'/v1/%%361sset'" "$test_js" || fail "path_canonical: decode-built listed escape test missing"
grep -Fq "'/v1/wallet#x'" "$test_js" || fail "path_canonical: fragment wallet test missing"
grep -Fq "'/v1/asset#'" "$test_js" || fail "path_canonical: fragment listed test missing"
grep -Fq "'/v1/wallet;x'" "$test_js" || fail "path_canonical: path parameter wallet test missing"
grep -Fq "upgrade X-Forwarded-For from socket" "$test_js" || fail "forwarded_for: upgrade header test missing"
grep -Fq "const CLIENT_FORWARDING_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded'];" "$server_js" || fail "forwarded_for: client forwarding headers must be dropped"
grep -Fq "headers['x-forwarded-for'] = remoteAddress;" "$server_js" || fail "forwarded_for: X-Forwarded-For must come from the socket"
if grep -qi "delete headers\['cf-connecting-ip'\]" "$server_js"; then
  fail "forwarded_for: CF-Connecting-IP must pass unchanged"
fi
[ "$(grep -cF 'headers: forwardHeaders(req, target.host),' "$server_js")" = 2 ] || fail "forwarded_for: backend and wallet forwarding must both use forwardHeaders"
if ! awk '/server.on\('\''upgrade'\''/,/^}\);$/' "$server_js" | grep -Fq 'const headers = forwardHeaders(req, target.host);'; then
  fail "forwarded_for: the upgrade tunnel must build its headers with forwardHeaders"
fi
if grep -Fq '...req.headers, host: target.host' "$server_js"; then
  fail "forwarded_for: no forwarded request may copy the client headers past forwardHeaders"
fi
grep -q 'forwarded_for' "$test_js" || fail "forwarded_for: pin missing"
grep -Fq 'never named' "$repo_root/CONTRIBUTING.md" || fail "unknown_forward: CONTRIBUTING must forbid naming unknown routes"
grep -Fq 'maxMs === undefined ? 100 : maxMs' "$test_js" || fail "known_local: helper 100ms cap is known routes only"
grep -q 'ttl_expire' "$test_js" || fail "ttl_expire: pin missing"
grep -Fq "CACHE_TTL_MS = '2000'" "$test_js" || fail "ttl_expire: CACHE_TTL_MS pin missing"
grep -Fq 'empty: true' "$server_js" || fail "empty_body_cache: empty upstream body must be cached as empty"
grep -Fq 'orFallback(process.env.CACHE_TTL_MS, 300000)' "$server_js" || fail "cache_ttl_default: 5 minutes missing"
grep -q 'upstream_status' "$test_js" || fail "upstream_status: pin missing"
grep -Fq 'orFallback(process.env.UPSTREAM_STALE_MS, 30000)' "$server_js" || fail "upstream_status: stale default missing"
grep -Fq 'orFallback(process.env.UPSTREAM_CHECK_INTERVAL_MS, 10000)' "$server_js" || fail "upstream_status: interval default missing"
grep -Fq "{ name: 'backend', url: BACKEND }," "$server_js" || fail "upstream_status: backend check missing"
grep -Fq "getUpstreamJson(check.url, '/version')" "$server_js" || fail "upstream_status: probe must read the upstream /version"
grep -Fq 'setInterval(checkUpstreams, UPSTREAM_CHECK_INTERVAL_MS).unref();' "$server_js" || fail "upstream_status: probe must run in the background"

c8rc="$repo_root/.c8rc.json"
[ -f "$c8rc" ] || fail "coverage_100: missing .c8rc.json"
grep -q '"lines": 100' "$c8rc" || fail "coverage_100: lines 100 missing from .c8rc.json"
grep -q '"functions": 100' "$c8rc" || fail "coverage_100: functions 100 missing from .c8rc.json"
grep -q '"branches": 100' "$c8rc" || fail "coverage_100: branches 100 missing from .c8rc.json"
grep -q '"statements": 100' "$c8rc" || fail "coverage_100: statements 100 missing from .c8rc.json"
grep -q '"all": true' "$c8rc" || fail "coverage_all: all missing from .c8rc.json"
grep -Fq '"**/*.js"' "$c8rc" || fail "coverage_all: include **/*.js missing from .c8rc.json"
grep -Fq '"test/**"' "$c8rc" || fail "coverage_all: test exclude missing from .c8rc.json"
grep -Fq '"coverage/**"' "$c8rc" || fail "coverage_all: coverage exclude missing from .c8rc.json"
grep -Fq '"node_modules/**"' "$c8rc" || fail "coverage_all: node_modules exclude missing from .c8rc.json"
if grep -q 'server.js' "$c8rc"; then
  fail "coverage_all: production server.js must not be excluded"
fi
grep -q '"c8"' "$pkg" || fail "coverage_100: c8 missing from package.json"
grep -q 'npm ci' "$wf" || fail "coverage_100: CI must npm ci"
grep -q 'package-lock.json' "$repo_root/Dockerfile" || fail "coverage_100: image must use lockfile"
grep -q 'npm ci --omit=dev' "$repo_root/Dockerfile" || fail "coverage_100: image must npm ci omit dev"
grep -q 'require.main === module' "$server_js" || fail "boot only when main"
grep -Fq 'MAX_RESPONSE_MS = 100' "$server_js" || fail "max_response_100: constant missing"
grep -q 'response deadline exceeded' "$server_js" || fail "max_response_100: deadline 503 missing"
grep -Fq 'REQUEST_TIMEOUT_MS = outboundTimeoutMs(' "$server_js" || fail "max_response_100: REQUEST_TIMEOUT_MS must cap at MAX_RESPONSE_MS"
grep -Fq 'if (!Number.isFinite(n) || n <= 0)' "$server_js" || fail "max_response_100: outbound timeout 0/NaN must not disable the cap"
grep -q 'connectionTimeoutMillis: 90' "$server_js" || fail "max_response_100: pool acquire must not outlive the deadline"
grep -Fq 'orFallback(process.env.REQUEST_TIMEOUT_MS, MAX_RESPONSE_MS)' "$server_js" || fail "REQUEST_TIMEOUT_MS default cap"
grep -q 'attachResponseBudget(req, res)' "$server_js" || fail "max_response_100: inbound budget missing on known routes"
grep -q 'function isKnownLocalRequest' "$server_js" || fail "known_local: must distinguish known GET routes from unknown"
if ! grep -q 'function proxy' "$server_js"; then
  fail "unknown_forward: unknown requests must be forwarded"
fi
grep -q 'req.pipe' "$server_js" || fail "unknown_forward: must pipe unknown requests outbound"
grep -q 'net.connect' "$server_js" || fail "unknown_forward: upgrades must be tunnelled"
if ! awk '/server.on\('\''upgrade'\''/,/^}\);$/' "$server_js" | grep -q 'isKnownLocalRequest'; then
  fail "known_local: listed upgrades must not be tunnelled"
fi
grep -Fq 'ERROR response exceeded' "$server_js" || fail "max_response_100: production must ERROR-log a deadline miss"
grep -q "SET statement_timeout TO 90" "$server_js" || fail "max_response_100: pool queries must not outlive the deadline"
grep -q 'limit - 10' "$server_js" || fail "max_response_100: fire before 100ms so the 503 still finishes in budget"
grep -Fq 'if (!canWrite(res)) return;' "$server_js" || fail "max_response_100: writers must refuse after the deadline"
grep -Fq 'if (!res.destroyed) req.destroy();' "$server_js" || fail "max_response_100: deadline must cut an unfinished drain"
grep -Fq "connection: 'close'" "$server_js" || fail "max_response_100: deadline 503 must close the connection"
grep -q 'function rejectUnserved' "$server_js" || fail "known_local: uncached known GETs must 503 not served"
grep -q 'refreshCache' "$server_js" || fail "known_local: GET cache must fill off the request path"
grep -Fq "GET /v1/statistic/status" "$server_js" || fail "known_local: statistic status must fan-out from the list root"
grep -q 'function embeddedStatisticStatus' "$server_js" || fail "known_local: statistic status fan-out helper missing"
grep -Fq "location: 'swagger'" "$server_js" || fail "known_local: GET / must 302 to swagger"
grep -Fq 'const roots = [...CACHE_PREFIXES];' "$server_js" || fail "known_local: background refresh must not include GET /"
grep -q 'function cacheRefreshPaths' "$server_js" || fail "known_local: GET cache refresh set must include roots and listed swagger paths"
grep -Fq "req.method !== 'GET' && req.method !== 'HEAD'" "$server_js" || fail "known_local: GET and HEAD must be listed and cacheable"
grep -Fq "startsWith(prefix + '/')" "$server_js" || fail "known_local: CACHE_PREFIXES must scope nested paths for the swagger allowlist"
grep -q 'function isLocallyFilledPath' "$server_js" || fail "nested_unfillable_forward: listed check must be limited to paths this process can fill"
grep -Fq 'return isLocallyFilledPath(url);' "$server_js" || fail "nested_unfillable_forward: isKnownLocalRequest must use isLocallyFilledPath"
grep -Fq 'return swaggerListsGet(p);' "$server_js" || fail "nested_unfillable_forward: nested paths are listed only from the loaded swagger snapshot"
grep -Fq "'/v1/statistic/status'," "$server_js" || fail "nested_unfillable_forward: derived statistic status must be enumerated"
grep -q 'nested_unfillable_forward' "$test_js" || fail "nested_unfillable_forward: pin missing"
grep -Fq 'otherwise forwarded' "$repo_root/README.md" || fail "nested_unfillable_forward: README must say unfillable nested paths are forwarded"
grep -Fq 'otherwise forwarded' "$repo_root/CONTRIBUTING.md" || fail "nested_unfillable_forward: CONTRIBUTING must say unfillable nested paths are forwarded"
grep -Fq 'if (req.headers.authorization !== undefined) return false;' "$server_js" || fail "listed_auth_query_forward: any Authorization header must make a listed request unlisted"
grep -Fq "url.includes('?')" "$server_js" || fail "listed_auth_query_forward: a query string must make a listed request unlisted"
if grep -Fq 'function swaggerHtml' "$server_js"; then
  fail "listed_auth_query_forward: swagger HTML must not be served locally"
fi
if grep -Fq "'/v1/app'" "$server_js"; then
  fail "listed_auth_query_forward: /v1/app must not be listed"
fi
if grep -Fq 'return isCacheable(req)' "$server_js"; then
  fail "known_local: listed check must not reuse isCacheable"
fi
grep -Fq "const raw = url ?? '/';" "$server_js" || fail "path_canonical: the one missing-url fallback (in splitRequestTarget) must use ??"
grep -Fq "if (!isKnownLocalRequest(req))" "$server_js" || fail "known_local: budget must not wrap forwarded requests"
grep -Fq "forbidden** to" "$repo_root/CONTRIBUTING.md" || fail "known_local: CONTRIBUTING must forbid waiting on the backend for known routes"
grep -Fq "no** 100ms" "$repo_root/CONTRIBUTING.md" || fail "unknown_forward: CONTRIBUTING must say forwarded requests have no 100ms rule"
grep -Fq 'Those routes are **not** endpoints of this process; they belong to the upstream HTTP backend.' "$repo_root/CONTRIBUTING.md" || fail "unknown_forward: CONTRIBUTING process bullet must say those routes are not endpoints of this process"
grep -Fq 'Forwarding an unknown route does not make it a listed route.' "$repo_root/CONTRIBUTING.md" || fail "unknown_forward: CONTRIBUTING process bullet must say forwarding an unknown route does not list it"
grep -Fq 'Unlisted traffic is forwarded to the upstream HTTP backend and is **not** an endpoint of this process.' "$repo_root/README.md" || fail "unknown_forward: README must say unlisted routes are not this process"
grep -Fq 'Those routes belong to the upstream HTTP backend, not to this process.' "$repo_root/README.md" || fail "unknown_forward: README local-answers must say those routes belong to the upstream HTTP backend"
grep -Fq 'never forwarded' "$repo_root/README.md" || fail "known_local: README must say listed routes are never forwarded"
target_doc="$repo_root/docs/target.md"
test -f "$target_doc" || fail "target: docs/target.md missing"
grep -Fq 'docs/target.md' "$repo_root/README.md" || fail "target: README must link docs/target.md"
grep -Fq "Today, listed routes are answered here and unlisted traffic is forwarded. An endpoint keeps today's rules until that endpoint has moved." "$target_doc" || fail "target: today's rules stay until an endpoint moves"
grep -Fq 'Every customer API endpoint will be answered by this process.' "$target_doc" || fail "target: customer endpoints are answered here"
grep -Fq 'Endpoints move one at a time.' "$target_doc" || fail "target: endpoints move one at a time"
grep -Fq 'A customer endpoint does not stay on the upstream as the lasting place that answers it.' "$target_doc" || fail "target: a customer endpoint does not stay on the upstream"
grep -Fq 'Staff and operator tools are not customer endpoints.' "$target_doc" || fail "target: staff tools are not customer endpoints"
grep -Fq 'This repository does not name them.' "$target_doc" || fail "target: staff tools are not named"
grep -Fq 'They move later to a separate staff API, which is not this process.' "$target_doc" || fail "target: staff tools move to a separate staff API"
grep -Fq 'This process reads and writes the backend database directly.' "$target_doc" || fail "target: direct database access"
grep -Fq 'There is no read copy per instance and no write log.' "$target_doc" || fail "target: no read copy and no write log"
grep -Fq 'A write that changes only rows of this database and fits in the time budget is done in the request itself' "$target_doc" || fail "target: fast local writes are synchronous"
grep -Fq 'The call validates the request and stores a command in the database in the same transaction, and answers at once with the ID of that command.' "$target_doc" || fail "target: slow or external work becomes a command"
grep -Fq 'A client sends an idempotency key, so a retry never runs a command twice.' "$target_doc" || fail "target: commands are idempotent"
grep -Fq 'The worker, a background process of the backend, executes each command once and stores its result in the database.' "$target_doc" || fail "target: the worker executes each command once"
grep -Fq 'This process never calls an outside service.' "$target_doc" || fail "target: no outside call from this process"
grep -Fq 'Money moves only when the worker executes a command.' "$target_doc" || fail "target: money moves only in the worker"
grep -Fq 'A client follows its command through two generic endpoints of this process, the same for every command.' "$target_doc" || fail "target: one generic status and wait endpoint"
grep -Fq 'A customer call finishes within 100 ms.' "$target_doc" || fail "target: customer calls finish within 100 ms"
grep -Fq 'The call needs only this process and the database.' "$target_doc" || fail "target: calls need only this process and the database"
grep -Fq 'It does not wait on the upstream for that answer.' "$target_doc" || fail "target: the call does not wait on the upstream"
grep -Fq 'A route that stays open while it waits for an event is allowed only as a wait endpoint under the wait-endpoint exception on the front page.' "$target_doc" || fail "target: waiting only under the wait-endpoint exception"
grep -Fq 'An update of the backend or of the worker is not visible to the customer.' "$target_doc" || fail "target: backend and worker updates are invisible to customers"
grep -Fq 'While the worker is down, a new command stays in the database as `pending` and is executed when the worker runs again.' "$target_doc" || fail "target: commands wait for the worker"
grep -Fq 'What one endpoint does when such a value is too old is decided by that endpoint' "$target_doc" || fail "target: each endpoint decides about stale values"
grep -Fq 'A restart of the database itself stays visible to customers.' "$target_doc" || fail "target: a database restart stays visible"
grep -Fq 'Two instances of this process come later' "$target_doc" || fail "target: two instances come later"
grep -Fq 'if one instance restarts, the other keeps answering.' "$target_doc" || fail "target: the other instance keeps answering"
for gone in 'Two instances of this process run at the same time.' 'The read copy is a full copy of the upstream database.' 'The write log only accepts commands.' 'A sync carries those rows to the upstream.' 'The call reads and writes only the local databases on the machine where this process runs.' 'An update or an outage of the upstream or of the worker is not visible to the customer.'; do
  if grep -Fq "$gone" "$target_doc"; then
    fail "target: superseded sentence still present: $gone"
  fi
done
grep -Fq 'must **never wait** on `BACKEND_URL`' "$repo_root/CONTRIBUTING.md" || fail "known_local: listed requests must never wait on BACKEND_URL"
grep -Fq 'Forwarding a listed route is a hard fail' "$repo_root/REVIEW.md" || fail "known_local: REVIEW must fail listed forwarding"
grep -q 'Unknown routes' "$repo_root/REVIEW.md" || fail "unknown_forward: REVIEW must require forwarding unknown routes"
grep -Fq 'They are not endpoints of this process; they belong to the upstream HTTP backend.' "$repo_root/REVIEW.md" || fail "unknown_forward: REVIEW must say unknown routes are not endpoints of this process"
grep -q 'forbidden' "$repo_root/CONTRIBUTING.md" || fail "max_response_100: CONTRIBUTING must forbid code that cannot meet 100ms on known routes"
grep -q 'ERROR' "$repo_root/CONTRIBUTING.md" || fail "max_response_100: CONTRIBUTING must require an ERROR log on a deadline miss"
grep -q 'FRONT_API_EXIT_AFTER_BOOT=1' "$repo_root/test/run-main-coverage.sh" || fail "coverage_100: require.main collection missing"
grep -q 'coverage:report' "$pkg" || fail "coverage_100: coverage:report script missing"
grep -q -- '--check-coverage' "$pkg" || fail "coverage_100: check-coverage missing from package.json"

grep -Fq '"start": "node scripts/start-local.js"' "$repo_root/package.json" || fail "local_start: package.json must define npm start"
test -f "$repo_root/scripts/start-local.js" || fail "local_start: scripts/start-local.js missing"
test -f "$repo_root/scripts/local-backend.js" || fail "local_start: scripts/local-backend.js missing"
grep -Fq '"scripts/**"' "$repo_root/.c8rc.json" || fail "local_start: scripts must be excluded from production coverage"
if grep -q 'server.js' "$repo_root/.c8rc.json"; then fail "coverage_all: production server.js must not be excluded"; fi
if grep -q scripts "$repo_root/Dockerfile"; then fail "local_start: Dockerfile must not copy scripts/"; fi
grep -Fq 'npm start' "$repo_root/README.md" || fail "local_start: README must document npm start"
grep -Fq 'npm start' "$repo_root/CONTRIBUTING.md" || fail "local_start: CONTRIBUTING must document npm start"
grep -Fq 'scripts/**' "$repo_root/CONTRIBUTING.md" || fail "local_start: CONTRIBUTING must document scripts coverage"
if grep -Eq 'createLocalBackend|shouldStartLocalBackend|applyLocalDefaults' "$repo_root/server.js"; then
  fail "local_start: stub helpers must not be added to production server.js"
fi
test -f "$repo_root/test/local-start.test.js" || fail "local_start: test/local-start.test.js missing"

features_js="$repo_root/features.js"
features_test="$repo_root/test/features.test.js"
test -f "$features_js" || fail "feature_config: features.js missing"
test -f "$features_test" || fail "feature_config: test/features.test.js missing"
for env in loc dev stg prd; do
  test -f "$repo_root/config/features/${env}.json" || fail "feature_config: config/features/${env}.json missing"
done
grep -Fq "const FEATURE_ENVIRONMENTS = ['loc', 'dev', 'stg', 'prd'];" "$features_js" || fail "feature_config: environment list changed"
grep -Fq 'selectFeatureConfig(process.env.FEATURE_ENV)' "$server_js" || fail "feature_config: server.js must select the configuration once from FEATURE_ENV"
[ "$(grep -c 'selectFeatureConfig(' "$server_js")" -eq 1 ] || fail "feature_config: server.js must select the configuration exactly once"
[ "$(grep -c 'createFeatureAccessor(' "$server_js")" -eq 1 ] || fail "feature_config: server.js must create exactly one accessor"
if grep -Eq 'config/features|readFeatureConfig|readFileSync' "$server_js"; then
  fail "feature_config: server.js must read switches only through the accessor, never the files"
fi
grep -Fq 'COPY package.json package-lock.json server.js features.js ./' "$repo_root/Dockerfile" || fail "feature_config: image must contain features.js"
grep -Fxq 'COPY config/features ./config/features' "$repo_root/Dockerfile" || fail "feature_config: image must contain config/features"
if grep -Eq '^config|^features' "$repo_root/.dockerignore"; then
  fail "feature_config: .dockerignore must not drop the feature configuration"
fi
grep -Fq '`FEATURE_ENV`' "$repo_root/README.md" || fail "feature_config: README must name FEATURE_ENV"
grep -Fq 'the DFX feature configuration model' "$repo_root/CONTRIBUTING.md" || fail "feature_config: CONTRIBUTING must describe the feature configuration"

cd "$repo_root"
if [ ! -d node_modules/c8 ]; then
  npm ci
fi

npx c8 --reporter=text --reporter=text-summary node test/server.test.js || fail "server tests failed"

bash "$repo_root/test/run-main-coverage.sh" || fail "require.main coverage run failed"

npx c8 --clean=false --reporter=none node test/features.test.js || fail "feature_config: node test/features.test.js failed"

npm run coverage:report || fail "coverage 100% gate failed"

node "$repo_root/test/local-start.test.js" || fail "local_start: node test/local-start.test.js failed"

node "$repo_root/test/routing-matrix.test.js" || fail "routing_matrix: node test/routing-matrix.test.js failed"

echo "ok front-api server.js"
