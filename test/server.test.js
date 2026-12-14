'use strict';

const http = require('http');
const net = require('net');
const path = require('path');
const { Readable } = require('stream');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');

const repoRoot = path.join(__dirname, '..');
const serverJs = path.join(repoRoot, 'server.js');

function fail(msg) {
  console.error('FAIL:', msg);
  process.exit(1);
}

function childEnv(extra) {
  return Object.assign({}, process.env, extra || {});
}

function listen(srv, host) {
  return new Promise((resolve, reject) => {
    srv.listen(0, host || '127.0.0.1', () => resolve(srv.address().port));
    srv.on('error', reject);
  });
}

function close(srv) {
  return new Promise((resolve, reject) => {
    if (!srv.listening) {
      resolve();
      return;
    }
    srv.close((err) => (err ? reject(err) : resolve()));
  });
}

function request(port, method, urlPath, body, headers, maxMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const limit = maxMs === undefined ? 100 : maxMs;
    const payload =
      body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: Object.assign(
          payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
          headers || {},
        ),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const ms = Date.now() - t0;
          if (limit > 0 && ms > limit) {
            reject(new Error('slow ' + method + ' ' + urlPath + ' ' + ms + 'ms'));
            return;
          }
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
            ms,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function mockReqRes() {
  const req = new EventEmitter();
  req.method = 'GET';
  req.url = '/x';
  req.destroy = () => {
    req.destroyed = true;
  };
  const res = new EventEmitter();
  res.headersSent = false;
  res.writeHead = function writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
    this.headersSent = true;
  };
  res.end = function end(body) {
    this.body = body;
    this.emit('finish');
  };
  return { req, res };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, ms) {
  const until = Date.now() + ms;
  while (!check() && Date.now() < until) await sleep(5);
  return check();
}

// Records what is written to stderr (console.error included) and still passes it on.
function captureStderr() {
  const lines = [];
  const write = process.stderr.write;
  process.stderr.write = function captured(chunk, ...rest) {
    lines.push(String(chunk));
    return write.call(process.stderr, chunk, ...rest);
  };
  return {
    lines,
    restore() {
      process.stderr.write = write;
    },
  };
}

function fakeRes() {
  return {
    headersSent: false,
    status: 0,
    headers: null,
    body: null,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      this.headersSent = true;
    },
    end(body) {
      this.body = body;
    },
    on() {},
    emit() {},
  };
}

function jsonHandler(routes, seen) {
  return (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const p = (req.url || '/').split('?')[0];
      if (seen) {
        seen.push({
          method: req.method,
          url: req.url,
          path: p,
          body: Buffer.concat(chunks).toString('utf8'),
          contentType: req.headers['content-type'] ?? '',
          authorization: req.headers.authorization ?? '',
          headers: req.headers,
        });
      }
      const hit = routes[p];
      if (typeof hit === 'function') {
        hit(req, res);
        return;
      }
      if (hit === undefined) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      const body = Buffer.from(typeof hit === 'string' ? hit : JSON.stringify(hit));
      res.writeHead(200, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' });
      res.end(body);
    });
  };
}

