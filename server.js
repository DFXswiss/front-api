'use strict';

const http = require('http');
const net = require('net');
const { URL } = require('url');
const { selectFeatureConfig, createFeatureAccessor } = require('./features');
const {
  WALLET_LOGIN_METRICS_PATH,
  MAX_BODY_BYTES,
  BODY_TIMEOUT_MS,
  PREFLIGHT_HEADERS,
  checkedWalletLoginMetric,
  createRateLimiter,
} = require('./wallet-login-metrics');

function orFallback(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return value;
}

function backendPortFor(target) {
  return +(orFallback(target.port, target.protocol === 'https:' ? '443' : '80'));
}

if (!process.env.BACKEND_URL) {
  console.error('BACKEND_URL required');
  process.exit(1);
}
// Feature switches are selected once here, at boot. FEATURE_ENV unset keeps
// every feature off; an unknown value stops the boot.
let featureSelection;
try {
  featureSelection = selectFeatureConfig(process.env.FEATURE_ENV);
} catch (err) {
  console.error('feature config:', err.message);
  process.exit(1);
}
const FEATURE_ENV = featureSelection.env;
console.log(FEATURE_ENV === null ? 'feature config: FEATURE_ENV unset, every feature off' : 'feature config: ' + FEATURE_ENV);
const isFeatureEnabled = createFeatureAccessor(featureSelection.config);

const PORT = +(orFallback(process.env.PORT, 3000));
const BIND = orFallback(process.env.BIND, '0.0.0.0');
const BACKEND = process.env.BACKEND_URL;
const TTL_MS = +(orFallback(process.env.CACHE_TTL_MS, 300000));
const CACHE_MAX = +(orFallback(process.env.CACHE_MAX, 500));
const MAX_RESPONSE_MS = 100;
function outboundTimeoutMs(raw) {
  const n = +raw;
  if (!Number.isFinite(n) || n <= 0) return MAX_RESPONSE_MS;
  return Math.min(MAX_RESPONSE_MS, n);
}
const REQUEST_TIMEOUT_MS = outboundTimeoutMs(orFallback(process.env.REQUEST_TIMEOUT_MS, MAX_RESPONSE_MS));
const STARTED = new Date().toISOString();
const UPSTREAM_CHECK_INTERVAL_MS = +(orFallback(process.env.UPSTREAM_CHECK_INTERVAL_MS, 10000));
const UPSTREAM_STALE_MS = +(orFallback(process.env.UPSTREAM_STALE_MS, 30000));

// Upstreams whose GET /version is probed in the background and reported under
// `upstreams` in this process's own /version. Another upstream is one more
// entry here; the /version request itself never waits on any of them.
const UPSTREAM_CHECKS = [
  { name: 'backend', url: BACKEND },
];
const upstreamSeen = new Map();

// Public GET list roots this layer may answer from cache. A request with an
// Authorization header or a query string is forwarded, not answered from this
// cache.
const CACHE_PREFIXES = [
  '/v1/asset',
  '/v1/fiat',
  '/v1/country',
  '/v1/language',
  '/v1/statistic',
  '/v1/coin',
  '/v1/setting',
  '/v1/bank',
];

const cache = new Map();
let swaggerSpec = null;
let pool = null;

try {
  if (process.env.SQL_HOST) {
    if (!process.env.SQL_PORT || !process.env.SQL_DB || !process.env.SQL_USERNAME || process.env.SQL_PASSWORD === undefined) {
      console.error('SQL_HOST set but SQL_PORT/SQL_DB/SQL_USERNAME/SQL_PASSWORD missing');
      process.exit(1);
    }
    const { Pool } = require('pg');
    const sslOn = String(process.env.SQL_SSL || '') === 'true';
    pool = new Pool({
      host: process.env.SQL_HOST,
      port: +process.env.SQL_PORT,
      user: process.env.SQL_USERNAME,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB,
      ssl: sslOn ? { rejectUnauthorized: false } : false,
      max: 4,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 90,
    });
    pool.on('error', (err) => console.error('pg pool', err.message));
    attachPoolGuards(pool);
  }
} catch (err) {
  console.error('pg init failed:', err.message);
  process.exit(1);
}

