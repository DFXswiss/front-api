'use strict';

// Pins for the forward path: a client that goes away is a cancellation, not a
// proxy error, and a bodyless GET/HEAD/OPTIONS rides out a short window in
// which the backend refuses connections.

const http = require('http');
const net = require('net');
const path = require('path');

const serverJs = path.join(__dirname, '..', 'server.js');
const RETRY_WINDOW_MS = 600;
const UNAVAILABLE_BODY = '{"statusCode":503,"message":"backend-api unavailable","retryAfter":30}';

function fail(msg) {
  process.stderr.write('FAIL: ' + msg + '\n');
  process.exit(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function within(promise, ms, msg) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => fail(msg), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function listenOn(srv, port) {
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve(srv.address().port));
  });
}

function close(srv) {
  return new Promise((resolve) => {
    if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
    srv.close(() => resolve());
  });
}

// `body` is sent with a content-length; `chunkedBody` without one, so the
// request carries transfer-encoding: chunked.
function request(port, method, urlPath, body, chunkedBody) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const payload = body === undefined ? null : Buffer.from(body);
    const headers = payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {};
    if (chunkedBody !== undefined) headers['transfer-encoding'] = 'chunked';
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          ms: Date.now() - t0,
        });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    if (chunkedBody !== undefined) req.write(chunkedBody);
    req.end();
  });
}

// Starts a request and destroys it from the client side once `whenToCancel`
// resolves. Resolves with whether any response reached the client.
function cancelledRequest(port, method, urlPath, whenToCancel) {
  return new Promise((resolve) => {
    let isAnswered = false;
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method }, (res) => {
      isAnswered = true;
      res.resume();
    });
    req.on('error', () => {});
    req.on('close', () => resolve(isAnswered));
    req.end();
    whenToCancel.then(() => req.destroy());
  });
}

// A backend that accepts requests and never answers; `received` resolves when
// the first request arrives and `closed` when its connection goes away.
function holdingBackend() {
  let onReceived;
  let onClosed;
  const received = new Promise((resolve) => {
    onReceived = resolve;
  });
  const closed = new Promise((resolve) => {
    onClosed = resolve;
  });
  const srv = http.createServer((req) => {
    req.socket.on('close', onClosed);
    onReceived();
  });
  return { srv, received, closed };
}

function okBackend(hits) {
  return http.createServer((req, res) => {
    hits.push(req.method + ' ' + req.url);
    res.writeHead(200, { 'content-type': 'application/json', 'x-backend': 'yes' });
    res.end(req.method === 'HEAD' ? undefined : '{"ok":1}');
  });
}

function expectUnavailable(got, label) {
  if (got.status !== 503) fail(label + ': status ' + got.status);
  if (got.body !== UNAVAILABLE_BODY) fail(label + ': body ' + got.body);
  if (got.headers['content-type'] !== 'application/json') fail(label + ': content-type');
  if (got.headers['retry-after'] !== '30') fail(label + ': retry-after');
  if (got.headers['access-control-allow-origin'] !== '*') fail(label + ': access-control-allow-origin');
}