async function main() {
  const assets = [
    { id: 1, name: 'BTC', uniqueName: 'BTC', buyable: true, sellable: true },
    { id: 2, name: 'ETH', buyable: true, sellable: false },
  ];
  const fiats = [
    { id: 10, name: 'CHF' },
    { id: 11, name: 'EUR' },
    { id: 12, name: 'USD' },
  ];
  const swagger = {
    paths: {
      '/v1/asset': { get: {} },
      '/v1/asset/x': { get: {} },
      '/v1/asset/{id}': { get: {} },
      '/v1/setting/infoBanner': { get: {} },
      '/v1/setting/invalid': { get: {} },
      '/v1/other': { get: {} },
      '/version': { get: {} },
      '/v1/bank': { post: {} },
    },
  };

  const seen = [];
  const backend = http.createServer(
    jsonHandler({
      '/v1/asset': assets,
      '/v1/fiat': fiats,
      '/': { root: 1 },
      '/swagger-json': swagger,
      '/v1/statistic': {
        totalVolume: { buy: 1, sell: 2 },
        totalRewards: { staking: 0, ref: 0 },
        status: { buy: 'ONLINE', sell: 'ONLINE' },
      },
      '/v1/setting': { ok: 1 },
      '/v1/setting/infoBanner': (req, res) => {
        res.writeHead(200, {});
        res.end();
      },
      '/v1/setting/invalid': (req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('not-json');
      },
      '/v1/bank': { ok: 1 },
      '/v1/app': (req, res) => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"ok":false}');
      },
      '/v1/coin': { ok: 1 },
      '/v1/other': { other: 1 },
    }, seen),
  );
  const bPort = await listen(backend);
  process.env.BACKEND_URL = 'http://127.0.0.1:' + bPort;
  process.env.PORT = '0';
  process.env.REQUEST_TIMEOUT_MS = '50';
  process.env.CACHE_TTL_MS = '2000';
  delete process.env.BIND;
  delete process.env.CACHE_MAX;
  delete process.env.SQL_HOST;
  delete process.env.QUOTE_BOOK_REFRESH;

  const s = require(serverJs);
  const {
    CACHE_MAX,
    CACHE_PREFIXES,
    cache,
    DERIVED_GET_PATHS,
    isServedPath,
    isLocallyFilledPath,
    isKnownLocalRequest,
    isCacheable,
    cacheKey,
    refreshSwagger,
    countryDto,
    languageDto,
    tryDbRead,
    putCache,
    getCached,
    highlightJson,
    localVersion,
    sendJson,
    sendVersion,
    attachRequestTimeout,
    attachResponseBudget,
    attachPoolGuards,
    refreshCache,
    cacheRefreshPaths,
    rejectUnserved,
    proxy,
    onPoolConnect,
    canWrite,
    MAX_RESPONSE_MS,
    outboundTimeoutMs,
    setSwaggerSpec,
    getSwaggerSpec,
    setPool,
    getPool,
    boot,
    maybeExitAfterBoot,
    orFallback,
    backendPortFor,
    REQUEST_TIMEOUT_MS,
    server,
    isWalletPath,
    proxyWallet,
    upstreamStatus,
    upstreamSeen,
    UPSTREAM_CHECKS,
    UPSTREAM_STALE_MS,
    checkUpstream,
    checkUpstreams,
    isSafePath,
    applyCanonicalTarget,
    decodeUnreservedEscapes,
    hasUnreservedEscape,
    canonicalRequestTarget,
    rejectInvalidPath,
    forwardHeaders,
  } = s;

  if (maybeExitAfterBoot() !== false) fail('maybeExitAfterBoot off');
  if (MAX_RESPONSE_MS !== 100) fail('MAX_RESPONSE_MS');
  const endedRes = fakeRes();
  endedRes.writableEnded = true;
  if (canWrite(endedRes)) fail('canWrite ended');
  const deadRes = fakeRes();
  deadRes.destroyed = true;
  if (canWrite(deadRes)) fail('canWrite destroyed');
  if (REQUEST_TIMEOUT_MS !== 50) fail('REQUEST_TIMEOUT_MS env');
  if (REQUEST_TIMEOUT_MS > MAX_RESPONSE_MS) fail('REQUEST_TIMEOUT_MS cap');
  if (outboundTimeoutMs(0) !== 100 || outboundTimeoutMs(-1) !== 100 || outboundTimeoutMs('nope') !== 100) {
    fail('outboundTimeoutMs invalid');
  }
  if (outboundTimeoutMs(50) !== 50 || outboundTimeoutMs(20000) !== 100) fail('outboundTimeoutMs cap');

  if (orFallback('', 'x') !== 'x' || orFallback('a', 'x') !== 'a') fail('orFallback');
  if (orFallback(undefined, 'x') !== 'x' || orFallback(null, 'x') !== 'x') fail('orFallback nullish');
  const { URL } = require('url');
  if (backendPortFor(new URL('http://127.0.0.1:9')) !== 9) fail('backendPort set');
  if (backendPortFor(new URL('http://127.0.0.1')) !== 80) fail('backendPort 80');
  if (backendPortFor(new URL('https://example.com')) !== 443) fail('backendPort 443');
  if (!(CACHE_MAX > 0)) fail('constants');
  if (!CACHE_PREFIXES.includes('/v1/asset')) fail('CACHE_PREFIXES');
  if (getPool() !== null) fail('pool default');

  if (!isServedPath('/version')) fail('isServedPath version');
  if (isServedPath('/swagger')) fail('isServedPath swagger must be removed');
  if (isServedPath('/swagger-json')) fail('isServedPath swagger-json must be removed');
  if (isServedPath('/v1/app')) fail('isServedPath /v1/app must be removed');
  if (isServedPath('/v1/other')) fail('isServedPath outside allowlist');
  if (!isServedPath('/v1/asset') || !isServedPath(undefined)) fail('isServedPath');
  if (!isServedPath('/v1/asset/1')) fail('isServedPath nested asset');
  if (!isServedPath('/v1/setting/infoBanner')) fail('isServedPath nested setting');
  if (!isServedPath('/v1/statistic/status')) fail('isServedPath nested statistic status');
  if (!isServedPath('/v1/asset/{id}')) fail('isServedPath template');
  if (isServedPath('/v1/assetfoo')) fail('isServedPath prefix boundary');
  if (isServedPath('/v1/other')) fail('isServedPath outside listed prefixes');
  if (!isKnownLocalRequest({ method: 'GET', url: '/v1/asset', headers: {} })) fail('known GET asset');
  if (!isKnownLocalRequest({ method: 'GET', url: '/version', headers: {} })) fail('known version');
  if (isKnownLocalRequest({ method: 'POST', url: '/v1/asset', headers: {} })) fail('unknown method');
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/other', headers: {} })) fail('unknown path');
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset', headers: { authorization: 'x' } })) fail('auth GET must not be listed');
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset', headers: { authorization: '' } })) fail('empty auth GET must not be listed');
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset?x=1', headers: {} })) fail('query GET must not be listed');
  if (!isKnownLocalRequest({ method: 'HEAD', url: '/v1/asset', headers: {} })) fail('known HEAD');
  if (getSwaggerSpec() !== null) fail('no swagger snapshot before the first refresh');
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset/1', headers: {} })) {
    fail('nested_unfillable_forward: nested path without swagger snapshot must not be listed');
  }
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/setting/infoBanner', headers: {} })) {
    fail('nested_unfillable_forward: infoBanner without swagger snapshot must not be listed');
  }
  if (!isKnownLocalRequest({ method: 'GET', url: '/v1/setting', headers: {} })) fail('listed prefix stays listed without swagger');
  if (!isKnownLocalRequest({ method: 'GET', url: '/v1/statistic/status', headers: {} })) fail('known statistic status');
  if (!isKnownLocalRequest({ method: 'HEAD', url: '/v1/statistic/status', headers: {} })) fail('known statistic status HEAD');
  if (!DERIVED_GET_PATHS.includes('/v1/statistic/status')) fail('statistic status is a derived listed path');
  if (!isLocallyFilledPath(undefined)) fail('isLocallyFilledPath undefined is GET /');
  if (isLocallyFilledPath('/v1/other')) fail('isLocallyFilledPath outside scope');

  if (!isCacheable({ method: 'GET', url: '/v1/asset', headers: {} })) fail('cache GET');
  if (isCacheable({ method: 'GET', url: '/v1/asset/1', headers: {} })) fail('nested path without swagger snapshot is not cacheable');
  if (isCacheable({ method: 'GET', url: '/', headers: {} })) fail('GET / is not JSON cache');
  if (isCacheable({ method: 'HEAD', url: '/', headers: {} })) fail('HEAD / is not JSON cache');
  if (!isCacheable({ method: 'HEAD', url: '/v1/asset', headers: {} })) fail('cache HEAD asset');
  if (!isCacheable({ method: 'GET', url: '/version', headers: {} })) fail('cache version');
  if (isCacheable({ method: 'PUT', url: '/v1/asset', headers: {} })) fail('cache PUT');
  if (isCacheable({ method: 'GET', url: '/v1/asset', headers: { authorization: 'x' } })) fail('cache auth');
  if (isCacheable({ method: 'GET', url: '/v1/other', headers: {} })) fail('cache outside allowlist');
  if (cacheKey({ method: 'GET', url: '/a' }) !== 'GET /a') fail('cacheKey');
  if (cacheKey({ method: 'HEAD', url: '/v1/asset' }) !== 'GET /v1/asset') fail('cacheKey HEAD shares GET');
  if (cacheKey({ method: 'GET', url: '/v1/asset?x=1' }) !== 'GET /v1/asset') fail('cacheKey query');

  // path_canonical: unsafe paths are rejected, the rest is routed on the
  // forwarded target.
  for (const unsafe of [
    'http://evil/v1/wallet/config',
    '*',
    '',
    '//v1/wallet/config',
    '/v1//wallet/config',
    '/v1/wallet/../asset',
    '/v1/asset/../wallet/config',
    '/v1/./wallet/config',
    '/v1/asset/..',
    '/v1/asset/.',
    '/v1%2fwallet/config',
    '/v1%2Fwallet/config',
    '/v1/%2e%2e/wallet/config',
    '/v1/%2E./wallet/config',
    '/v1%5cwallet/config',
    '/v1%5Cwallet/config',
    '/v1\\wallet/config',
    '/v1/%%377allet/config',
    '/v1/%%361sset',
    '/v1/%%32fwallet/config',
    '/v1/%7%37allet/config',
    '/v1/%wallet/config',
    '/v1/wallet%',
    '/v1/wallet%4',
    '/v1/%zzwallet',
    '/v1/wallet#x',
    '/v1/wallet#',
    '/v1/%77allet#',
    '/v1/asset#',
    '/v1/wallet;x',
    '/v1/wallet;',
    '/v1/%77allet;x',
    '/v1/asset;',
    '/v1/wallet x',
    '/v1/wallet ',
    '/v1/wallet\t',
    '/v1/wallet ',
    '/v1/asset ',
    '/v1/wallet[x]',
    '/v1/wallet]',
    '/v1/wallet|x',
    '/v1/wallet"',
    '/v1/walletä',
  ]) {
    if (isSafePath(unsafe)) fail('path_canonical: unsafe path accepted: ' + unsafe);
    if (canonicalRequestTarget(unsafe) !== null) fail('path_canonical: unsafe target accepted: ' + unsafe);
  }
  for (const safe of [
    '/',
    '/v1/asset',
    '/v1/wallet',
    '/v1/wallet/',
    '/v1/asset/x.json',
    '/v1/asset/..x',
    '/v1/asset/.x',
    "/v1/a-b_c.d~e!f$g&h'i(j)k*l+m,n=o:p@q",
    '/v1/a%20b%23c%3Bd',
  ]) {
    if (!isSafePath(safe)) fail('path_canonical: safe path rejected: ' + safe);
    if (canonicalRequestTarget(safe) !== safe) fail('path_canonical: safe path changed: ' + safe);
  }
  if (canonicalRequestTarget('/v1/%%32fwallet/config') !== null) fail('path_canonical: decoding must not build %2f');
  if (canonicalRequestTarget('/v1/%%32e%%32e/wallet') !== null) fail('path_canonical: decoding must not build %2e');
  if (canonicalRequestTarget('/v1/%%377allet/config') !== null) fail('path_canonical: decoding must not build %77 (wallet)');
  if (canonicalRequestTarget('/v1/%%361sset') !== null) fail('path_canonical: decoding must not build %61 (listed asset)');
  if (canonicalRequestTarget('/v1/%2577allet/config') !== '/v1/%2577allet/config') {
    fail('path_canonical: an escaped % stays escaped and is not decoded a second time');
  }
  if (!hasUnreservedEscape('/v1/%77allet') || !hasUnreservedEscape('/v1/%7e')) fail('path_canonical: unreserved escape left is detected');
  if (hasUnreservedEscape('/v1/wallet') || hasUnreservedEscape('/v1/a%20b%25')) fail('path_canonical: reserved escapes are not unreserved');
  if (canonicalRequestTarget(undefined) !== '/') fail('path_canonical: missing url is /');
  if (canonicalRequestTarget('/v1/%77allet/config') !== '/v1/wallet/config') fail('path_canonical: unreserved escape decoded');
  if (canonicalRequestTarget('/v1/%61sset') !== '/v1/asset') fail('path_canonical: unreserved escape decoded to a listed path');
  if (canonicalRequestTarget('/V1/wallet/config') !== '/V1/wallet/config') fail('path_canonical: case kept');
  if (decodeUnreservedEscapes('/a%20b%7E%2x%41') !== '/a%20b~%2xA') fail('path_canonical: only unreserved escapes decoded');
  const keptQuery = '/v1/asset?next=%2Fa%2E%5C..//b&c=%77';
  if (canonicalRequestTarget(keptQuery) !== keptQuery) fail('path_canonical: query string must stay unchanged');
  if (canonicalRequestTarget('/v1/%77allet?x=%77') !== '/v1/wallet?x=%77') fail('path_canonical: query string not decoded');
  if (canonicalRequestTarget('/v1/../x?y=1') !== null) fail('path_canonical: path before query is checked');
  const noUrlTarget = { url: undefined };
  if (!applyCanonicalTarget(noUrlTarget) || noUrlTarget.url !== '/') fail('path_canonical: missing url becomes the checked target /');
  const encodedTarget = { url: '/v1/%77allet?x=%77' };
  if (!applyCanonicalTarget(encodedTarget) || encodedTarget.url !== '/v1/wallet?x=%77') {
    fail('path_canonical: req.url becomes the canonical target');
  }
  const unsafeTarget = { url: '/v1/../wallet' };
  if (applyCanonicalTarget(unsafeTarget) || unsafeTarget.url !== '/v1/../wallet') {
    fail('path_canonical: an unsafe target is rejected and left unchanged');
  }
  const badPathRes = fakeRes();
  rejectInvalidPath(badPathRes);
  if (badPathRes.status !== 400) fail('path_canonical: 400 status');
  if (badPathRes.headers['content-type'].indexOf('application/json') < 0) fail('path_canonical: 400 is JSON');
  const badPathBody = JSON.parse(String(badPathRes.body));
  if (badPathBody.statusCode !== 400 || badPathBody.message !== 'invalid path') fail('path_canonical: 400 body');

  // forwarded_for: client forwarding headers are replaced by the socket address.
  const fwdIn = {
    'x-forwarded-for': '198.51.100.1',
    'x-real-ip': '198.51.100.2',
    forwarded: 'for=198.51.100.3',
    'cf-connecting-ip': '203.0.113.7',
    accept: 'application/json',
    host: 'client.example',
  };
  const fwd = forwardHeaders({ headers: fwdIn, socket: { remoteAddress: '192.0.2.9' } }, 'upstream:1');
  if (fwd['x-forwarded-for'] !== '192.0.2.9') fail('forwarded_for: X-Forwarded-For from socket');
  if (fwd['x-real-ip'] !== undefined || fwd.forwarded !== undefined) fail('forwarded_for: X-Real-IP / Forwarded removed');
  if (fwd['cf-connecting-ip'] !== '203.0.113.7') fail('forwarded_for: CF-Connecting-IP unchanged');
  if (fwd.host !== 'upstream:1' || fwd.accept !== 'application/json') fail('forwarded_for: other headers kept');
  if (fwdIn['x-forwarded-for'] !== '198.51.100.1') fail('forwarded_for: request headers must not be mutated');
  const fwdNoSocket = forwardHeaders({ headers: fwdIn }, 'upstream:1');
  if (fwdNoSocket['x-forwarded-for'] !== undefined) fail('forwarded_for: no socket means no client X-Forwarded-For');
  const fwdNoAddress = forwardHeaders({ headers: {}, socket: {} }, 'upstream:1');
  if ('x-forwarded-for' in fwdNoAddress) fail('forwarded_for: unknown socket address is not set');

  if (localVersion().commit !== 'front-api') fail('localVersion');

  // upstream_status: /version reports each upstream from the last background
  // probe; the /version request itself never waits on an upstream.
  if (UPSTREAM_CHECKS.length !== 1 || UPSTREAM_CHECKS[0].name !== 'backend') fail('upstream_status checks');
  if (UPSTREAM_CHECKS[0].url !== process.env.BACKEND_URL) fail('upstream_status backend url');
  if (UPSTREAM_STALE_MS !== 30000) fail('upstream_status stale default');
  const unseen = localVersion().upstreams.backend;
  if (unseen.status !== 'down' || unseen.commit !== null || unseen.startedAt !== null || unseen.seenAt !== null) {
    fail('upstream_status before first probe must be down');
  }
  let versionReply = { commit: 'backend-sha', startedAt: '2026-01-01T00:00:00.000Z' };
  const versionStub = http.createServer(
    jsonHandler({
      '/version': (req, res) => {
        if (versionReply === 503) {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(versionReply === '' ? '' : JSON.stringify(versionReply));
      },
    }),
  );
  const versionStubUrl = 'http://127.0.0.1:' + (await listen(versionStub));
  await checkUpstream({ name: 'backend', url: versionStubUrl });
  const upNow = localVersion().upstreams.backend;
  if (upNow.status !== 'up' || upNow.commit !== 'backend-sha' || upNow.startedAt !== '2026-01-01T00:00:00.000Z') {
    fail('upstream_status after a successful probe must be up');
  }
  if (typeof upNow.seenAt !== 'string') fail('upstream_status seenAt');
  const seenAtMs = upstreamSeen.get('backend').seenAt;
  if (upstreamStatus(seenAtMs + UPSTREAM_STALE_MS).backend.status !== 'up') fail('upstream_status at the stale bound');
  const stale = upstreamStatus(seenAtMs + UPSTREAM_STALE_MS + 1).backend;
  if (stale.status !== 'down' || stale.commit !== 'backend-sha') fail('upstream_status stale must be down');
  versionReply = 503;
  await checkUpstream({ name: 'non200', url: versionStubUrl });
  if (upstreamSeen.has('non200')) fail('upstream_status non-200 must not count as seen');
  await checkUpstream({ name: 'refused', url: 'http://127.0.0.1:9' });
  if (upstreamSeen.has('refused')) fail('upstream_status error must not count as seen');
  versionReply = { commit: 1, startedAt: ['x'] };
  await checkUpstream({ name: 'typed', url: versionStubUrl });
  if (upstreamSeen.get('typed').commit !== null || upstreamSeen.get('typed').startedAt !== null) {
    fail('upstream_status non-string fields must be null');
  }
  versionReply = '';
  await checkUpstream({ name: 'empty', url: versionStubUrl });
  if (!upstreamSeen.has('empty') || upstreamSeen.get('empty').commit !== null) fail('upstream_status empty 200 is seen');
  await close(versionStub);
  const trickleSockets = [];
  const trickle = http.createServer((req, res) => {
    trickleSockets.push(req.socket);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{');
    const tick = setInterval(() => res.write(' '), 10);
    res.on('close', () => clearInterval(tick));
  });
  const trickleUrl = 'http://127.0.0.1:' + (await listen(trickle));
  const trickleStart = Date.now();
  await checkUpstream({ name: 'trickle', url: trickleUrl });
  const trickleMs = Date.now() - trickleStart;
  if (upstreamSeen.has('trickle')) fail('upstream_status trickling body must not count as seen');
  if (trickleMs > REQUEST_TIMEOUT_MS + 100) fail('upstream_status trickling body must hit the absolute deadline: ' + trickleMs + 'ms');
  for (const sock of trickleSockets) sock.destroy();
  await close(trickle);
  await checkUpstreams();
  for (const name of ['non200', 'refused', 'typed', 'empty', 'trickle']) upstreamSeen.delete(name);
  const hi = highlightJson({ a: 'b&<>', k: 'v' });
  if (hi.indexOf('&amp;') < 0 || hi.indexOf('&lt;') < 0 || hi.indexOf('class="k"') < 0) fail('highlightJson');

  const dto = countryDto({
    id: 1,
    symbol: 'CH',
    name: 'Switzerland',
    foreignName: 'Schweiz',
    ipEnable: 1,
    fatfEnable: 1,
    dfxEnable: 1,
    dfxOrganizationEnable: 0,
    nationalityStepEnable: 1,
    bankEnable: 1,
    checkoutEnable: 0,
    cryptoEnable: 1,
  });
  if (!dto.bankAllowed || dto.cardAllowed) fail('countryDto');
  const dtoCard = countryDto({
    id: 2,
    symbol: 'DE',
    name: 'Germany',
    foreignName: 'x',
    ipEnable: 0,
    fatfEnable: 1,
    dfxEnable: 0,
    dfxOrganizationEnable: 1,
    nationalityStepEnable: 0,
    bankEnable: 1,
    checkoutEnable: 1,
    cryptoEnable: 0,
  });
  if (!dtoCard.cardAllowed || dtoCard.bankAllowed) fail('countryDto card');
  if (!languageDto({ id: 1, name: 'English', symbol: 'EN', foreignName: 'x', enable: 1 }).enable) fail('languageDto');

  cache.clear();
  putCache('a', 200, { h: '1' }, Buffer.from('one'));
  if (!getCached('a')) fail('getCached');
  for (let i = 0; i < CACHE_MAX + 2; i++) putCache('k' + i, 200, {}, Buffer.from(String(i)));
  if (cache.size > CACHE_MAX) fail('eviction');

  cache.clear();
  putCache('GET /v1/statistic', 200, { 'content-type': 'application/json' }, Buffer.from('{"ok":1}'));
  if (getCached('GET /v1/statistic/status')) fail('statistic without status must not fan-out');
  putCache('GET /v1/statistic', 200, { 'content-type': 'application/json' }, Buffer.from('not-json'));
  if (getCached('GET /v1/statistic/status')) fail('invalid statistic json must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('[]'));
  if (getCached('GET /v1/statistic/status')) fail('array statistic must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('null'));
  if (getCached('GET /v1/statistic/status')) fail('null statistic must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('{"status":null}'));
  if (getCached('GET /v1/statistic/status')) fail('null status must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('{"status":[]}'));
  if (getCached('GET /v1/statistic/status')) fail('array status must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('{"status":"ONLINE"}'));
  if (getCached('GET /v1/statistic/status')) fail('string status must not fan-out');
  putCache('GET /v1/statistic', 500, { h: '1' }, Buffer.from('{"status":{"buy":"ONLINE"}}'));
  if (getCached('GET /v1/statistic/status')) fail('non-200 statistic must not fan-out');
  putCache('GET /v1/asset', 200, { h: '1' }, Buffer.from('{"status":{"buy":"ONLINE"}}'));
  if (getCached('GET /v1/statistic/status')) fail('non-statistic must not fan-out');
  putCache('GET /v1/statistic', 200, { h: '1' }, '{"status":{"buy":"ONLINE","sell":"ONLINE"}}');
  const fromString = getCached('GET /v1/statistic/status');
  if (!fromString || fromString.status !== 200) fail('string statistic body must fan-out');
  cache.delete('GET /v1/statistic/status');
  const statusHeaders = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
  putCache(
    'GET /v1/statistic',
    200,
    statusHeaders,
    Buffer.from(
      JSON.stringify({
        totalVolume: { buy: 1, sell: 2 },
        totalRewards: { staking: 0, ref: 0 },
        status: { buy: 'ONLINE', sell: 'ONLINE' },
      }),
    ),
  );
  const nested = getCached('GET /v1/statistic/status');
  if (!nested || nested.status !== 200) fail('statistic status fan-out');
  const nestedBody = Buffer.isBuffer(nested.body) ? nested.body.toString('utf8') : String(nested.body);
  if (nestedBody.indexOf('buy":"ONLINE') < 0 || nestedBody.indexOf('sell":"ONLINE') < 0) {
    fail('statistic status body');
  }
  putCache('GET /v1/statistic', 200, { h: '1' }, Buffer.from('{"ok":1}'));
  if (getCached('GET /v1/statistic/status')) fail('replacing statistic without status must drop fan-out');

  const resJson = fakeRes();
  sendJson(resJson, 200, { ok: 1 }, 'local');
  if (resJson.status !== 200) fail('sendJson object');
  const resBuf = fakeRes();
  sendJson(resBuf, 200, Buffer.from('{"x":1}'), 'db');
  if (String(resBuf.body).indexOf('"x"') < 0) fail('sendJson buffer');
  const resRaw = fakeRes();
  sendJson(resRaw, 200, Buffer.from('not-json'), 'db');
  if (String(resRaw.body) !== 'not-json') fail('sendJson raw');

  const resVer = fakeRes();
  sendVersion({ headers: {} }, resVer, { commit: 'x' }, 'local');
  if (resVer.status !== 200) fail('sendVersion json');
  const resHtml = fakeRes();
  sendVersion({ headers: { accept: 'text/html' } }, resHtml, { commit: 'x' }, 'local');
  if (String(resHtml.headers['content-type']).indexOf('text/html') < 0) fail('sendVersion html');

  if ((await tryDbRead('/v1/country')) !== null) fail('tryDbRead no pool');
  setPool({ query: async () => ({ rows: [{ id: 1, name: 'X', symbol: 'X', foreignName: 'X', enable: 1 }] }) });
  if (!(await tryDbRead('/v1/language'))) fail('tryDbRead language');
  if ((await tryDbRead('/nope')) !== null) fail('tryDbRead unknown');
  setPool({ query: async () => null });
  if ((await tryDbRead('/v1/country')) !== null) fail('tryDbRead null result');
  setPool(null);

  setSwaggerSpec(null);
  const rootOnlyRefreshPaths = cacheRefreshPaths();
  if (rootOnlyRefreshPaths.includes('/v1/setting/infoBanner')) fail('cacheRefreshPaths null snapshot must use roots only');
  if (rootOnlyRefreshPaths.includes('/')) fail('cacheRefreshPaths null snapshot must not include GET /');
  await refreshSwagger();
  if (!isCacheable({ method: 'GET', url: '/v1/setting/infoBanner', headers: {} })) fail('nested swagger GET is cacheable');
  if (!isKnownLocalRequest({ method: 'GET', url: '/v1/setting/infoBanner', headers: {} })) fail('infoBanner is listed');
  if (!getSwaggerSpec() || !getSwaggerSpec().paths['/v1/asset'] || getSwaggerSpec().paths['/v1/other']) {
    fail('refreshSwagger allowlist');
  }
  if (!getSwaggerSpec().paths['/v1/setting/infoBanner'] || !getSwaggerSpec().paths['/v1/asset/{id}']) {
    fail('refreshSwagger must keep listed nested paths and templates');
  }
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset/1', headers: {} })) {
    fail('nested_unfillable_forward: nested path absent from swagger snapshot must not be listed');
  }
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/asset/{id}', headers: {} })) {
    fail('nested_unfillable_forward: swagger template must not be listed');
  }
  const loadedSwagger = getSwaggerSpec();
  setSwaggerSpec({ paths: { '/v1/coin/write-only': { post: {} } } });
  if (isKnownLocalRequest({ method: 'GET', url: '/v1/coin/write-only', headers: {} })) {
    fail('nested_unfillable_forward: swagger path without GET must not be listed');
  }
  setSwaggerSpec(loadedSwagger);
  const refreshPaths = cacheRefreshPaths();
  if (refreshPaths.includes('/v1/asset/{id}')) fail('cacheRefreshPaths must not fetch swagger templates');
  if (refreshPaths.includes('/')) fail('cacheRefreshPaths must not include GET /');
  if (!refreshPaths.includes('/v1/asset')) fail('cacheRefreshPaths roots');
  if (!refreshPaths.includes('/v1/setting/infoBanner')) fail('cacheRefreshPaths nested');
  if (!refreshPaths.includes('/version')) fail('cacheRefreshPaths listed swagger path');
  if (refreshPaths.includes('/swagger') || refreshPaths.includes('/swagger-json')) {
    fail('cacheRefreshPaths must not include swagger aliases');
  }

  const port = await listen(server);
  try {
    if (!isWalletPath('/v1/wallet')) fail('isWalletPath /v1/wallet');
    if (!isWalletPath('/v1/wallet/health?x=1')) fail('isWalletPath nested query');
    if (isWalletPath('/v1/walletfoo')) fail('isWalletPath prefix boundary');
    if (isWalletPath('/v1/asset')) fail('isWalletPath /v1/asset');
    if (isWalletPath('/v1/other')) fail('isWalletPath /v1/other');
    if (!isWalletPath('/V1/Wallet/config')) fail('isWalletPath must match case-insensitively');
    if (!isWalletPath('/V1/WALLET')) fail('isWalletPath root case-insensitive');

    let got;
    const walletHits = [];
    const walletSrv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        walletHits.push({
          method: req.method,
          url: req.url,
          body: Buffer.concat(chunks).toString('utf8'),
          headers: req.headers,
        });
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    try {
      const walletPort = await listen(walletSrv);
      process.env.WALLET_API_URL = 'http://127.0.0.1:' + walletPort;
      got = await request(port, 'POST', '/v1/wallet/register/begin?x=1', { a: 1 }, undefined, 0);
      if (got.status !== 201) fail('wallet forward status');
      if (
        !walletHits.some(
          (row) =>
            row.method === 'POST' &&
            row.url === '/v1/wallet/register/begin?x=1' &&
            row.body === '{"a":1}',
        )
      ) {
        fail('wallet forward request');
      }
      if (seen.some((row) => String(row.path).startsWith('/v1/wallet'))) fail('wallet must not hit backend');

      // path_canonical: each measured bypass is a local 400 and reaches no upstream.
      for (const target of [
        '/v1/wallet/../asset',
        '/v1/asset/../wallet/config',
        '/v1/./wallet/config',
        '/v1%2fwallet/config',
        '/v1%2Fwallet/config',
        '/v1/%2e%2e/wallet/config',
        '/v1/%2E%2E/wallet/config',
        '/v1%5cwallet/config',
        '/v1%5Cwallet/config',
        '/v1\\wallet/config',
        '//v1/wallet/config',
        '/v1//wallet/config',
        'http://evil/v1/wallet/config',
        '/v1/%%32fwallet/config',
        '/v1/%%377allet/config',
        '/v1/%%361sset',
        '/v1/%wallet/config',
        '/v1/wallet#x',
        '/v1/%77allet#',
        '/v1/asset#',
        '/v1/wallet;x',
        '/v1/asset;',
      ]) {
        const walletBefore = walletHits.length;
        const backendBefore = seen.length;
        for (const method of ['GET', 'POST']) {
          const body = method === 'POST' ? { a: 1 } : undefined;
          got = await request(port, method, target, body);
          if (got.status !== 400) fail('path_canonical: ' + method + ' ' + target + ' must be 400, got ' + got.status);
          if (got.headers['x-front-api'] !== 'local') fail('path_canonical: 400 is local for ' + target);
          if (got.body.indexOf('invalid path') < 0) fail('path_canonical: 400 body for ' + target);
        }
        if (walletHits.length !== walletBefore) fail('path_canonical: ' + target + ' reached wallet-api');
        if (seen.length !== backendBefore) fail('path_canonical: ' + target + ' reached the backend');
      }
      got = await request(port, 'HEAD', '/v1/asset/../wallet/config');
      if (got.status !== 400 || got.body !== '') fail('path_canonical: HEAD 400 has an empty body');

      // path_canonical: routing decides on the forwarded path.
      const backendBeforeCanonical = seen.length;
      got = await request(port, 'GET', '/V1/wallet/config', undefined, undefined, 0);
      if (got.status !== 201 || walletHits[walletHits.length - 1].url !== '/V1/wallet/config') {
        fail('path_canonical: /V1/wallet goes to wallet-api with its path unchanged');
      }
      got = await request(port, 'GET', '/v1/%77allet/config', undefined, undefined, 0);
      if (got.status !== 201 || walletHits[walletHits.length - 1].url !== '/v1/wallet/config') {
        fail('path_canonical: /v1/%77allet goes to wallet-api as /v1/wallet');
      }
      const walletQuery = '/v1/wallet/config?next=%2Fa%2E%5C..//b&c=%77';
      got = await request(port, 'GET', walletQuery, undefined, undefined, 0);
      if (got.status !== 201 || walletHits[walletHits.length - 1].url !== walletQuery) {
        fail('path_canonical: wallet query string must pass unchanged');
      }
      if (seen.length !== backendBeforeCanonical) fail('path_canonical: wallet paths must not reach the backend');

      // forwarded_for: wallet-api sees the socket address, not the client claim.
      got = await request(
        port,
        'POST',
        '/v1/wallet/register/begin',
        { a: 2 },
        {
          'x-forwarded-for': '198.51.100.1',
          'x-real-ip': '198.51.100.2',
          forwarded: 'for=198.51.100.3',
          'cf-connecting-ip': '203.0.113.7',
        },
        0,
      );
      const walletFwd = walletHits[walletHits.length - 1].headers;
      if (walletFwd['x-forwarded-for'] !== '127.0.0.1') fail('forwarded_for: wallet X-Forwarded-For from socket');
      if (walletFwd['x-real-ip'] !== undefined || walletFwd.forwarded !== undefined) {
        fail('forwarded_for: wallet X-Real-IP / Forwarded removed');
      }
      if (walletFwd['cf-connecting-ip'] !== '203.0.113.7') fail('forwarded_for: wallet CF-Connecting-IP unchanged');

      delete process.env.WALLET_API_URL;
      got = await request(port, 'GET', '/v1/wallet/health');
      if (got.status !== 503) fail('wallet missing url status');
      if (got.body.indexOf('wallet-api unavailable') < 0) fail('wallet missing url body');
      if (got.headers['x-front-api'] !== 'wallet') fail('wallet missing url via');
      if (seen.some((row) => String(row.path).startsWith('/v1/wallet'))) fail('wallet 503 must not hit backend');

      process.env.WALLET_API_URL = ':::';
      got = await request(port, 'GET', '/v1/wallet/health');
      if (got.status !== 503) fail('wallet bad url status');
      if (got.body.indexOf('wallet-api unavailable') < 0) fail('wallet bad url body');
      if (got.headers['x-front-api'] !== 'wallet') fail('wallet bad url via');
      if (seen.some((row) => String(row.path).startsWith('/v1/wallet'))) fail('wallet bad url must not hit backend');

      delete process.env.WALLET_API_URL;
      got = await request(port, 'POST', '/v1/other', { n: 1 }, undefined, 0);
      if (got.status === 503 && got.body.indexOf('wallet-api unavailable') >= 0) {
        fail('non-wallet must not be wallet 503');
      }
      if (!seen.some((row) => row.method === 'POST' && row.path === '/v1/other')) {
        fail('non-wallet still reaches backend');
      }

      process.env.WALLET_API_URL = 'http://127.0.0.1:' + walletPort;
      const blockedWallet = fakeRes();
      blockedWallet.headersSent = true;
      proxyWallet(
        {
          method: 'GET',
          url: '/v1/wallet/health',
          headers: {},
          pipe() {
            fail('blocked wallet must not pipe');
          },
        },
        blockedWallet,
      );

      const racedWallet = fakeRes();
      const racedWalletReq = new Readable({
        read() {
          this.push(null);
        },
      });
      racedWalletReq.method = 'GET';
      racedWalletReq.url = '/v1/wallet/health';
      racedWalletReq.headers = { host: '127.0.0.1' };
      proxyWallet(racedWalletReq, racedWallet);
      racedWallet.headersSent = true;
      racedWallet.writableEnded = true;
      await sleep(50);

      process.env.WALLET_API_URL = 'http://127.0.0.1:1';
      got = await request(port, 'GET', '/v1/wallet/health', undefined, undefined, 0);
      if (got.status !== 503 || got.body.indexOf('wallet-api unavailable') < 0) {
        fail('wallet socket error');
      }
      if (got.headers['x-front-api'] !== 'wallet') fail('wallet socket error via');

      const walletUp = {
        destroyed: false,
        destroy() {
          this.destroyed = true;
        },
      };
      server.emit(
        'upgrade',
        { method: 'GET', url: '/v1/wallet/health', httpVersion: '1.1', headers: {} },
        walletUp,
        Buffer.alloc(0),
      );
      if (!walletUp.destroyed) fail('wallet upgrade must destroy socket');
      const walletUpDead = {
        destroyed: true,
        destroy() {
          fail('already destroyed wallet upgrade must not destroy again');
        },
      };
      server.emit(
        'upgrade',
        { method: 'GET', url: '/v1/wallet/health', httpVersion: '1.1', headers: {} },
        walletUpDead,
        Buffer.alloc(0),
      );
    } finally {
      delete process.env.WALLET_API_URL;
      await close(walletSrv);
    }

    const blocked = fakeRes();
    blocked.headersSent = true;
    sendVersion({ headers: { accept: 'text/html' } }, blocked, localVersion(), 'local');
    const mkReq = (urlPath) => {
      const r = new http.IncomingMessage(new net.Socket());
      r.method = 'GET';
      r.url = urlPath;
      r.headers = {};
      return r;
    };
    server.emit('request', mkReq('/'), blocked);
    putCache('GET /v1/asset', 200, { 'content-type': 'application/json' }, Buffer.from('[]'));
    server.emit('request', mkReq('/v1/asset'), blocked);
    rejectUnserved(blocked);
    const raceRes = fakeRes();
    rejectUnserved(raceRes);
    proxy(
      new Readable({
        read() {
          this.push(null);
        },
      }),
      raceRes,
    );
    const livePipe = new Readable({
      read() {
        this.push(null);
      },
    });
    livePipe.method = 'GET';
    livePipe.url = '/v1/other';
    livePipe.headers = { host: '127.0.0.1' };
    const liveRes = fakeRes();
    proxy(livePipe, liveRes);
    const noUrlProxy = new Readable({
      read() {
        this.push(null);
      },
    });
    noUrlProxy.method = 'GET';
    noUrlProxy.url = undefined;
    noUrlProxy.headers = { host: '127.0.0.1' };
    const noUrlProxyRes = fakeRes();
    proxy(noUrlProxy, noUrlProxyRes);
    const raced = fakeRes();
    const racedReq = new Readable({
      read() {
        this.push(null);
      },
    });
    racedReq.method = 'GET';
    racedReq.url = '/v1/other';
    racedReq.headers = { host: '127.0.0.1' };
    proxy(racedReq, raced);
    raced.headersSent = true;
    raced.writableEnded = true;
    const closeRes = new EventEmitter();
    closeRes.headersSent = false;
    closeRes.writableEnded = false;
    closeRes.destroyed = false;
    closeRes.writeHead = function writeHead() {
      this.headersSent = true;
    };
    closeRes.end = function end() {
      this.writableEnded = true;
    };
    const closeReq = new Readable({
      read() {
        this.push(null);
      },
    });
    closeReq.method = 'GET';
    closeReq.url = '/v1/other';
    closeReq.headers = { host: '127.0.0.1' };
    proxy(closeReq, closeRes);
    closeRes.emit('finish');
    await sleep(20);
    closeRes.emit('close');
    closeReq.emit('aborted');
    await sleep(50);

    got = await request(port, 'PUT', '/v1/other', { n: 1 }, undefined, 0);
    if (got.status !== 200 || got.body.indexOf('other') < 0) fail('unknown_forward put body');
    got = await request(port, 'GET', '/v1/other', undefined, undefined, 0);
    if (got.status !== 200 || got.body.indexOf('other') < 0) fail('unknown_forward get body');
    const otherQuery = '/v1/other?next=%2Fa%2E%5C..//b&c=%77';
    got = await request(port, 'GET', otherQuery, undefined, undefined, 0);
    if (got.status !== 200 || seen[seen.length - 1].url !== otherQuery) {
      fail('path_canonical: backend query string must pass unchanged');
    }
    got = await request(port, 'GET', '/v1/%6fther', undefined, undefined, 0);
    if (got.status !== 200 || seen[seen.length - 1].url !== '/v1/other') {
      fail('path_canonical: backend receives the canonical path routing decided on');
    }
    got = await request(
      port,
      'PUT',
      '/v1/other',
      { n: 2 },
      {
        'x-forwarded-for': '198.51.100.1',
        'x-real-ip': '198.51.100.2',
        forwarded: 'for=198.51.100.3',
        'cf-connecting-ip': '203.0.113.7',
      },
      0,
    );
    const backendFwd = seen[seen.length - 1].headers;
    if (backendFwd['x-forwarded-for'] !== '127.0.0.1') fail('forwarded_for: backend X-Forwarded-For from socket');
    if (backendFwd['x-real-ip'] !== undefined || backendFwd.forwarded !== undefined) {
      fail('forwarded_for: backend X-Real-IP / Forwarded removed');
    }
    if (backendFwd['cf-connecting-ip'] !== '203.0.113.7') fail('forwarded_for: backend CF-Connecting-IP unchanged');
    const assetIdBackendRequests = seen.filter((row) => row.method === 'GET' && row.path === '/v1/asset/1').length;
    got = await request(port, 'GET', '/v1/asset/1', undefined, undefined, 0);
    if (got.body.indexOf('not served') >= 0 || got.headers['x-front-api'] === 'local') {
      fail('nested_unfillable_forward: nested GET absent from swagger snapshot must not be a local miss');
    }
    if (got.status !== 404) fail('nested_unfillable_forward: nested GET must return the backend answer');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/asset/1').length !== assetIdBackendRequests + 1) {
      fail('nested_unfillable_forward: nested GET absent from swagger snapshot must be forwarded');
    }
    const snapshotBeforeNoSwagger = getSwaggerSpec();
    setSwaggerSpec(null);
    const bannerNoSwaggerSeen = seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting/infoBanner').length;
    got = await request(port, 'GET', '/v1/setting/infoBanner', undefined, undefined, 0);
    if (got.status !== 200 || got.body !== '') fail('nested_unfillable_forward: infoBanner without swagger must return the backend answer');
    if (got.headers['x-front-api'] !== undefined) fail('nested_unfillable_forward: infoBanner without swagger must not be answered locally');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting/infoBanner').length !== bannerNoSwaggerSeen + 1) {
      fail('nested_unfillable_forward: infoBanner without swagger must reach the backend');
    }
    cache.delete('GET /v1/setting');
    const settingRootSeen = seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting').length;
    got = await request(port, 'GET', '/v1/setting');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('listed prefix miss without swagger must stay local 503');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting').length !== settingRootSeen) {
      fail('listed prefix miss without swagger must not be forwarded');
    }
    setSwaggerSpec(snapshotBeforeNoSwagger);
    const statusMissSeen = seen.filter((row) => row.method === 'GET' && row.path === '/v1/statistic/status').length;
    cache.delete('GET /v1/statistic/status');
    got = await request(port, 'GET', '/v1/statistic/status');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('statistic status miss must be local');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/statistic/status').length !== statusMissSeen) {
      fail('statistic status must not be forwarded');
    }
    cache.delete('GET /v1/setting/infoBanner');
    const bannerBackendRequests = seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting/infoBanner').length;
    got = await request(port, 'GET', '/v1/setting/infoBanner');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('nested swagger GET before fill must be local miss');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/setting/infoBanner').length !== bannerBackendRequests) {
      fail('nested swagger GET before fill must not be forwarded');
    }

    if (!seen.some((row) => row.method === 'PUT' && row.path === '/v1/other')) fail('unknown_forward put');
    if (!seen.some((row) => row.method === 'GET' && row.path === '/v1/other')) fail('unknown_forward get');

    const swaggerJsonSeen = seen.filter((row) => row.method === 'GET' && row.path === '/swagger-json').length;
    got = await request(port, 'GET', '/swagger-json', undefined, undefined, 0);
    if (got.status !== 200) fail('swagger-json must be forwarded');
    if (got.headers['x-front-api'] === 'local') fail('swagger-json must not be local');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/swagger-json').length !== swaggerJsonSeen + 1) {
      fail('swagger-json must reach the stub backend');
    }
    const appQuerySeen = seen.filter((row) => row.method === 'GET' && row.path === '/v1/app').length;
    got = await request(port, 'GET', '/v1/app?code=x', undefined, undefined, 0);
    if (got.status !== 500) fail('app query must be forwarded');
    if (got.headers['x-front-api'] === 'local') fail('app query must not be local');
    if (seen.filter((row) => row.method === 'GET' && row.path === '/v1/app').length !== appQuerySeen + 1) {
      fail('app query must reach the stub backend');
    }

    got = await request(port, 'GET', '/version');
    if (got.status !== 200 || got.body.indexOf('front-api') < 0) fail('version json');
    if (JSON.parse(got.body).upstreams.backend.commit !== 'backend-sha') fail('upstream_status in version json');
    got = await request(port, 'GET', '/version', undefined, { accept: 'text/html' });
    if (String(got.headers['content-type']).indexOf('text/html') < 0) fail('version html');
    got = await request(port, 'HEAD', '/version', undefined, { accept: 'text/html' });
    if (got.status !== 200 || got.body !== '' || !(+got.headers['content-length'] > 0)) fail('version html HEAD');

    cache.clear();
    got = await request(port, 'HEAD', '/v1/asset');
    if (got.status !== 503 || got.body !== '' || got.headers['x-front-api'] !== 'local') fail('HEAD cache miss must be local');
    got = await request(port, 'GET', '/v1/statistic');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('cache miss must not proxy');
    putCache('GET /v1/statistic', 200, { 'content-type': 'application/json' }, Buffer.from('{"ok":1}'));
    got = await request(port, 'GET', '/v1/statistic');
    if (got.headers['x-front-api'] !== 'hit') fail('cache hit');
    got = await request(port, 'GET', '/v1/statistic/status');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('ok:1 statistic must not serve status');

    setPool({
      query: async () => ({
        rows: [
          {
            id: 1,
            symbol: 'CH',
            name: 'Switzerland',
            foreignName: 'X',
            ipEnable: 1,
            fatfEnable: 1,
            dfxEnable: 1,
            dfxOrganizationEnable: 0,
            nationalityStepEnable: 1,
            bankEnable: 1,
            checkoutEnable: 0,
            cryptoEnable: 1,
          },
        ],
      }),
    });
    got = await request(port, 'GET', '/v1/country');
    if (got.status !== 200 || got.headers['x-front-api'] !== 'db') fail('db country');
    cache.delete('GET /v1/country');
    setPool({ query: async () => null });
    got = await request(port, 'GET', '/v1/language');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('db null');
    putCache('GET /v1/language', 200, { 'content-type': 'application/json' }, Buffer.from('{"s":1}'));
    cache.get('GET /v1/language').exp = Date.now() - 1;
    setPool({
      query: async () => {
        throw new Error('db down');
      },
    });
    got = await request(port, 'GET', '/v1/language');
    if (got.headers['x-front-api'] === 'stale') fail('db catch must not serve stale');
    if (got.body.includes('{"s":1}')) fail('db catch must not replay expired cache');
    cache.delete('GET /v1/language');
    cache.clear();
    got = await request(port, 'GET', '/v1/language');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('db catch must not proxy');
    setPool(null);
    putCache('GET /v1/asset', 200, { 'content-type': 'application/json' }, Buffer.from('{"public":true}'));
    const authAssetSeen = seen.filter((row) => row.method === 'GET' && row.path === '/v1/asset').length;
    got = await request(port, 'GET', '/v1/asset', undefined, { authorization: 'Bearer x' }, 0);
    if (got.status !== 200 || got.headers['x-front-api'] === 'hit' || got.body.includes('public')) {
      fail('auth GET must be forwarded, not read the public cache');
    }
    const authRows = seen.filter((row) => row.method === 'GET' && row.path === '/v1/asset');
    if (authRows.length !== authAssetSeen + 1) fail('auth GET must be forwarded');
    if (authRows[authRows.length - 1].authorization !== 'Bearer x') {
      fail('auth GET must forward the authorization header');
    }

    await new Promise((resolve, reject) => {
      const held = [];
      const hanging = net.createServer((sock) => held.push(sock));
      hanging.listen(0, '127.0.0.1', () => {
        const hPort = hanging.address().port;
        const req = http.request({ hostname: '127.0.0.1', port: hPort, path: '/', method: 'GET' });
        let timedOut = false;
        attachRequestTimeout(req, 50, () => {
          timedOut = true;
          req.destroy();
        });
        req.on('error', () => {
          for (const sock of held) sock.destroy();
          hanging.close(() => (timedOut ? resolve() : reject(new Error('timeout'))));
        });
        req.end();
      });
      hanging.on('error', reject);
    });

    const listedUp = new net.Socket();
    const listedUpConnects = seen.length;
    server.emit(
      'upgrade',
      { method: 'GET', url: '/v1/asset', httpVersion: '1.1', headers: {} },
      listedUp,
      Buffer.alloc(0),
    );
    await sleep(40);
    if (!listedUp.destroyed) fail('listed upgrade must close locally');
    if (seen.length !== listedUpConnects) fail('listed upgrade must not reach the backend');

    // path_canonical: an upgrade routes on the same checked target as a request.
    for (const unsafeUpUrl of [
      '/v1/../socket',
      '/socket%2f..',
      '//socket',
      '/v1/%%377allet/config',
      '/v1/%%361sset',
      '/v1/%%32fwallet/config',
      '/v1/wallet#x',
      '/v1/%77allet#',
      '/v1/asset#',
      '/v1/wallet;x',
      '/v1/asset;',
      '/v1/wallet x',
      '/v1/wallet ',
      '/v1/wallet[x]',
    ]) {
      const unsafeUp = new net.Socket();
      const unsafeUpConnects = seen.length;
      server.emit('upgrade', { method: 'GET', url: unsafeUpUrl, httpVersion: '1.1', headers: {} }, unsafeUp, Buffer.alloc(0));
      await sleep(40);
      if (!unsafeUp.destroyed) fail('path_canonical: unsafe upgrade must close locally: ' + unsafeUpUrl);
      if (seen.length !== unsafeUpConnects) fail('path_canonical: unsafe upgrade must not reach the backend: ' + unsafeUpUrl);
    }
    const encodedListedUp = new net.Socket();
    const encodedListedUpConnects = seen.length;
    server.emit('upgrade', { method: 'GET', url: '/v1/%61sset', httpVersion: '1.1', headers: {} }, encodedListedUp, Buffer.alloc(0));
    await sleep(40);
    if (!encodedListedUp.destroyed) fail('path_canonical: encoded listed upgrade must close locally');
    if (seen.length !== encodedListedUpConnects) fail('path_canonical: encoded listed upgrade must not reach the backend');

    // forwarded_for: a tunnelled upgrade gets its headers from forwardHeaders,
    // so the backend sees the socket address and none of the client claims.
    const fwdUp = new net.Socket();
    server.emit(
      'upgrade',
      {
        method: 'GET',
        url: '/socket?forwarded_for=1',
        httpVersion: '1.1',
        headers: {
          'x-forwarded-for': '198.51.100.1',
          'x-real-ip': '198.51.100.2',
          forwarded: 'for=198.51.100.3',
          'cf-connecting-ip': '203.0.113.7',
        },
        socket: { remoteAddress: '192.0.2.44' },
      },
      fwdUp,
      Buffer.alloc(0),
    );
    await sleep(60);
    const fwdUpRow = seen.find((row) => row.url === '/socket?forwarded_for=1');
    if (!fwdUpRow) {
      fail('forwarded_for: upgrade must be tunnelled to the backend');
    } else {
      if (fwdUpRow.headers['x-forwarded-for'] !== '192.0.2.44') fail('forwarded_for: upgrade X-Forwarded-For from socket');
      if (fwdUpRow.headers['x-real-ip'] !== undefined || fwdUpRow.headers.forwarded !== undefined) {
        fail('forwarded_for: upgrade X-Real-IP / Forwarded removed');
      }
      if (fwdUpRow.headers['cf-connecting-ip'] !== '203.0.113.7') fail('forwarded_for: upgrade CF-Connecting-IP unchanged');
    }
    fwdUp.destroy();
    await sleep(20);

    const upClient = new net.Socket();
    server.emit(
      'upgrade',
      {
        method: 'GET',
        url: '/socket',
        httpVersion: '1.1',
        headers: { host: '127.0.0.1', 'x-empty': undefined, 'x-list': ['a', 'b'] },
      },
      upClient,
      Buffer.from('extra'),
    );
    await sleep(50);
    upClient.emit('error', new Error('upgrade client'));
    upClient.emit('close');
    upClient.destroy();
    const deadUp = new net.Socket();
    deadUp.destroy();
    server.emit('upgrade', { method: 'GET', url: '/socket', httpVersion: '1.1', headers: {} }, deadUp, Buffer.alloc(0));
    const alreadyDead = new net.Socket();
    alreadyDead.destroyed = true;
    server.emit('upgrade', { method: 'GET', url: '/socket', httpVersion: '1.1', headers: {} }, alreadyDead, Buffer.alloc(0));
    const upFirst = new net.Socket();
    server.emit('upgrade', { method: 'GET', url: '/socket', httpVersion: '1.1', headers: {} }, upFirst, Buffer.alloc(0));
    await sleep(40);
    const raceSock = new net.Socket();
    server.emit('upgrade', { method: 'GET', url: '/socket', httpVersion: '1.1', headers: {} }, raceSock, Buffer.alloc(0));
    raceSock.destroy();
    await sleep(80);

    const sent = fakeRes();
    sent.headersSent = true;
    rejectUnserved(sent);
    const noUrl = fakeRes();
    const noUrlReq = new http.IncomingMessage(new net.Socket());
    noUrlReq.method = 'GET';
    noUrlReq.url = undefined;
    noUrlReq.headers = {};
    server.emit('request', noUrlReq, noUrl);

    await refreshSwagger();
    await refreshCache();
    if (getCached('GET /v1/country')) fail('refreshCache must skip non-200');
    if (getCached('GET /')) fail('refreshCache must not fill GET /');
    if (!getCached('GET /v1/setting/infoBanner')) fail('refreshCache must fill listed nested swagger GET');
    if (getCached('GET /v1/setting/invalid')) fail('refreshCache must not fill a non-JSON 200');
    if (!getCached('GET /v1/statistic/status')) fail('refreshCache must fan-out statistic status');
    if (getCached('GET /v1/other')) fail('refreshCache must not fill a path outside the allowlist');
    got = await request(port, 'GET', '/');
    if (got.status !== 302) fail('GET / must 302');
    if (got.headers.location !== 'swagger') fail('GET / Location swagger');
    if (got.headers['x-front-api'] !== 'local') fail('GET / x-front-api local');
    if (got.body.indexOf('not served') >= 0) fail('GET / must not be not served');
    got = await request(port, 'HEAD', '/', undefined, undefined, 0);
    if (got.status !== 302) fail('HEAD / must 302');
    if (got.headers.location !== 'swagger') fail('HEAD / Location swagger');
    if (got.body) fail('HEAD / must have empty body');
    got = await request(port, 'GET', '/v1/setting/infoBanner');
    if (got.status !== 200 || got.body !== '' || got.headers['x-front-api'] !== 'hit') {
      fail('empty_body_cache: GET must serve the cached empty body');
    }
    if (got.headers['content-length'] !== '0') fail('empty_body_cache: GET content-length 0');
    got = await request(port, 'HEAD', '/v1/setting/infoBanner');
    if (got.status !== 200 || got.body !== '' || got.headers['x-front-api'] !== 'hit') {
      fail('empty_body_cache: HEAD must serve the cached empty body');
    }
    if (got.headers['content-length'] !== '0') fail('empty_body_cache: HEAD content-length 0');
    got = await request(port, 'GET', '/v1/statistic/status');
    if (got.status !== 200 || got.body.indexOf('buy":"ONLINE') < 0 || got.body.indexOf('sell":"ONLINE') < 0) {
      fail('statistic status from list root');
    }
    if (got.headers['x-front-api'] !== 'hit') fail('statistic status cache hit');
    got = await request(port, 'HEAD', '/v1/statistic/status');
    if (got.status !== 200 || got.body !== '' || got.headers['x-front-api'] !== 'hit') {
      fail('HEAD statistic status must share GET cache');
    }
    got = await request(port, 'GET', '/v1/asset?x=1', undefined, undefined, 0);
    if (got.status !== 200 || got.headers['x-front-api'] === 'hit') fail('query must be forwarded');
    if (!seen.some((row) => row.method === 'GET' && row.url === '/v1/asset?x=1')) {
      fail('query must reach the stub with the query string intact');
    }
    got = await request(port, 'HEAD', '/v1/asset');
    if (got.status !== 200 || got.headers['x-front-api'] !== 'hit') fail('HEAD must share GET cache');
    if (got.body !== '') fail('HEAD cache hit must have empty body');
    got = await request(port, 'GET', '/v1/%61sset');
    if (got.status !== 200 || got.headers['x-front-api'] !== 'hit') {
      fail('path_canonical: an escaped listed path is routed on its canonical form');
    }
    got = await request(port, 'GET', '/v1/asset');
    if (got.status !== 200 || got.body.indexOf('BTC') < 0) fail('ttl_expire: prime');
    got = await request(port, 'GET', '/v1/asset');
    if (got.headers['x-front-api'] !== 'hit') fail('ttl_expire: cache hit before expiry');
    await new Promise((r) => setTimeout(r, 2200));
    await close(backend);
    await refreshCache();
    got = await request(port, 'GET', '/v1/asset');
    if (got.status !== 503) fail('ttl_expire: expected 503');
    if (got.body.indexOf('not served') < 0) fail('ttl_expire: expected not served');
    if (got.body.indexOf('BTC') >= 0) fail('ttl_expire: must not replay expired cache body');
    rejectUnserved(fakeRes());
    const blockedProxy = fakeRes();
    blockedProxy.headersSent = true;
    proxy({ method: 'GET', url: '/v1/other', headers: {}, pipe() {} }, blockedProxy);
    const deadLog = captureStderr();
    got = await request(port, 'PUT', '/v1/other', { n: 1 }, undefined, 0);
    deadLog.restore();
    if (!deadLog.lines.some((line) => line.includes('proxy error'))) {
      fail('client_gone_quiet: a refused backend connection while the client waits must still log a proxy error');
    }
    if (got.status !== 503) fail('unknown_forward dead backend');
    if (!got.body.includes('backend-api unavailable')) fail('unknown_forward dead body');
    if (got.body.includes('not served')) fail('unknown dead backend must still be forwarded');
    const late = fakeRes();
    const lateReq = new Readable({
      read() {
        this.push(null);
      },
    });
    lateReq.method = 'GET';
    lateReq.url = '/v1/other';
    lateReq.headers = {};
    proxy(lateReq, late);
    late.headersSent = true;
    late.writableEnded = true;
    await sleep(50);
    cache.clear();
    putCache('GET /v1/statistic', 200, { 'content-type': 'application/json' }, Buffer.from('{"stale":true}'));
    cache.get('GET /v1/statistic').exp = Date.now() - 1;
    got = await request(port, 'GET', '/v1/statistic');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('expired cache after backend down must be not served');
    if (got.body.includes('{"stale":true}')) fail('must not replay expired cache body');
    cache.clear();
    got = await request(port, 'GET', '/v1/statistic');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('miss after backend down must be not served');

    const heldHang = [];
    const hang = net.createServer((c) => heldHang.push(c));
    await new Promise((resolve, reject) => {
      hang.listen(bPort, '127.0.0.1', resolve);
      hang.on('error', reject);
    });
    got = await request(port, 'GET', '/v1/coin');
    if (got.status !== 503 || got.body.indexOf('not served') < 0) fail('hanging backend must not be contacted');
    if (heldHang.length !== 0) fail('hanging backend must receive no client request');

    // client_gone_quiet: clients that leave while the backend has not answered yet.
    const goneLog = captureStderr();
    const goneGet = http.request({ hostname: '127.0.0.1', port, path: '/v1/other', method: 'GET' });
    goneGet.on('error', () => {});
    goneGet.end();
    const goneGetForwarded = await waitFor(() => heldHang.length === 1, 1000);
    goneGet.destroy();
    const goneBody = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/v1/other',
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'content-length': 10 },
    });
    goneBody.on('error', () => {});
    goneBody.write('{"n"');
    const goneBodyForwarded = await waitFor(() => heldHang.length === 2, 1000);
    goneBody.destroy();
    for (const c of heldHang) c.resume();
    const upstreamCut = await waitFor(() => heldHang.every((c) => c.destroyed), 1000);
    await sleep(20);
    goneLog.restore();
    if (!goneGetForwarded || !goneBodyForwarded) fail('client_gone_quiet: both requests must reach the hanging backend');
    if (!upstreamCut) fail('client_gone_quiet: a client that leaves must cut the upstream request');
    if (goneLog.lines.some((line) => line.includes('proxy error'))) {
      fail('client_gone_quiet: a client that left before the backend answered must not log a proxy error');
    }

    await refreshSwagger();
    for (const c of heldHang) c.destroy();
    await close(hang);

    // stale_socket_retry: the upstream closes a reused keep-alive connection
    // without an answer. A GET is sent once more on a new connection (warn),
    // a PUT with a body is not (503, proxy error with its route), and a retry
    // that fails as well stays a proxy error.
    let dropEveryRequest = false;
    const staleSockets = [];
    const stale = net.createServer((c) => {
      staleSockets.push(c);
      let answered = false;
      let head = '';
      c.on('error', () => {});
      c.on('data', (chunk) => {
        if (answered || dropEveryRequest) {
          c.destroy();
          return;
        }
        head += chunk;
        if (!head.includes('\r\n\r\n')) return;
        answered = true;
        c.write(
          'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 4\r\n' +
            'connection: keep-alive\r\nkeep-alive: timeout=60\r\n\r\n"ok"',
        );
      });
    });
    await new Promise((resolve, reject) => {
      stale.listen(bPort, '127.0.0.1', resolve);
      stale.on('error', reject);
    });
    const staleLog = captureStderr();
    const staleGot = [];
    try {
      staleGot.push(await request(port, 'GET', '/v1/other/1', undefined, undefined, 0));
      staleGot.push(await request(port, 'GET', '/v1/other/2?x=1', undefined, undefined, 0));
      staleGot.push(await request(port, 'GET', '/v1/other/3', undefined, undefined, 0));
      staleGot.push(await request(port, 'PUT', '/v1/other/4', { n: 1 }, undefined, 0));
      staleGot.push(await request(port, 'GET', '/v1/other/5', undefined, undefined, 0));
      dropEveryRequest = true;
      staleGot.push(await request(port, 'GET', '/v1/other/6', undefined, undefined, 0));
    } finally {
      staleLog.restore();
      for (const c of staleSockets) c.destroy();
      await close(stale);
    }
    const staleStatus = staleGot.map((r) => r.status).join(',');
    if (staleStatus !== '200,200,200,503,200,503') fail('stale_socket_retry: statuses ' + staleStatus);
    if (staleGot[1].body !== '"ok"') fail('stale_socket_retry: the GET sent again must return the upstream answer');
    const staleWarns = staleLog.lines.filter((line) => line.includes('proxy warn'));
    const staleErrors = staleLog.lines.filter((line) => line.includes('proxy error'));
    if (staleWarns.length !== 2 || !staleWarns[0].includes('reused connection closed, sent again GET /v1/other')) {
      fail('stale_socket_retry: a GET on a closed reused connection must warn with its route: ' + staleWarns.join(''));
    }
    if (staleWarns.some((line) => line.includes('/2') || line.includes('x=1'))) {
      fail('stale_socket_retry: the log route must leave out the path after the area and the query');
    }
    if (
      staleErrors.length !== 2 ||
      !staleErrors[0].includes('proxy error PUT /v1/other reused=true retry=false') ||
      !staleErrors[1].includes('proxy error GET /v1/other reused=false retry=true')
    ) {
      fail('stale_socket_retry: a PUT and a failed retry must log a proxy error with route and state: ' + staleErrors.join(''));
    }

    await new Promise((resolve) => {
      const sock = net.connect(bPort, '127.0.0.1');
      sock.on('error', () => resolve());
      sock.on('connect', () => {
        sock.destroy();
        resolve();
      });
      setTimeout(resolve, 100);
    });
  } finally {
    await close(server);
  }

  const badJson = http.createServer((req, res) => {
    res.end('not-json');
  });
  const bjPort = await listen(badJson);
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `process.env.BACKEND_URL=${JSON.stringify('http://127.0.0.1:' + bjPort)};
const s=require(${JSON.stringify(serverJs)});
s.refreshSwagger().then(()=>process.exit(0));`,
      ],
      { env: childEnv() },
    );
    child.on('exit', () => resolve());
    child.on('error', reject);
    setTimeout(() => child.kill('SIGKILL'), 5000);
  });
  await close(badJson);

  const emptySwagger = http.createServer((req, res) => {
    res.writeHead(200, {});
    res.end();
  });
  const esPort = await listen(emptySwagger);
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `process.env.BACKEND_URL=${JSON.stringify('http://127.0.0.1:' + esPort)};
const s=require(${JSON.stringify(serverJs)});
s.refreshSwagger().then(()=>process.exit(0));`,
      ],
      { env: childEnv() },
    );
    child.on('exit', () => resolve());
    child.on('error', reject);
    setTimeout(() => child.kill('SIGKILL'), 5000);
  });
  await close(emptySwagger);

  const noPaths = http.createServer(jsonHandler({ '/swagger-json': { info: {} } }));
  const npPort = await listen(noPaths);
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `process.env.BACKEND_URL=${JSON.stringify('http://127.0.0.1:' + npPort)};
const s=require(${JSON.stringify(serverJs)});
s.refreshSwagger().then(()=>process.exit(0));`,
      ],
      { env: childEnv() },
    );
    child.on('exit', () => resolve());
    child.on('error', reject);
    setTimeout(() => child.kill('SIGKILL'), 5000);
  });
  await close(noPaths);

  await close(backend);

  const missing = spawnSync(process.execPath, [serverJs], {
    env: childEnv({ BACKEND_URL: '' }),
    encoding: 'utf8',
    timeout: 5000,
  });
  if (missing.status === 0) fail('BACKEND_URL required');
  const missing2 = spawnSync(process.execPath, [serverJs], {
    env: childEnv({ BACKEND_URL: undefined }),
    encoding: 'utf8',
    timeout: 5000,
  });
  void missing2;

  const sqlMiss = spawnSync(process.execPath, [serverJs], {
    env: childEnv({ BACKEND_URL: 'http://127.0.0.1:9', SQL_HOST: '127.0.0.1', SQL_PORT: '', SQL_DB: '', SQL_USERNAME: '' }),
    encoding: 'utf8',
    timeout: 5000,
  });
  if (sqlMiss.status === 0) fail('SQL incomplete');

  const sqlSsl = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
