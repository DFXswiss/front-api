'use strict';

/*
 * Measures the due endpoints this process answers itself, and only those, and enters their times into
 * docs/response-times.csv. Needs `npm run build`.
 *
 *   node scripts/response-times/measure.js [endpoint ...]   e.g. measure.js 'GET /version'
 *
 * Without a name it measures what check.js names as due. It starts the application in this process, as the tests do
 * (test/support/front-api.js), sends one request per endpoint to it and never reaches Production. The application
 * records each request itself (src/request-time/request-time.ts); update.js enters the records.
 *
 * The time of a forwarded request holds the whole work of the upstream, which no stand-in has: the rows `ANY ...` are
 * never measured here. They are named at the end; their value comes from the log of Production (update.js).
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { judgeRoot } = require('./check');
const { listEndpoints } = require('./routes');
const { FILE, ROOT, main: update, parseCsv } = require('./update');

const WAIT_MS = 2000;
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

// The records of one request per endpoint, as the application writes them.
async function sendEach(endpoints) {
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
    const targets = endpoints.map((endpoint) => {
      const [method, route] = endpoint.split(' ');
      return { method, target: route.replace('*', 'example') };
    });
    // A nested path is a route only while the snapshot of the API documentation lists it.
    front.setSwaggerSpec({ paths: Object.fromEntries(targets.map(({ target }) => [target, { get: {} }])) });
    for (const [index, { method, target }] of targets.entries()) {
      if (method === 'GET') front.putCache(`GET ${target}`, 200, { 'content-type': 'application/json' }, Buffer.from('[]'));
      await send(front.server.address().port, method, target);
      const end = Date.now() + WAIT_MS;
      while (records.length <= index && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
    }
  } finally {
    console.error = write;
    await new Promise((resolve) => front.server.close(resolve));
    await front.app.close();
  }
  return records;
}

async function main(args, { file = FILE, endpoints = listEndpoints(ROOT), log = console.log, measure = sendEach } = {}) {
  const unknown = args.filter((name) => !endpoints.includes(name));
  if (unknown.length) throw new Error(`no endpoint of this process: ${unknown.join(', ')}`);
  const wanted = args.length ? args : judgeRoot(ROOT).due.map((entry) => entry.endpoint);
  if (!wanted.length) {
    log('nothing is due');
    return 0;
  }

  const answered = wanted.filter((name) => !name.startsWith('ANY '));
  const records = answered.length ? await measure(answered) : [];
  const timesOf = () => (fs.existsSync(file) ? parseCsv(fs.readFileSync(file, 'utf8')) : new Map());
  const before = timesOf();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'response-times-'));
  try {
    const recordFile = path.join(directory, 'records.log');
    fs.writeFileSync(recordFile, `${records.join('\n')}\n`);
    update([recordFile], { file, endpoints, log });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  const after = timesOf();
  const left = wanted.filter((name) => after.get(name).measuredAt === (before.get(name)?.measuredAt ?? ''));
  if (left.length) log(`not measured, take them from the log of Production (update.js):\n${left.join('\n')}`);
  return left.length ? 1 : 0;
}

module.exports = { main, sendEach };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(2);
    },
  );
}