function cacheKey(req) {
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  return method + ' ' + (req.url ?? '/').split('?')[0];
}

function isCacheable(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers.authorization) return false;
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/') return false;
  return isLocallyFilledPath(path);
}

function getCached(key) {
  return cache.get(key) || null;
}

function embeddedStatisticStatus(body) {
  try {
    const raw = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
    const json = JSON.parse(raw);
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    const nested = json.status;
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return null;
    return nested;
  } catch {
    return null;
  }
}

function putCache(key, status, headers, body) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { status, headers, body, exp: Date.now() + TTL_MS });
  if (key !== 'GET /v1/statistic' || status !== 200) return;
  const nested = embeddedStatisticStatus(body);
  if (!nested) {
    cache.delete('GET /v1/statistic/status');
    return;
  }
  putCache('GET /v1/statistic/status', 200, headers, Buffer.from(JSON.stringify(nested)));
}

function stringOrNull(value) {
  return typeof value === 'string' ? value : null;
}

// `up` only while the last successful probe is at most UPSTREAM_STALE_MS old.
function upstreamStatus(now) {
  const upstreams = {};
  for (const check of UPSTREAM_CHECKS) {
    const seen = upstreamSeen.get(check.name);
    const isFresh = seen !== undefined && now - seen.seenAt <= UPSTREAM_STALE_MS;
    upstreams[check.name] = {
      status: isFresh ? 'up' : 'down',
      commit: seen?.commit ?? null,
      startedAt: seen?.startedAt ?? null,
      seenAt: seen ? new Date(seen.seenAt).toISOString() : null,
    };
  }
  return upstreams;
}

function localVersion() {
  return { commit: 'front-api', startedAt: STARTED, upstreams: upstreamStatus(Date.now()) };
}

// Absolute deadline from the call, not socket inactivity: an upstream that
// trickles its body cannot stretch a background request past `ms`.
function attachRequestTimeout(req, ms, onTimeout) {
  const timer = setTimeout(onTimeout, ms);
  timer.unref();
  req.once('close', () => clearTimeout(timer));
}

function canWrite(res) {
  return !res.headersSent && !res.writableEnded && !res.destroyed;
}

function logDeadlineError(req) {
  console.error('ERROR response exceeded ' + MAX_RESPONSE_MS + 'ms', req.method, req.url);
}

function attachResponseBudget(req, res, budgetMs) {
  const asked = budgetMs === undefined ? MAX_RESPONSE_MS : budgetMs;
  const limit = Math.min(MAX_RESPONSE_MS, asked);
  const fireAt = Math.max(1, limit - 10);
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
  };
  const timer = setTimeout(() => {
    if (settled) return;
    logDeadlineError(req);
    if (!res.headersSent) {
      sendJson(res, 503, { statusCode: 503, message: 'response deadline exceeded', retryAfter: 1 }, 'local', {
        connection: 'close',
        'retry-after': '1',
      });
      return;
    }
    if (!res.destroyed) req.destroy();
  }, fireAt);
  const hard = setTimeout(() => {
    if (settled) return;
    logDeadlineError(req);
    if (!res.destroyed) req.destroy();
    finish();
  }, limit);
  timer.unref();
  hard.unref();
  res.on('finish', finish);
  res.on('close', finish);
  return true;
}

function onPoolConnect(client) {
  return client.query('SET statement_timeout TO 90');
}

function attachPoolGuards(p) {
  p.on('connect', (client) => {
    Promise.resolve(onPoolConnect(client)).catch((err) => {
      console.error('pg statement_timeout', err.message);
      if (typeof client.release === 'function') client.release(true);
      else if (typeof client.end === 'function') client.end();
    });
  });
  return p;
}

function getBackendJson(urlPath) {
  return getUpstreamJson(BACKEND, urlPath);
}

