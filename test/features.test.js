'use strict';

// Pins for the versioned feature configuration (src/feature/features.ts and
// config/features/*.json) and for its selection at boot in src/main.ts.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { dist, mainJs } = require('./support/front-api');

const repoRoot = path.join(__dirname, '..');
const features = dist('feature/features.js');
const { FeatureService } = dist('feature/feature.service.js');

function fail(msg) {
  console.error('FAIL: feature_config:', msg);
  process.exit(1);
}

function throwsWith(fn, text, label) {
  try {
    fn();
  } catch (err) {
    if (!String(err.message).includes(text)) fail(label + ': expected "' + text + '", got "' + err.message + '"');
    return;
  }
  fail(label + ': did not throw');
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const {
  FEATURES,
  FEATURE_ENVIRONMENTS,
  FEATURE_CONFIG_DIR,
  featureFilePath,
  checkFeatureConfig,
  readFeatureConfig,
  allFeaturesOff,
  selectFeatureConfig,
  createFeatureAccessor,
} = features;

// The environments and the files that hold them.
if (!sameJson(FEATURE_ENVIRONMENTS, ['loc', 'dev', 'stg', 'prd'])) fail('environments must be loc, dev, stg, prd');
if (FEATURE_CONFIG_DIR !== path.join(repoRoot, 'config', 'features')) fail('config dir must be config/features');
if (featureFilePath('prd') !== path.join(repoRoot, 'config', 'features', 'prd.json')) fail('default file path');
const files = fs.readdirSync(FEATURE_CONFIG_DIR).sort();
if (!sameJson(files, FEATURE_ENVIRONMENTS.map((env) => env + '.json').sort())) {
  fail('config/features must hold exactly one file per environment, got ' + files.join(', '));
}

// Every versioned file has exactly the keys of FEATURES, only booleans.
const real = {};
for (const env of FEATURE_ENVIRONMENTS) {
  real[env] = readFeatureConfig(env, FEATURES);
}
if (!Array.isArray(FEATURES)) fail('FEATURES must be a list');
if (new Set(FEATURES).size !== FEATURES.length) fail('FEATURES must not repeat a name');

// stg equals prd in the feature configuration (loc is excluded). The key
// sets already match FEATURES, so the values are compared one by one and the
// order of the keys in a file does not matter.
function sameValues(a, b, names) {
  return names.every((name) => a[name] === b[name]);
}
if (!sameValues(real.stg, real.prd, FEATURES)) fail('stg.json must equal prd.json');

// The features and their state: dbMasterData (database routes, src/db-read/)
// is on in Develop and for local runs, off in Staging and Production.
if (!sameJson(FEATURES, ['dbMasterData'])) fail('FEATURES must be dbMasterData');
if (real.dev.dbMasterData !== true || real.loc.dbMasterData !== true) fail('dbMasterData must be on in dev.json and loc.json');
if (real.stg.dbMasterData !== false || real.prd.dbMasterData !== false) fail('dbMasterData must be off in stg.json and prd.json');
if (!sameValues({ alpha: false, beta: true }, { beta: true, alpha: false }, ['alpha', 'beta'])) fail('key order must not matter');
if (sameValues({ alpha: false, beta: true }, { alpha: false, beta: false }, ['alpha', 'beta'])) fail('a different value must count');

// The file check: missing key, extra key, non-boolean, not an object.
const list = ['alpha', 'beta'];
throwsWith(() => checkFeatureConfig({ alpha: true }, list, 'dev'), 'missing key beta', 'missing key');
throwsWith(() => checkFeatureConfig({ alpha: true, beta: false, gamma: true }, list, 'dev'), 'extra key gamma', 'extra key');
throwsWith(() => checkFeatureConfig({ gamma: true }, [], 'prd'), 'extra key gamma', 'extra key on an empty list');
throwsWith(() => checkFeatureConfig({ alpha: true, beta: 'false' }, list, 'stg'), 'beta is not a boolean', 'string value');
throwsWith(() => checkFeatureConfig({ alpha: 1, beta: false }, list, 'stg'), 'alpha is not a boolean', 'number value');
throwsWith(() => checkFeatureConfig({ alpha: null, beta: false }, list, 'stg'), 'alpha is not a boolean', 'null value');
throwsWith(() => checkFeatureConfig(null, list, 'prd'), 'not an object', 'null file');
throwsWith(() => checkFeatureConfig([], list, 'prd'), 'not an object', 'array file');
throwsWith(() => checkFeatureConfig('on', list, 'prd'), 'not an object', 'string file');
const good = { alpha: true, beta: false };
if (checkFeatureConfig(good, list, 'dev') !== good) fail('a valid config must pass');

// Selection: unset or empty is every feature off; unknown names are refused.
if (!sameJson(allFeaturesOff(list), { alpha: false, beta: false })) fail('allFeaturesOff');
const unset = selectFeatureConfig(undefined, list);
if (unset.env !== null || !sameJson(unset.config, { alpha: false, beta: false })) fail('unset must select every feature off');
const empty = selectFeatureConfig('', list);
if (empty.env !== null || !sameJson(empty.config, { alpha: false, beta: false })) fail('empty must select every feature off');
const defaultUnset = selectFeatureConfig(undefined);
if (defaultUnset.env !== null || !sameJson(defaultUnset.config, allFeaturesOff(FEATURES))) fail('unset with the real list');
for (const bad of ['production', 'PRD', 'Prd', ' prd', 'test', 'local', 'staging', 'develop', '0', 'true']) {
  throwsWith(() => selectFeatureConfig(bad), 'FEATURE_ENV must be one of loc, dev, stg, prd', 'unknown environment ' + JSON.stringify(bad));
}
for (const env of FEATURE_ENVIRONMENTS) {
  const sel = selectFeatureConfig(env);
  if (sel.env !== env || !sameJson(sel.config, real[env])) fail('selecting ' + env);
}

// Selection with fixture files: the chosen file is read and checked.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'front-api-features-'));
try {
  fs.writeFileSync(path.join(dir, 'dev.json'), JSON.stringify({ alpha: true, beta: true }));
  fs.writeFileSync(path.join(dir, 'stg.json'), JSON.stringify({ alpha: false }));
  fs.writeFileSync(path.join(dir, 'prd.json'), JSON.stringify({ alpha: false, beta: 'no' }));
  fs.writeFileSync(path.join(dir, 'loc.json'), '{ not json');
  const dev = selectFeatureConfig('dev', list, dir);
  if (dev.env !== 'dev' || !sameJson(dev.config, { alpha: true, beta: true })) fail('fixture dev');
  throwsWith(() => selectFeatureConfig('stg', list, dir), 'feature config stg: missing key beta', 'fixture missing key');
  throwsWith(() => selectFeatureConfig('prd', list, dir), 'feature config prd: beta is not a boolean', 'fixture non-boolean');
  throwsWith(() => selectFeatureConfig('loc', list, dir), 'JSON', 'fixture invalid JSON');
  fs.rmSync(path.join(dir, 'dev.json'));
  throwsWith(() => selectFeatureConfig('dev', list, dir), 'ENOENT', 'fixture missing file');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// The one accessor: both positions, unknown names throw, the config is copied.
const source = { alpha: true, beta: false };
const isOn = createFeatureAccessor(source, list);
if (isOn('alpha') !== true) fail('accessor: on');
if (isOn('beta') !== false) fail('accessor: off');
source.beta = true;
if (isOn('beta') !== false) fail('accessor: a later change of the source must not switch a feature on');
throwsWith(() => isOn('gamma'), 'unknown feature gamma', 'accessor: unknown name');
const isOnReal = createFeatureAccessor(allFeaturesOff(FEATURES));
for (const name of FEATURES) {
  if (isOnReal(name) !== false) fail('accessor: every real feature off when unset');
}
throwsWith(() => isOnReal('not-a-feature'), 'unknown feature not-a-feature', 'accessor: unknown real name');

// The service code reads switches through: the selection it was given, one
// accessor, unknown names throw.
const service = new FeatureService({ env: 'dev', config: { alpha: true } });
if (service.featureEnv !== 'dev') fail('FeatureService must keep the selected environment');
throwsWith(() => service.isFeatureEnabled('alpha'), 'unknown feature alpha', 'FeatureService: names outside FEATURES throw');

// Boot: src/main.ts selects once from FEATURE_ENV.
function boot(featureEnv) {
  const env = Object.assign({}, process.env, { BACKEND_URL: 'http://127.0.0.1:9', SQL_HOST: '', PORT: '0', BIND: '127.0.0.1' });
  delete env.FEATURE_ENV;
  delete env.FRONT_API_EXIT_AFTER_BOOT;
  if (featureEnv !== undefined) env.FEATURE_ENV = featureEnv;
  return spawnSync(
    process.execPath,
    [
      '-e',
      `const { FeatureService } = require(${JSON.stringify(path.join(path.dirname(mainJs), 'feature', 'feature.service.js'))});
require(${JSON.stringify(mainJs)}).bootstrap().then((app) => {
  const s = app.get(FeatureService);
  process.stdout.write('\\nFEATURE_ENV=' + JSON.stringify(s.featureEnv) + '\\n');
  process.exit(typeof s.isFeatureEnabled === 'function' ? 0 : 2);
});`,
    ],
    { env, encoding: 'utf8', timeout: 5000 },
  );
}

const bootUnset = boot(undefined);
if (bootUnset.status !== 0) fail('boot with FEATURE_ENV unset must start: ' + bootUnset.stderr);
if (!bootUnset.stdout.includes('feature config: FEATURE_ENV unset, every feature off')) fail('boot unset must log one line');
if (bootUnset.stdout.split('feature config:').length !== 2) fail('boot unset must log exactly one feature config line');
if (!bootUnset.stdout.includes('FEATURE_ENV=null')) fail('boot unset must select no environment');
const bootEmpty = boot('');
if (bootEmpty.status !== 0 || !bootEmpty.stdout.includes('FEATURE_ENV unset, every feature off')) fail('boot with FEATURE_ENV empty must start with every feature off');
for (const env of FEATURE_ENVIRONMENTS) {
  const run = boot(env);
  if (run.status !== 0) fail('boot with FEATURE_ENV=' + env + ' must start: ' + run.stderr);
  if (!run.stdout.includes('feature config: ' + env + '\n')) fail('boot must log the selected environment ' + env);
  if (!run.stdout.includes('FEATURE_ENV="' + env + '"')) fail('boot must select ' + env);
}
const bootBad = boot('production');
if (bootBad.status === 0) fail('boot with an unknown FEATURE_ENV must stop');
if (!bootBad.stderr.includes('feature config: FEATURE_ENV must be one of loc, dev, stg, prd; got "production"')) {
  fail('boot with an unknown FEATURE_ENV must say why: ' + bootBad.stderr);
}

console.log('ok front-api features');