process.env.SQL_HOST='127.0.0.1';
process.env.SQL_PORT='5432';
process.env.SQL_DB='db';
process.env.SQL_USERNAME='u';
process.env.SQL_PASSWORD='';
process.env.SQL_SSL='true';
const s=require(${JSON.stringify(serverJs)});
if(!s.getPool()) process.exit(2);
s.getPool().emit('error', new Error('boom'));
process.exit(0);`,
    ],
    { env: childEnv(), encoding: 'utf8', timeout: 8000 },
  );
  if (sqlSsl.status !== 0) fail('sql ssl ' + (sqlSsl.stderr || sqlSsl.status));

  const sqlPlain = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
process.env.SQL_HOST='127.0.0.1';
process.env.SQL_PORT='5432';
process.env.SQL_DB='db';
process.env.SQL_USERNAME='u';
process.env.SQL_PASSWORD='p';
delete process.env.SQL_SSL;
const s=require(${JSON.stringify(serverJs)});
if(!s.getPool()) process.exit(2);
process.exit(0);`,
    ],
    { env: childEnv(), encoding: 'utf8', timeout: 8000 },
  );
  if (sqlPlain.status !== 0) fail('sql plain ' + (sqlPlain.stderr || sqlPlain.status));

  const { req: dReq, res: dRes } = mockReqRes();
  attachResponseBudget(dReq, dRes, 15);
  await sleep(40);
  if (dRes.status !== 503) fail('deadline 503');
  if (String(dRes.body).indexOf('response deadline exceeded') < 0) fail('deadline body');
  if (!dRes.headers || dRes.headers.connection !== 'close') fail('deadline 503 connection close');
  if (dReq.destroyed) fail('deadline 503 must not destroy before flush');

  const { req: kReq, res: kRes } = mockReqRes();
  kRes.end = function end(body) {
    this.body = body;
  };
  attachResponseBudget(kReq, kRes, 15);
  await sleep(40);
  if (kRes.status !== 503) fail('hard cut 503');
  if (!kReq.destroyed) fail('hard cut after 503 without finish');

  const { req: hReq, res: hRes } = mockReqRes();
  attachResponseBudget(hReq, hRes, 15);
  hRes.writeHead(200, {});
  await sleep(40);
  if (!hReq.destroyed) fail('deadline after headers');

  const { req: eReq, res: eRes } = mockReqRes();
  eRes.headersSent = true;
  eRes.writableEnded = true;
  attachResponseBudget(eReq, eRes, 15);
  await sleep(40);
  if (!eReq.destroyed) fail('deadline must cut ended-but-unfinished drain');

  const { req: zReq, res: zRes } = mockReqRes();
  zRes.headersSent = true;
  zRes.destroyed = true;
  attachResponseBudget(zReq, zRes, 15);
  await sleep(40);
  if (zReq.destroyed) fail('deadline must not destroy already-destroyed response');

  const loggedPg = [];
  const origPgErr = console.error;
  console.error = function error(...args) {
    loggedPg.push(args.join(' '));
  };
  const fakePool = new EventEmitter();
  attachPoolGuards(fakePool);
  fakePool.emit('connect', { query: () => Promise.resolve() });
  let dropped = false;
  fakePool.emit('connect', {
    query: () => Promise.reject(new Error('no timeout')),
    release(force) {
      dropped = force === true;
    },
  });
  fakePool.emit('connect', {
    query: () => Promise.reject(new Error('no timeout')),
    end() {
      dropped = true;
    },
  });
  await onPoolConnect({ query: () => Promise.resolve('ok') });
  await sleep(20);
  console.error = origPgErr;
  if (!loggedPg.some((line) => line.indexOf('pg statement_timeout') >= 0)) fail('pool statement_timeout error');
  if (!dropped) fail('pool SET fail must drop client');

  const { req: fReq, res: fRes } = mockReqRes();
  attachResponseBudget(fReq, fRes, 20);
  sendJson(fRes, 200, { ok: 1 }, 'local');
  if (fRes.status !== 200) fail('budget fast send');
  await sleep(40);
  sendJson(fRes, 500, { ok: 0 }, 'local');
  if (fRes.status !== 200) fail('sendJson after headers');
  if (canWrite(fRes)) fail('canWrite after send');

  const logged = [];
  const origErr = console.error;
  console.error = function error(...args) {
    logged.push(args.join(' '));
  };
  const { req: sReq, res: sRes } = mockReqRes();
  attachResponseBudget(sReq, sRes);
  await sleep(120);
  console.error = origErr;
  if (sRes.status !== 503) fail('default deadline 503');
  if (!logged.some((line) => line.indexOf('ERROR response exceeded') >= 0)) fail('over budget ERROR log');

  const cap = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