function getUpstreamJson(baseUrl, urlPath) {
  return new Promise((resolve, reject) => {
    const target = new URL(baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: backendPortFor(target),
        path: urlPath,
        method: 'GET',
      },
      (resp) => {
        const chunks = [];
        resp.on('error', reject);
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          if (raw === '') {
            resolve({ status: resp.statusCode, json: null, empty: true });
            return;
          }
          try {
            resolve({ status: resp.statusCode, json: JSON.parse(raw), empty: false });
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('error', reject);
    attachRequestTimeout(req, REQUEST_TIMEOUT_MS, () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.end();
  });
}

const EXACT_GET_PATHS = [
  '/',
  '/version',
];

// Nested paths under CACHE_PREFIXES that this process fills itself without a
// swagger snapshot. /v1/statistic/status is derived from the cached list root.
const DERIVED_GET_PATHS = [
  '/v1/statistic/status',
];

// Scope of the swagger allowlist: exact paths and everything under a listed
// prefix. Being in scope does not make a nested path answered here; see
// isLocallyFilledPath.
function isServedPath(path) {
  const p = (path ?? '/').split('?')[0];
  if (EXACT_GET_PATHS.includes(p)) return true;
  return CACHE_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function swaggerListsGet(path) {
  const paths = swaggerSpec?.paths;
  if (!paths) return false;
  const ops = paths[path];
  if (!ops) return false;
  return ops.get !== undefined;
}

// A path is answered here only if this process can actually fill it: an exact
// path, a listed prefix itself, a derived path, or a nested path with a GET in
// the loaded swagger snapshot. Every other path is forwarded to BACKEND_URL.
function isLocallyFilledPath(path) {
  const p = (path ?? '/').split('?')[0];
  if (EXACT_GET_PATHS.includes(p)) return true;
  if (CACHE_PREFIXES.includes(p)) return true;
  if (DERIVED_GET_PATHS.includes(p)) return true;
  if (!isServedPath(p)) return false;
  if (p.includes('{')) return false;
  return swaggerListsGet(p);
}

// The one predicate that decides local versus forwarded: the wallet login
// records (feature walletLoginMetrics) and the GET/HEAD paths this process fills.
function isKnownLocalRequest(req) {
  if (isWalletLoginMetricsRequest(req)) return true;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers.authorization !== undefined) return false;
  const url = req.url ?? '/';
  if (url.includes('?')) return false;
  return isLocallyFilledPath(url);
}

async function refreshSwagger() {
  try {
    const got = await getBackendJson('/swagger-json');
    if (got.empty || !got.json || !got.json.paths) return;
    const paths = {};
    for (const [p, ops] of Object.entries(got.json.paths)) {
      if (!isServedPath(p)) continue;
      paths[p] = ops;
    }
    swaggerSpec = { ...got.json, paths, info: { ...(got.json.info ?? {}), title: 'DFX API' } };
  } catch (err) {
    console.error('swagger refresh', err.message);
  }
}

function sendJson(res, status, body, via, extraHeaders) {
  if (!canWrite(res)) return;
  let buf;
  if (Buffer.isBuffer(body)) {
    try {
      buf = Buffer.from(JSON.stringify(JSON.parse(body.toString('utf8')), null, 2) + '\n');
    } catch {
      buf = body;
    }
  } else {
    buf = Buffer.from(JSON.stringify(body, null, 2) + '\n');
  }
  res.writeHead(status, Object.assign({
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'x-content-type-options': 'nosniff',
    'x-front-api': via,
    'access-control-allow-origin': '*',
  }, extraHeaders ?? {}));
  if (res.req && res.req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(buf);
}

function highlightJson(obj) {
  return JSON.stringify(obj, null, 2)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"(?:\\.|[^"\\])*"(?=\s*:)/g, '<span class="k">$&</span>')
    .replace(/: ("(?:\\.|[^"\\])*")/g, ': <span class="s">$1</span>');
}

function sendVersion(req, res, obj, via) {
  if (!canWrite(res)) return;
  if (String(req.headers.accept ?? '').includes('text/html')) {
    const html = Buffer.from(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title></title>' +
        '<style>' +
        'html,body{margin:0;min-height:100%;background:#1e1e1e;color:#d4d4d4}' +
        'pre{margin:0;padding:16px;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}' +
        '.k{color:#9cdcfe}.s{color:#ce9178}' +
        '</style></head><body><pre>' +
        highlightJson(obj) +
        '</pre></body></html>\n',
    );
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': html.length,
      'x-front-api': via,
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(html);
    return;
  }
  sendJson(res, 200, obj, via);
}

function countryDto(row) {
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name,
    foreignName: row.foreignName,
    locationAllowed: !!row.ipEnable,
    ibanAllowed: !!row.fatfEnable,
    kycAllowed: !!row.dfxEnable,
    kycOrganizationAllowed: !!row.dfxOrganizationEnable,
    nationalityAllowed: !!row.nationalityStepEnable,
    bankAllowed: !!(row.bankEnable && row.dfxEnable),
    cardAllowed: !!(row.checkoutEnable && row.fatfEnable),
    cryptoAllowed: !!row.cryptoEnable,
  };
}

function languageDto(row) {
  return {
    id: row.id,
    name: row.name,
    symbol: row.symbol,
    foreignName: row.foreignName,
    enable: !!row.enable,
  };
}

const DB_READ = {
  '/v1/country': {
    sql:
      'SELECT id, symbol, name, "foreignName", "ipEnable", "fatfEnable", "dfxEnable", ' +
      '"dfxOrganizationEnable", "nationalityStepEnable", "bankEnable", "checkoutEnable", "cryptoEnable" ' +
      'FROM country ORDER BY id',
    map: (rows) => rows.map(countryDto),
  },
  '/v1/language': {
    sql: 'SELECT id, name, symbol, "foreignName", enable FROM language ORDER BY id',
    map: (rows) => rows.map(languageDto),
  },
};

async function tryDbRead(path) {
  if (!pool) return null;
  const spec = DB_READ[path];
  if (!spec) return null;
  const result = await pool.query(spec.sql);
  if (!result || !result.rows) return null;
  return Buffer.from(JSON.stringify(spec.map(result.rows)));
}

function rejectUnserved(res) {
  sendJson(res, 503, { statusCode: 503, message: 'not served', retryAfter: 1 }, 'local', {
    connection: 'close',
    'retry-after': '1',
  });
}

// Methods a forwarded request may be sent with a second time: without a body
// there is nothing to replay, and the upstream did not act on a request whose
// connection it closed before any answer.
const RETRY_METHODS = ['GET', 'HEAD', 'OPTIONS'];

function hasRequestBody(headers) {
  return headers['transfer-encoding'] !== undefined || +(headers['content-length'] ?? 0) > 0;
}

// The first two path segments of a forwarded request, for its log line: they
// tell the upstream area apart and carry no id or secret of the path.
function logRoute(path) {
  return path.split('?')[0].split('/').slice(0, 3).join('/');
}

// An upstream answer that breaks off before its end (its connection closed in
// the middle of the body) emits neither 'end' nor a request error. The client is
// answered at once instead of waiting for its own timeout: with the given 503
// while nothing was written to it, else its connection is cut.
function onUpstreamBreak(up, res, answerUnavailable) {
  up.on('close', () => {
    if (up.complete) return;
    if (canWrite(res)) {
      answerUnavailable();
      return;
    }
    res.destroy();
  });
}

function answerBackendUnavailable(res) {
  res.writeHead(503, {
    'content-type': 'application/json',
    'retry-after': '30',
    'access-control-allow-origin': '*',
  });
  res.end(JSON.stringify({ statusCode: 503, message: 'backend-api unavailable', retryAfter: 30 }));
}

function proxy(req, res) {
  if (!canWrite(res)) return;
  const target = new URL(BACKEND);
  const opts = {
    hostname: target.hostname,
    port: backendPortFor(target),
    path: req.url ?? '/',
    method: req.method,
    headers: { ...req.headers, host: target.host },
  };
  const startedAt = Date.now();
  // Set before upstream.destroy() cuts the upstream request for a client that
  // went away, so the "socket hang up" it then reports is not logged as an error.
  let isClientGone = false;
  let upstream;
  function send(isRetry) {
    // The retry takes a new connection (agent: false), never another idle one.
    const p = http.request(isRetry ? { ...opts, agent: false } : opts, (up) => {
      const chunks = [];
      up.on('data', (c) => chunks.push(c));
      up.on('end', () => {
        if (!canWrite(res)) return;
        const body = Buffer.concat(chunks);
        const headers = { ...up.headers };
        delete headers['transfer-encoding'];
        res.writeHead(up.statusCode, headers);
        res.end(body);
      });
      onUpstreamBreak(up, res, () => {
        console.error('proxy error', req.method, logRoute(opts.path), 'upstream closed before the end of its answer');
        answerBackendUnavailable(res);
      });
    });
    upstream = p;
    p.on('error', (err) => {
      // A keep-alive connection the upstream side closed while it was idle
      // fails the next request on it before any answer ("socket hang up",
      // ECONNRESET): a request without a body is sent once more.
      const route = logRoute(opts.path);
      const isStaleSocket =
        p.reusedSocket && !isRetry && RETRY_METHODS.includes(req.method) && !hasRequestBody(opts.headers);
      if (isStaleSocket && !isClientGone) {
        console.warn('proxy warn: reused connection closed, sent again', req.method, route, err.message);
        send(true).end();
        return;
      }
      const detail = `reused=${p.reusedSocket} retry=${isRetry} after=${Date.now() - startedAt}ms`;
      if (!isClientGone) console.error('proxy error', req.method, route, detail, err.message);
      if (!canWrite(res)) return;
      answerBackendUnavailable(res);
    });
    return p;
  }
  const first = send(false);
  res.on('finish', () => upstream.destroy());
  res.on('close', () => {
    // A response closed before it ended: the client went away.
    if (!res.writableEnded) isClientGone = true;
    upstream.destroy();
  });
  // An aborted request also closes its response; the flag is set here too so
  // the result does not depend on the order of the two events.
  req.on('aborted', () => {
    isClientGone = true;
    upstream.destroy();
  });
  req.pipe(first);
}

function isWalletPath(url) {
  const path = (url ?? '/').split('?')[0];
  return path === '/v1/wallet' || path.startsWith('/v1/wallet/');
}

function answerWalletUnavailable(res) {
  sendJson(res, 503, { statusCode: 503, message: 'wallet-api unavailable', retryAfter: 30 }, 'wallet', {
    connection: 'close',
    'retry-after': '30',
  });
}

function proxyWallet(req, res) {
  let target;
  try {
    target = new URL(process.env.WALLET_API_URL);
  } catch {
    answerWalletUnavailable(res);
    return;
  }
  if (!canWrite(res)) return;
  const opts = {
    hostname: target.hostname,
    port: backendPortFor(target),
    path: req.url,
    method: req.method,
    headers: { ...req.headers, host: target.host },
  };
  const p = http.request(opts, (up) => {
    if (isEventStream(up.headers)) {
      streamWallet(req, res, up);
      return;
    }
    const chunks = [];
    up.on('data', (c) => chunks.push(c));
    up.on('end', () => {
      if (!canWrite(res)) return;
      const body = Buffer.concat(chunks);
      const headers = { ...up.headers };
      delete headers['transfer-encoding'];
      res.writeHead(up.statusCode, headers);
      res.end(body);
    });
    onUpstreamBreak(up, res, () => {
      console.error('wallet error', req.method, req.url.split('?')[0], 'upstream closed before the end of its answer');
      answerWalletUnavailable(res);
    });
  });
  p.on('error', () => {
    answerWalletUnavailable(res);
  });
  // A client that went away before its answer ended: stop the upstream
  // request too, so a stream to wallet-api does not stay open for nobody.
  res.on('close', () => {
    if (!res.writableEnded) p.destroy();
  });
  req.pipe(p);
}

function isEventStream(headers) {
  const type = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  return type === 'text/event-stream';
}

// A text/event-stream answer is a wait endpoint: its head and every event go
// to the client at once instead of after the end of the stream. Each stream is
// logged with its duration when it closes.
function streamWallet(req, res, up) {
  const started = Date.now();
  const headers = { ...up.headers };
  delete headers['transfer-encoding'];
  delete headers['content-length'];
  res.writeHead(up.statusCode, headers);
  res.flushHeaders();
  up.pipe(res);
  // An upstream that breaks off its stream must not leave the client waiting.
  up.on('close', () => {
    if (!up.complete) res.destroy();
  });
  res.on('close', () => {
    console.error('wallet stream', req.method, req.url.split('?')[0], Date.now() - started + 'ms');
  });
}

async function checkUpstream(check) {
  try {
    const got = await getUpstreamJson(check.url, '/version');
    if (got.status !== 200) {
      console.error('upstream check', check.name, 'status', got.status);
      return;
    }
    const version = got.json ?? {};
    upstreamSeen.set(check.name, {
      commit: stringOrNull(version.commit),
      startedAt: stringOrNull(version.startedAt),
      seenAt: Date.now(),
    });
  } catch (err) {
    console.error('upstream check', check.name, err.message);
  }
}

function checkUpstreams() {
  return Promise.all(UPSTREAM_CHECKS.map(checkUpstream));
}

function cacheRefreshPaths() {
  const roots = [...CACHE_PREFIXES];
  const paths = swaggerSpec?.paths;
  if (!paths) return roots;
  return [...new Set([...roots, ...Object.keys(paths).filter((path) => isLocallyFilledPath(path) && path !== '/')])];
}

async function refreshCache() {
  for (const p of cacheRefreshPaths()) {
    try {
      const got = await getBackendJson(p);
      if (got.status !== 200) continue;
      if (got.empty) {
        putCache('GET ' + p, 200, { 'access-control-allow-origin': '*' }, Buffer.alloc(0));
        continue;
      }
      putCache('GET ' + p, 200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, Buffer.from(JSON.stringify(got.json)));
    } catch (err) {
      console.error('cache refresh', p, err.message);
    }
  }
}

// Feature walletLoginMetrics: POST and OPTIONS of exactly this path, with or
// without Authorization, are answered here (wallet-login-metrics.js); part of
// isKnownLocalRequest. While the feature is off the path is not listed and goes
// to the upstream HTTP backend like any other.
function isWalletLoginMetricsRequest(req) {
  if (!isFeatureEnabled('walletLoginMetrics')) return false;
  if (req.url !== WALLET_LOGIN_METRICS_PATH) return false;
  return req.method === 'POST' || req.method === 'OPTIONS';
}

const takeWalletLoginMetric = createRateLimiter(20, 100);

// Reads the record (at most MAX_BODY_BYTES, within BODY_TIMEOUT_MS), checks it,
// logs one line and answers 204. The 100ms of a known answer count from the
// arrival of the request like for every other listed route: a record that is
// not complete within BODY_TIMEOUT_MS (below the budget) is answered 408.
function answerWalletLoginMetric(req, res) {
  attachResponseBudget(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { ...PREFLIGHT_HEADERS, 'x-front-api': 'local' });
    res.end();
    return;
  }

  const chunks = [];
  let size = 0;
  let isAnswered = false;
  // Each way here answers once: the timer is cleared by the answer, the data
  // listener is removed by the 413, and the end of the record checks isAnswered.
  const answer = (status, message) => {
    isAnswered = true;
    clearTimeout(timer);
    if (status === 204) {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'x-front-api': 'local' });
      res.end();
      return;
    }
    sendJson(res, status, { statusCode: status, message }, 'local', { connection: 'close' });
  };
  const timer = setTimeout(() => answer(408, 'request timeout'), BODY_TIMEOUT_MS);
  timer.unref();

  const onData = (chunk) => {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) {
      chunks.push(chunk);
      return;
    }
    req.off('data', onData);
    req.resume();
    answer(413, 'payload too large');
  };
  req.on('data', onData);
  req.on('end', () => {
    if (isAnswered) return;
    let record = null;
    try {
      record = checkedWalletLoginMetric(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch {
      record = null;
    }
    if (!record) return answer(400, 'invalid record');
    if (!takeWalletLoginMetric()) return answer(429, 'too many records');
    console.error('wallet-login ' + JSON.stringify(record));
    answer(204);
  });
}

const server = http.createServer((req, res) => {
  if (isWalletPath(req.url)) {
    proxyWallet(req, res);
    return;
  }
  if (!isKnownLocalRequest(req)) {
    proxy(req, res);
    return;
  }
  if (isWalletLoginMetricsRequest(req)) {
    answerWalletLoginMetric(req, res);
    return;
  }
  attachResponseBudget(req, res);
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/version') {
    sendVersion(req, res, localVersion(), 'local');
    return;
  }

  if (path === '/') {
    if (!canWrite(res)) return;
    res.writeHead(302, {
      location: 'swagger',
      'x-front-api': 'local',
      'access-control-allow-origin': '*',
    });
    res.end();
    return;
  }

  const key = cacheKey(req);
  const hit = getCached(key);
  if (hit && Date.now() <= hit.exp) {
    if (!canWrite(res)) return;
    const headers = { ...hit.headers, 'content-length': hit.body.length, 'x-front-api': 'hit' };
    res.writeHead(hit.status, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(hit.body);
    return;
  }

  if (pool && DB_READ[path]) {
    tryDbRead(path)
      .then((body) => {
        if (!body) {
          rejectUnserved(res);
          return;
        }
        putCache(key, 200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body);
        sendJson(res, 200, body, 'db');
      })
      .catch((err) => {
        console.error('db-read', path, err.message);
        rejectUnserved(res);
      });
    return;
  }

  rejectUnserved(res);
});

server.on('upgrade', (req, socket, head) => {
  if (isWalletPath(req.url)) {
    if (!socket.destroyed) socket.destroy();
    return;
  }
  if (isKnownLocalRequest(req)) {
    if (!socket.destroyed) socket.destroy();
    return;
  }
  const target = new URL(BACKEND);
  const port = backendPortFor(target);
  const up = net.connect(port, target.hostname, () => {
    if (socket.destroyed) {
      up.destroy();
      return;
    }
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    const headers = { ...req.headers, host: target.host };
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        for (const item of v) lines.push(`${k}: ${item}`);
      } else {
        lines.push(`${k}: ${v}`);
      }
    }
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.once('close', () => up.destroy());
  up.once('close', () => socket.destroy());
});

function boot() {
  server.listen(PORT, BIND, () => {
    console.log(`front-api listening on ${BIND}:${PORT}` + (pool ? ' db-read on' : ''));
    refreshSwagger().then(() => refreshCache());
    checkUpstreams();
    setInterval(checkUpstreams, UPSTREAM_CHECK_INTERVAL_MS).unref();
    setInterval(refreshSwagger, 10 * 60 * 1000).unref();
    setInterval(refreshCache, 60 * 1000).unref();
  });
}

function maybeExitAfterBoot() {
  if (process.env.FRONT_API_EXIT_AFTER_BOOT !== '1') return false;
  server.once('listening', () => {
    setTimeout(() => process.exit(0), 200);
  });
  server.once('error', () => process.exit(1));
  return true;
}

if (require.main === module) {
  maybeExitAfterBoot();
  boot();
}

function setSwaggerSpec(value) {
  swaggerSpec = value;
}

function getSwaggerSpec() {
  return swaggerSpec;
}

function setPool(value) {
  pool = value;
}

function getPool() {
  return pool;
}

module.exports = {
  orFallback,
  backendPortFor,
  CACHE_MAX,
  CACHE_PREFIXES,
  EXACT_GET_PATHS,
  DERIVED_GET_PATHS,
  cache,
  isServedPath,
  isLocallyFilledPath,
  isKnownLocalRequest,
  isCacheable,
  cacheKey,
  refreshSwagger,
  refreshCache,
  cacheRefreshPaths,
  rejectUnserved,
  proxy,
  onUpstreamBreak,
  isWalletPath,
  proxyWallet,
  isEventStream,
  countryDto,
  languageDto,
  tryDbRead,
  putCache,
  getCached,
  highlightJson,
  localVersion,
  upstreamStatus,
  upstreamSeen,
  UPSTREAM_CHECKS,
  UPSTREAM_STALE_MS,
  checkUpstream,
  checkUpstreams,
  getUpstreamJson,
  sendJson,
  sendVersion,
  attachRequestTimeout,
  attachResponseBudget,
  attachPoolGuards,
  onPoolConnect,
  canWrite,
  logDeadlineError,
  MAX_RESPONSE_MS,
  outboundTimeoutMs,
  setSwaggerSpec,
  getSwaggerSpec,
  setPool,
  getPool,
  boot,
  maybeExitAfterBoot,
  REQUEST_TIMEOUT_MS,
  FEATURE_ENV,
  isFeatureEnabled,
  server,
};
