'use strict';

/*
 * Measures the due endpoints this process answers itself, and only those, each in a run of its own, and enters their
 * times into docs/response-times.csv. Needs `npm run build`.
 *
 *   node scripts/response-times/measure.js [endpoint ...]    e.g. measure.js 'GET /version'
 *   node scripts/response-times/measure.js --base <commit>   what the change since <commit> touches and has not renewed
 *
 * Without an argument it measures what check.js names as due. One run is a new process with an application, a port and
 * a cache of its own (as the tests start it, test/support/front-api.js): it sends one request, never reaches Production
 * and renews one row. So no run needs another one, and two may run at the same time.
 *
 * The application records the request itself (src/request-time/request-time.ts); update.js enters the record. A
 * measurement in another VM is entered the same way: the records are part of the output, so the log is a source for
 * update.js.
 *
 * The time of a forwarded request holds the whole work of the upstream, which no stand-in has: the rows `ANY ...` are
 * never measured here. They are named at the end; their value comes from the log of Production (update.js).
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { judgeChange, judgeRoot } = require('./check');
const { listEndpoints } = require('./routes');
const { FILE, ROOT, main: update, parseCsv } = require('./update');

const WAIT_MS = 2000;
const SEND = '--send'; // the run of one endpoint: prints its record and enters nothing
const LOGIN_RECORD = JSON.stringify({
  v: 1,
  attemptId: '0123456789abcdef',
  outcome: 'success',
  phase: 'session',
  timings: { session: 30 },
  walletFamily: 'rabby',
  walletSource: 'eip6963',
  walletCount: 1,
  browserFamily: 'chrome',
  browserVersion: 131,
  mobile: false,
  flow: 'login',
  retry: 0,
});

function send(port, method, target) {
  return new Promise((resolve, reject) => {
    const headers = method === 'POST' ? { 'content-type': 'application/json' } : {};
    const request = http.request({ hostname: '127.0.0.1', port, path: target, method, headers, agent: false }, (res) => {
      res.resume();
      res.on('end', resolve);
    });
    request.on('error', reject);
    request.end(method === 'POST' ? LOGIN_RECORD : undefined);
  });
}

// The record of one request to `endpoint`, as the application of this process writes it.
async function sendOne(endpoint) {
  const [method, route] = endpoint.split(' ');
  const target = route.replace('*', 'example');
  // The login records are a route of this process only while their feature is on.
  require('../../test/preload-wallet-login-metrics-on.js');
  // Nothing is forwarded: a request that would be is refused by this port and leaves no value.
  process.env.BACKEND_URL = 'http://127.0.0.1:9';
  const front = await require('../../test/support/front-api').loadFrontApi();

  const records = [];
  const write = console.error;
  console.error = (...args) => {
    const line = args.join(' ');
    if (line.startsWith('response-time ')) records.push(line);
  };
  try {
    await new Promise((resolve) => front.server.listen(0, '127.0.0.1', resolve));
    // A nested path is a route only while the snapshot of the API documentation lists it.
    front.setSwaggerSpec({ paths: { [target]: { get: {} } } });
    if (method === 'GET') front.putCache(`GET ${target}`, 200, { 'content-type': 'application/json' }, Buffer.from('[]'));
    await send(front.server.address().port, method, target);
    const end = Date.now() + WAIT_MS;
    while (!records.length && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
  } finally {
    console.error = write;
    await new Promise((resolve) => front.server.close(resolve));
    await front.app.close();
  }
  return records;
}

// One run: the lines a new process prints for `endpoint`.
function runOne(endpoint) {
  const result = spawnSync(process.execPath, [__filename, SEND, endpoint], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`the run of ${endpoint} failed: ${result.stderr}`);
  return result.stdout;
}

function main(args, { file = FILE, endpoints = listEndpoints(ROOT), log = console.log, measure = runOne } = {}) {
  const isChange = args[0] === '--base' && args.length === 2;
  const unknown = isChange ? [] : args.filter((name) => !endpoints.includes(name));
  if (unknown.length) throw new Error(`no endpoint of this process: ${unknown.join(', ')}`);
  const due = () => (isChange ? judgeChange(ROOT, args[1]) : judgeRoot(ROOT)).due.map((entry) => entry.endpoint);
  const wanted = args.length && !isChange ? args : due();
  if (!wanted.length) {
    log('nothing is due');
    return 0;
  }

  const timesOf = () => (fs.existsSync(file) ? parseCsv(fs.readFileSync(file, 'utf8')) : new Map());
  const before = timesOf();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'response-times-'));
  try {
    const recordFile = path.join(directory, 'records.log');
    for (const endpoint of wanted.filter((name) => !name.startsWith('ANY '))) {
      const output = measure(endpoint);
      log(output.trim());
      fs.writeFileSync(recordFile, output);
      update([recordFile], { file, endpoints, log });
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const after = timesOf();
  const left = wanted.filter((name) => after.get(name).measuredAt === (before.get(name)?.measuredAt ?? ''));
  if (left.length) log(`not measured, take them from the log of Production (update.js):\n${left.join('\n')}`);
  return left.length ? 1 : 0;
}

module.exports = { main, runOne };

if (require.main === module) {
  const [option, endpoint] = process.argv.slice(2);
  const start = async () => {
    if (option !== SEND) return main(process.argv.slice(2));
    console.log((await sendOne(endpoint)).join('\n'));
    return 0;
  };
  start().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(2);
    },
  );
}
