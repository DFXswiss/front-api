'use strict';

/*
 * Every route this process answers or forwards, by the name a record gives it (a HEAD request has no row of its own):
 *
 * - the paths of src/listed-route/allowlist.ts it answers itself, and `GET <prefix>/*` for the nested paths below a
 *   listed prefix, which only the swagger snapshot names at run time;
 * - the wallet login records (POST and its preflight);
 * - what it forwards, as two groups, because this process neither knows nor names a forwarded route:
 *   `ANY /v1/wallet/*` and `ANY /*`.
 */

const fs = require('node:fs');
const path = require('node:path');

function listOf(text, name) {
  const match = new RegExp(`export const ${name} = \\[([^\\]]*)\\];`).exec(text);
  if (!match) throw new Error(`src/listed-route/allowlist.ts has no list ${name}`);
  const content = match[1].replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').trim();
  const entries = [...content.matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
  if (content && !entries.length) throw new Error(`cannot read an entry of ${name} in src/listed-route/allowlist.ts`);
  return entries;
}

function listEndpoints(root) {
  const read = (file) => fs.readFileSync(path.join(root, 'src', file), 'utf8');
  const allowlist = read('listed-route/allowlist.ts');
  const prefixes = listOf(allowlist, 'CACHE_PREFIXES');
  const answered = [
    ...listOf(allowlist, 'EXACT_GET_PATHS'),
    ...prefixes,
    ...prefixes.map((prefix) => `${prefix}/*`),
    ...listOf(allowlist, 'DERIVED_GET_PATHS'),
  ];

  const records = /@Controller\('([^']+)'\)/.exec(read('wallet-login-metrics/wallet-login-metrics.controller.ts'));
  if (!records) throw new Error('the wallet login records have no controller path');

  return [
    ...answered.map((route) => `GET ${route}`),
    `POST /${records[1]}`,
    `OPTIONS /${records[1]}`,
    'ANY /v1/wallet/*',
    'ANY /*',
  ];
}

module.exports = { listEndpoints };