async function main() {
  const bPort = await freePort();
  process.env.BACKEND_URL = 'http://127.0.0.1:' + bPort;
  process.env.BACKEND_RETRY_WINDOW_MS = String(RETRY_WINDOW_MS);
  process.env.REQUEST_TIMEOUT_MS = '50';
  delete process.env.SQL_HOST;
  delete process.env.WALLET_API_URL;

  const s = require(serverJs);
  const front = s.server;
  const port = await listenOn(front, 0);

  const logged = [];
  const origError = console.error;
  console.error = function error(...args) {
    logged.push(args.join(' '));
  };
  const proxyErrors = () => logged.filter((line) => line.startsWith('proxy error'));
  const resetLog = () => {
    logged.length = 0;
  };

  try {
    // proxy_cancel_quiet: a client that disconnects before the backend answers.
    for (const method of ['GET', 'POST']) {
      resetLog();
      const held = holdingBackend();
      await listenOn(held.srv, bPort);
      const isAnswered = await cancelledRequest(port, method, '/v1/held', held.received);
      await within(held.closed, 1000, 'proxy_cancel_quiet: ' + method + ' upstream must be destroyed');
      await sleep(50);
      if (isAnswered) fail('proxy_cancel_quiet: ' + method + ' must send nothing');
      if (proxyErrors().length !== 0) fail('proxy_cancel_quiet: ' + method + ' logged ' + JSON.stringify(logged));
      await close(held.srv);
    }

    // proxy_cancel_quiet: the same for the wallet forward.
    {
      resetLog();
      const held = holdingBackend();
      const wPort = await listenOn(held.srv, 0);
      process.env.WALLET_API_URL = 'http://127.0.0.1:' + wPort;
      const isAnswered = await cancelledRequest(port, 'GET', '/v1/wallet/held', held.received);
      await within(held.closed, 1000, 'proxy_cancel_quiet: wallet upstream must be destroyed');
      await sleep(50);
      if (isAnswered) fail('proxy_cancel_quiet: wallet must send nothing');
      if (logged.length !== 0) fail('proxy_cancel_quiet: wallet logged ' + JSON.stringify(logged));
      delete process.env.WALLET_API_URL;
      await close(held.srv);
    }

    // proxy_restart_retry: the backend refuses, then accepts within the window.
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      resetLog();
      const hits = [];
      const backend = okBackend(hits);
      const pending = request(port, method, '/v1/restart');
      await sleep(150);
      await listenOn(backend, bPort);
      const got = await pending;
      if (got.status !== 200) fail('proxy_restart_retry: ' + method + ' status ' + got.status);
      if (got.headers['x-backend'] !== 'yes') fail('proxy_restart_retry: ' + method + ' must carry the backend headers');
      if (method === 'GET' && got.body !== '{"ok":1}') fail('proxy_restart_retry: GET body ' + got.body);
      if (hits.length !== 1) fail('proxy_restart_retry: ' + method + ' backend hits ' + hits.length);
      if (proxyErrors().length !== 0) fail('proxy_restart_retry: ' + method + ' logged ' + JSON.stringify(logged));
      await close(backend);
    }

    // proxy_restart_retry: the backend refuses for longer than the window.
    resetLog();
    let got = await request(port, 'GET', '/v1/restart');
    expectUnavailable(got, 'proxy_restart_retry: window exhausted');
    if (got.ms < RETRY_WINDOW_MS - 50) fail('proxy_restart_retry: gave up after ' + got.ms + 'ms');
    if (got.ms > RETRY_WINDOW_MS + 1500) fail('proxy_restart_retry: retried for ' + got.ms + 'ms');
    if (proxyErrors().length !== 1) fail('proxy_restart_retry: exhausted window logged ' + JSON.stringify(logged));
    if (proxyErrors()[0].indexOf('ECONNREFUSED') < 0) fail('proxy_restart_retry: log must name the refusal');

    // proxy_restart_retry: a request with a body is never retried.
    const noRetryCases = [
      ['POST', '{"n":1}', undefined],
      ['POST', '', undefined],
      ['GET', '{"n":1}', undefined],
      ['GET', undefined, '{"n":1}'],
    ];
    for (const [method, body, chunkedBody] of noRetryCases) {
      resetLog();
      got = await request(port, method, '/v1/restart', body, chunkedBody);
      expectUnavailable(got, 'proxy_restart_retry: ' + method + ' no retry');
      if (got.ms > RETRY_WINDOW_MS / 2) fail('proxy_restart_retry: ' + method + ' must fail at once, took ' + got.ms + 'ms');
      if (proxyErrors().length !== 1) fail('proxy_restart_retry: ' + method + ' no retry logged ' + JSON.stringify(logged));
    }

    // proxy_restart_retry: a client that disconnects during the retry wait.
    {
      resetLog();
      const isAnswered = await cancelledRequest(port, 'GET', '/v1/restart', sleep(150));
      const hits = [];
      const backend = okBackend(hits);
      await listenOn(backend, bPort);
      await sleep(RETRY_WINDOW_MS + 300);
      if (isAnswered) fail('proxy_restart_retry: cancelled wait must send nothing');
      if (hits.length !== 0) fail('proxy_restart_retry: retrying must stop when the client goes away');
      if (logged.length !== 0) fail('proxy_restart_retry: cancelled wait logged ' + JSON.stringify(logged));
      await close(backend);
    }

    // proxy_error_kept: the backend accepts and then resets the connection.
    {
      resetLog();
      let connections = 0;
      const resetting = net.createServer((socket) => {
        connections += 1;
        socket.on('data', () => socket.resetAndDestroy());
      });
      await listenOn(resetting, bPort);
      got = await request(port, 'GET', '/v1/reset');
      expectUnavailable(got, 'proxy_error_kept');
      if (got.ms > RETRY_WINDOW_MS / 2) fail('proxy_error_kept: a reset must not be retried, took ' + got.ms + 'ms');
      if (connections !== 1) fail('proxy_error_kept: connections ' + connections);
      if (proxyErrors().length !== 1) fail('proxy_error_kept: logged ' + JSON.stringify(logged));
      await close(resetting);
    }
  } finally {
    console.error = origError;
    await close(front);
  }

  if (s.BACKEND_RETRY_WINDOW_MS !== RETRY_WINDOW_MS) fail('BACKEND_RETRY_WINDOW_MS must be read from the environment');

  console.log('ok front-api proxy resilience');
}

main().catch((err) => {
  fail(err && err.stack ? err.stack : String(err));
});
