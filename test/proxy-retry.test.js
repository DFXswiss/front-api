'use strict';

// proxy_cancel_retry: a forwarded request whose client goes away is not logged
// as a proxy error, and a GET/HEAD/OPTIONS without a body is retried while the
// upstream HTTP backend refuses connections, up to BACKEND_RETRY_WINDOW_MS.
// Only local sockets are used.

const http = require('http');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');

const serverJs = path.join(__dirname, '..', 'server.js');
const RETRY_WINDOW_MS = 1200;
const UNAVAILABLE_BODY = JSON.stringify({ statusCode: 503, message: 'backend-api unavailable', retryAfter: 30 });

function fail(msg) {
  process.stderr.write('FAIL: proxy_cancel_retry: ' + msg + '\n');
  process.exit(1);
}

const errorLines = [];
console.error = (...args) => {
  errorLines.push(args.join(' '));
};

function clearErrors() {
  errorLines.length = 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function listen(srv, port) {
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => resolve(srv.address().port));
  });
}

function close(srv) {
  return new Promise((resolve) => {
    if (!srv.listening) {
      resolve();
      return;
    }
    srv.close(() => resolve());
    srv.closeAllConnections();
  });
}

async function freePort() {
  const srv = net.createServer();
  const port = await listen(srv, 0);
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

function send(port, method, headers, body) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const req = http.request(
      { hostname: '127.0.0.1', port, path: '/v1/other', method, headers: headers ?? {}, agent: false },
      (res) => {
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
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function sendAndLeave(port, leaveWhen) {
  const req = http.request({ hostname: '127.0.0.1', port, path: '/v1/other', method: 'GET', agent: false });
  req.on('error', () => {});
  req.on('response', () => fail('a client that left must not get a response'));
  req.end();
  return leaveWhen.then(() => req.destroy());
}

function assertUnavailable(got, label) {
  if (got.status !== 503) fail(label + ': status ' + got.status);
  if (got.body !== UNAVAILABLE_BODY) fail(label + ': body ' + got.body);
  if (got.headers['retry-after'] !== '30') fail(label + ': retry-after');
  if (got.headers['content-type'] !== 'application/json') fail(label + ': content-type');
  if (got.headers['access-control-allow-origin'] !== '*') fail(label + ': access-control-allow-origin');
}

function assertOneRefusedLine(label) {
  if (errorLines.length !== 1 || !errorLines[0].startsWith('proxy error connect ECONNREFUSED')) {
    fail(label + ': expected one refused proxy error line, got ' + JSON.stringify(errorLines));
  }
}

async function main() {
  const backendPort = await freePort();
  process.env.BACKEND_URL = 'http://127.0.0.1:' + backendPort;
  process.env.BACKEND_RETRY_WINDOW_MS = String(RETRY_WINDOW_MS);
  delete process.env.SQL_HOST;
  delete process.env.WALLET_API_URL;
  const attemptTimes = [];
  const httpRequest = http.request;
  http.request = function request(opts, ...rest) {
    if (opts.port === backendPort) attemptTimes.push(Date.now());
    return httpRequest.call(this, opts, ...rest);
  };
  const { server, proxy, BACKEND_RETRY_WINDOW_MS, retryDelayMs } = require(serverJs);
  if (BACKEND_RETRY_WINDOW_MS !== RETRY_WINDOW_MS) fail('BACKEND_RETRY_WINDOW_MS env');
  const delays = [0, 1, 2, 3, 4, 5, 10].map(retryDelayMs);
  if (JSON.stringify(delays) !== JSON.stringify([100, 200, 400, 800, 1000, 1000, 1000])) {
    fail('retry backoff must be 100, 200, 400, 800 ms, then 1000 ms steps: ' + JSON.stringify(delays));
  }
  const port = await listen(server, 0);

  // Client cancels while the upstream is still working: no proxy error line.
  let upstreamClosed = false;
  const hanging = http.createServer((req, res) => {
    res.on('close', () => {
      upstreamClosed = true;
    });
  });
  await listen(hanging, backendPort);
  clearErrors();
  await sendAndLeave(port, new Promise((resolve) => hanging.once('request', resolve)));
  await sleep(150);
  if (!upstreamClosed) fail('client cancel must close the upstream request');
  if (errorLines.length !== 0) fail('client cancel must not log: ' + JSON.stringify(errorLines));
  await close(hanging);

  // Upstream fails while the client is connected: line and response unchanged.
  const breaking = http.createServer((req) => req.socket.destroy());
  await listen(breaking, backendPort);
  clearErrors();
  let got = await send(port, 'GET');
  assertUnavailable(got, 'upstream error with client connected');
  if (errorLines.length !== 1 || errorLines[0] !== 'proxy error socket hang up') {
    fail('upstream error with client connected must log one proxy error line: ' + JSON.stringify(errorLines));
  }
  await close(breaking);

  // Refused, then accepted inside the window: the client gets the backend answer.
  const retried = [
    ['GET', {}],
    ['HEAD', {}],
    ['OPTIONS', {}],
    ['GET', { 'content-length': '0' }],
  ];
  for (const [method, headers] of retried) {
    const label = method + ' ' + JSON.stringify(headers) + ' refused then accepted';
    clearErrors();
    const late = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'x-backend': 'late' });
      res.end(method === 'HEAD' ? undefined : '{"late":true}');
    });
    const pending = send(port, method, headers);
    await sleep(300);
    await listen(late, backendPort);
    got = await pending;
    await close(late);
    if (got.status !== 200 || got.headers['x-backend'] !== 'late') fail(label + ': status ' + got.status);
    if (method !== 'HEAD' && got.body !== '{"late":true}') fail(label + ': body ' + got.body);
    if (got.ms < 300) fail(label + ': answered before the backend was back');
    if (errorLines.length !== 0) fail(label + ': must not log: ' + JSON.stringify(errorLines));
  }

  // Refused for the whole window: today's 503 and today's line, once. The
  // attempts follow the backoff, the last one capped to the end of the window.
  clearErrors();
  attemptTimes.length = 0;
  got = await send(port, 'GET');
  assertUnavailable(got, 'refused for the whole window');
  if (got.ms < RETRY_WINDOW_MS || got.ms > RETRY_WINDOW_MS + 1000) {
    fail('refused for the whole window: answered after ' + got.ms + 'ms');
  }
  assertOneRefusedLine('refused for the whole window');
  const gaps = attemptTimes.slice(1).map((t, i) => t - attemptTimes[i]);
  const expectedGaps = [100, 200, 400];
  const lastAttemptMs = attemptTimes[attemptTimes.length - 1] - attemptTimes[0];
  if (
    gaps.length !== expectedGaps.length + 1 ||
    expectedGaps.some((gap, i) => gaps[i] < gap - 5 || gaps[i] > gap + 90) ||
    lastAttemptMs < RETRY_WINDOW_MS - 10 ||
    lastAttemptMs > RETRY_WINDOW_MS + 90
  ) {
    fail(
      'refused for the whole window: attempt gaps must be ' + JSON.stringify(expectedGaps) +
        ' then one capped at the window end, got ' + JSON.stringify(gaps),
    );
  }

  // Other methods and requests with a body: immediate 503, no retry.
  const immediate = [
    ['POST', { 'content-type': 'application/json' }, '{}'],
    ['PUT', { 'content-type': 'application/json' }, '{}'],
    ['DELETE', {}, undefined],
    ['GET', { 'content-length': '3' }, 'abc'],
    ['GET', { 'transfer-encoding': 'chunked' }, 'abc'],
  ];
  for (const [method, headers, body] of immediate) {
    const label = method + ' ' + JSON.stringify(headers) + ' refused';
    clearErrors();
    got = await send(port, method, headers, body);
    assertUnavailable(got, label);
    if (got.ms > 300) fail(label + ': must not be retried, answered after ' + got.ms + 'ms');
    assertOneRefusedLine(label);
  }

  // Client leaves during the retry window: retries stop, no line.
  clearErrors();
  await sendAndLeave(port, sleep(250));
  const reached = [];
  const after = http.createServer((req, res) => {
    reached.push(req.method);
    res.end();
  });
  await listen(after, backendPort);
  await sleep(RETRY_WINDOW_MS);
  await close(after);
  if (reached.length !== 0) fail('retries must stop when the client leaves');
  if (errorLines.length !== 0) fail('client leaving during retries must not log: ' + JSON.stringify(errorLines));

  // The response can no longer be written: no retry, today's line.
  clearErrors();
  const blockedReq = new Readable({
    read() {
      this.push(null);
    },
  });
  blockedReq.method = 'GET';
  blockedReq.url = '/v1/other';
  blockedReq.headers = {};
  const blockedRes = new EventEmitter();
  blockedRes.headersSent = false;
  blockedRes.writableEnded = false;
  blockedRes.destroyed = false;
  blockedRes.writeHead = () => fail('blocked response must not be written');
  proxy(blockedReq, blockedRes);
  blockedRes.headersSent = true;
  await sleep(300);
  assertOneRefusedLine('response no longer writable');

  // Wallet routes: a client cancel logs nothing.
  let walletReached = false;
  const wallet = http.createServer(() => {
    walletReached = true;
  });
  const walletPort = await listen(wallet, 0);
  process.env.WALLET_API_URL = 'http://127.0.0.1:' + walletPort;
  clearErrors();
  const walletReq = http.request({ hostname: '127.0.0.1', port, path: '/v1/wallet/health', method: 'GET', agent: false });
  walletReq.on('error', () => {});
  walletReq.end();
  await new Promise((resolve) => wallet.once('request', resolve));
  walletReq.destroy();
  await sleep(150);
  if (!walletReached) fail('wallet request must reach the wallet upstream');
  if (errorLines.length !== 0) fail('wallet client cancel must not log: ' + JSON.stringify(errorLines));
  delete process.env.WALLET_API_URL;
  await close(wallet);

  await close(server);

  const defaults = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:9';