delete process.env.REQUEST_TIMEOUT_MS;
const s=require(${JSON.stringify(serverJs)});
if(s.MAX_RESPONSE_MS!==100) process.exit(2);
if(s.REQUEST_TIMEOUT_MS!==100) process.exit(3);
process.exit(0);`,
    ],
    { env: childEnv({ REQUEST_TIMEOUT_MS: '' }), encoding: 'utf8', timeout: 3000 },
  );
  if (cap.status !== 0) fail('MAX_RESPONSE_MS cap default: ' + cap.status);

  const capHigh = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
process.env.REQUEST_TIMEOUT_MS='20000';
const s=require(${JSON.stringify(serverJs)});
if(s.REQUEST_TIMEOUT_MS!==100) process.exit(2);
process.exit(0);`,
    ],
    { env: childEnv({ REQUEST_TIMEOUT_MS: '20000' }), encoding: 'utf8', timeout: 3000 },
  );
  if (capHigh.status !== 0) fail('REQUEST_TIMEOUT_MS must not exceed 100: ' + capHigh.status);

  const capZero = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
process.env.REQUEST_TIMEOUT_MS='0';
const s=require(${JSON.stringify(serverJs)});
if(s.REQUEST_TIMEOUT_MS!==100) process.exit(2);
process.exit(0);`,
    ],
    { env: childEnv({ REQUEST_TIMEOUT_MS: '0' }), encoding: 'utf8', timeout: 3000 },
  );
  if (capZero.status !== 0) fail('REQUEST_TIMEOUT_MS=0 must not disable timeout: ' + capZero.status);

  const pgThrow = spawnSync(
    process.execPath,
    ['-r', path.join(repoRoot, 'test', 'preload-pg-throw.js'), serverJs],
    {
      env: childEnv({
        BACKEND_URL: 'http://127.0.0.1:9',
        SQL_HOST: '127.0.0.1',
        SQL_PORT: '5432',
        SQL_DB: 'db',
        SQL_USERNAME: 'u',
        SQL_PASSWORD: 'p',
      }),
      encoding: 'utf8',
      timeout: 5000,
    },
  );
  if (pgThrow.status === 0) fail('pg throw');

  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
    boot();
  });
  await close(server);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
    setPool({ query: async () => ({ rows: [] }) });
    boot();
  });
  await close(server);

  const listenOff = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverJs], {
      env: childEnv({ BACKEND_URL: 'http://127.0.0.1:9', PORT: '0', BIND: '127.0.0.1' }),
    });
    let out = '';
    const done = () => {
      child.kill('SIGTERM');
      resolve(out);
    };
    child.stdout.on('data', (d) => {
      out += d;
      if (out.indexOf('listening') >= 0) done();
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('error', reject);
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve(out);
    }, 4000);
  });
  if (listenOff.indexOf('listening') < 0) fail('listen off: ' + listenOff);

  const listenOn = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverJs], {
      env: childEnv({
        BACKEND_URL: 'http://127.0.0.1:9',
        PORT: '0',
        BIND: '127.0.0.1',
        SQL_HOST: '127.0.0.1',
        SQL_PORT: '5432',
        SQL_DB: 'db',
        SQL_USERNAME: 'u',
        SQL_PASSWORD: 'p',
      }),
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      if (out.indexOf('listening') >= 0) child.kill('SIGTERM');
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    child.on('exit', () => resolve(out));
    child.on('error', reject);
    setTimeout(() => child.kill('SIGKILL'), 4000);
  });
  if (listenOn.indexOf('db-read on') < 0 && listenOn.indexOf('listening') < 0) fail('listen on: ' + listenOn);

  const httpsChild = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='https://127.0.0.1';
const http=require('http');
const s=require(${JSON.stringify(serverJs)});
s.server.listen(0,'127.0.0.1',()=>{
  http.get({hostname:'127.0.0.1',port:s.server.address().port,path:'/v1/setting'},(res)=>{
    res.resume();
    res.on('end',()=>s.server.close(()=>process.exit(0)));
  }).on('error',()=>s.server.close(()=>process.exit(0)));
});`,
    ],
    { env: childEnv(), encoding: 'utf8', timeout: 8000 },
  );
  void httpsChild;

  const http80 = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1';
const http=require('http');
const s=require(${JSON.stringify(serverJs)});
s.server.listen(0,'127.0.0.1',()=>{
  http.get({hostname:'127.0.0.1',port:s.server.address().port,path:'/v1/bank'},(res)=>{
    res.resume();
    res.on('end',()=>s.server.close(()=>process.exit(0)));
  }).on('error',()=>s.server.close(()=>process.exit(0)));
});`,
    ],
    { env: childEnv(), encoding: 'utf8', timeout: 8000 },
  );
  void http80;
  const bootErr = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
process.env.FRONT_API_EXIT_AFTER_BOOT='1';
const s=require(${JSON.stringify(serverJs)});
if(!s.maybeExitAfterBoot()) process.exit(2);
s.server.emit('error', new Error('boot fail'));
setTimeout(()=>process.exit(3), 1000);`,
    ],
    { env: childEnv({ FRONT_API_EXIT_AFTER_BOOT: '1' }), encoding: 'utf8', timeout: 3000 },
  );
  if (bootErr.status !== 1) fail('maybeExitAfterBoot error exit: ' + bootErr.status);

  console.log('ok front-api server.js');
}

main().catch((err) => {
  console.error('FAIL:', err && err.stack ? err.stack : err);
  process.exit(1);
});
