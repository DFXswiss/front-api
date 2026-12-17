'use strict';

// The intake of the privacy-safe wallet login metrics (feature walletLoginMetrics).
// The app sends one record per browser wallet login attempt. This process checks
// it against a closed allowlist, writes one log line for the aggregate
// monitoring and answers 204. It stores nothing, forwards nothing and calls no
// other service. A record with any field outside the allowlist is refused whole,
// so an address, a signature, a wallet name, a user agent or a raw error text
// can never reach the log through this route.

const WALLET_LOGIN_METRICS_PATH = '/v1/telemetry/wallet-login';

// The largest record the app sends is well below 1 KiB.
const MAX_BODY_BYTES = 2048;
// A client that does not finish sending its record in this time is answered
// 408, below the 100ms budget of every known answer (counted from arrival).
const BODY_TIMEOUT_MS = 80;

const PHASES = [
  'discovery',
  'permission',
  'chainRead',
  'chainSwitch',
  'chainAdd',
  'logout',
  'challenge',
  'signing',
  'auth',
  'session',
];
const OUTCOMES = [
  'success',
  'rejected',
  'pending',
  'timeout',
  'offline',
  'expired',
  'cancelled',
  'identityChanged',
  'networkChanged',
  'noAccount',
  'noWallet',
  'api',
  'unknown',
];
const WALLET_FAMILIES = ['metamask', 'rabby', 'coinbase', 'trust', 'brave', 'okx', 'phantom', 'other'];
const WALLET_SOURCES = ['eip6963', 'legacy'];
const BROWSER_FAMILIES = ['chrome', 'edge', 'firefox', 'safari', 'opera', 'brave', 'samsung', 'other'];
const FLOWS = ['login', 'connect'];
const MAX_TIMING_MS = 600000;

const REQUIRED = [
  'v',
  'attemptId',
  'outcome',
  'phase',
  'timings',
  'walletFamily',
  'walletSource',
  'walletCount',
  'browserFamily',
  'browserVersion',
  'mobile',
  'flow',
  'retry',
];
const OPTIONAL = ['apiCode'];

function isInt(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validTimings(timings) {
  if (!isPlainObject(timings)) return false;
  return Object.entries(timings).every(([phase, ms]) => PHASES.includes(phase) && isInt(ms, 0, MAX_TIMING_MS));
}

/**
 * The record to log, rebuilt from the allowlisted fields only, or null when the
 * input is not exactly such a record.
 */
function checkedWalletLoginMetric(input) {
  if (!isPlainObject(input)) return null;
  const keys = Object.keys(input);
  if (keys.some((key) => !REQUIRED.includes(key) && !OPTIONAL.includes(key))) return null;
  if (REQUIRED.some((key) => !Object.prototype.hasOwnProperty.call(input, key))) return null;

  const valid =
    input.v === 1 &&
    typeof input.attemptId === 'string' &&
    /^[0-9a-f]{16}$/.test(input.attemptId) &&
    OUTCOMES.includes(input.outcome) &&
    PHASES.includes(input.phase) &&
    validTimings(input.timings) &&
    WALLET_FAMILIES.includes(input.walletFamily) &&
    WALLET_SOURCES.includes(input.walletSource) &&
    isInt(input.walletCount, 0, 5) &&
    BROWSER_FAMILIES.includes(input.browserFamily) &&
    isInt(input.browserVersion, 0, 999) &&
    typeof input.mobile === 'boolean' &&
    FLOWS.includes(input.flow) &&
    isInt(input.retry, 0, 5) &&
    (input.apiCode === undefined || (typeof input.apiCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(input.apiCode)));
  if (!valid) return null;

  const timings = {};
  for (const phase of PHASES) {
    if (input.timings[phase] !== undefined) timings[phase] = input.timings[phase];
  }
  const record = {
    v: 1,
    attemptId: input.attemptId,
    outcome: input.outcome,
    phase: input.phase,
    timings,
    walletFamily: input.walletFamily,
    walletSource: input.walletSource,
    walletCount: input.walletCount,
    browserFamily: input.browserFamily,
    browserVersion: input.browserVersion,
    mobile: input.mobile,
    flow: input.flow,
    retry: input.retry,
  };
  if (input.apiCode !== undefined) record.apiCode = input.apiCode;
  return record;
}

/**
 * A token bucket per process: `burst` records at once, refilled with `perSecond`.
 * Records beyond it are answered 429 and not logged, so a client that floods the
 * route cannot flood the log.
 */
function createRateLimiter(perSecond, burst, now) {
  const clock = now ?? Date.now;
  let tokens = burst;
  let last = clock();
  return function take() {
    const at = clock();
    tokens = Math.min(burst, tokens + ((at - last) / 1000) * perSecond);
    last = at;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

// The answer to a CORS preflight of the app's POST: the app sends JSON with an
// (empty) Authorization header, which needs the preflight.
const PREFLIGHT_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '600',
};

module.exports = {
  WALLET_LOGIN_METRICS_PATH,
  MAX_BODY_BYTES,
  BODY_TIMEOUT_MS,
  PHASES,
  OUTCOMES,
  checkedWalletLoginMetric,
  createRateLimiter,
  PREFLIGHT_HEADERS,
};