delete process.env.BACKEND_RETRY_WINDOW_MS;
const s=require(${JSON.stringify(serverJs)});
process.exit(s.BACKEND_RETRY_WINDOW_MS === 6000 ? 0 : 2);`,
    ],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (defaults.status !== 0) fail('BACKEND_RETRY_WINDOW_MS default must be 6000: ' + (defaults.stderr || defaults.status));

  // BACKEND_RETRY_WINDOW_MS=0 turns the retry off: one attempt, immediate unchanged 503.
  const zeroBackendPort = await freePort();
  const zeroWindow = spawnSync(
    process.execPath,
    [
      '-e',
      `process.env.BACKEND_URL='http://127.0.0.1:${zeroBackendPort}';
process.env.BACKEND_RETRY_WINDOW_MS='0';
const http=require('http');
let attempts=0;
const httpRequest=http.request;
http.request=function request(opts,...rest){
  if(opts.port===${zeroBackendPort}) attempts+=1;
  return httpRequest.call(this,opts,...rest);
};
const lines=[];
console.error=(...args)=>lines.push(args.join(' '));
const s=require(${JSON.stringify(serverJs)});
s.server.listen(0,'127.0.0.1',()=>{
  const t0=Date.now();
  http.get({hostname:'127.0.0.1',port:s.server.address().port,path:'/v1/other',agent:false},(res)=>{
    const chunks=[];
    res.on('data',(c)=>chunks.push(c));
    res.on('end',()=>{
      process.stdout.write(JSON.stringify({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8'),ms:Date.now()-t0,lines,attempts}));
      process.exit(0);
    });
  }).on('error',()=>process.exit(3));
});`,
    ],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (zeroWindow.status !== 0) fail('zero window run: ' + (zeroWindow.stderr || zeroWindow.status));
  const zero = JSON.parse(zeroWindow.stdout);
  if (zero.status !== 503 || zero.body !== UNAVAILABLE_BODY) fail('zero window must answer the unchanged 503: ' + zeroWindow.stdout);
  if (zero.attempts !== 1) fail('zero window must make exactly one attempt, made ' + zero.attempts);
  if (zero.ms > 300) fail('zero window must not retry, answered after ' + zero.ms + 'ms');
  if (zero.lines.length !== 1 || !zero.lines[0].startsWith('proxy error connect ECONNREFUSED')) {
    fail('zero window must log one refused proxy error line: ' + JSON.stringify(zero.lines));
  }

  process.stdout.write('ok proxy_cancel_retry\n');
  process.exit(0);
}

main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
