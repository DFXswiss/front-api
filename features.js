'use strict';

// Versioned feature configuration (the DFX feature configuration model).
// One file per environment in config/features/ holds only non-secret boolean
// switches. Connection settings and secrets stay environment variables.

const fs = require('fs');
const path = require('path');

// Every feature switch of this process. A new feature adds its name here and
// one boolean entry to every file in config/features/: true in dev.json and
// test.json (test.json switches every feature on by definition), false in
// stg.json and prd.json. stg.json always equals prd.json in every
// switch, so an activation or deactivation changes both files together;
// test/features.test.js fails on any difference.
const FEATURES = [
  // POST /v1/telemetry/wallet-login answered here: one privacy-safe outcome
  // record per browser wallet login attempt of the app, logged for the
  // aggregate monitoring (wallet-login-metrics.js); off means not listed
  'walletLoginMetrics',
];

// `test` is the switch set of test harnesses (E2E stacks): every feature on.
// It is never deployed; Staging equals Production stays the rule for stg/prd.
const FEATURE_ENVIRONMENTS = ['loc', 'dev', 'stg', 'prd', 'test'];
const FEATURE_CONFIG_DIR = path.join(__dirname, 'config', 'features');

function featureFilePath(env, dir) {
  return path.join(dir ?? FEATURE_CONFIG_DIR, env + '.json');
}

// Throws unless `config` has exactly the keys of `features` and only booleans.
function checkFeatureConfig(config, features, label) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('feature config ' + label + ': not an object');
  }
  for (const name of features) {
    if (!Object.prototype.hasOwnProperty.call(config, name)) {
      throw new Error('feature config ' + label + ': missing key ' + name);
    }
    if (typeof config[name] !== 'boolean') {
      throw new Error('feature config ' + label + ': ' + name + ' is not a boolean');
    }
  }
  for (const name of Object.keys(config)) {
    if (!features.includes(name)) {
      throw new Error('feature config ' + label + ': extra key ' + name);
    }
  }
  return config;
}

function readFeatureConfig(env, features, dir) {
  const raw = fs.readFileSync(featureFilePath(env, dir), 'utf8');
  return checkFeatureConfig(JSON.parse(raw), features, env);
}

function allFeaturesOff(features) {
  return Object.fromEntries(features.map((name) => [name, false]));
}

// Selects the configuration once at boot from FEATURE_ENV. Unset (or empty)
// selects every feature off, so a deployment that does not set the variable
// keeps today's behaviour. A set value that is not a known environment throws:
// there is no permissive fallback.
function selectFeatureConfig(rawEnv, features, dir) {
  const list = features ?? FEATURES;
  if (rawEnv === undefined || rawEnv === '') {
    return { env: null, config: allFeaturesOff(list) };
  }
  if (!FEATURE_ENVIRONMENTS.includes(rawEnv)) {
    throw new Error('FEATURE_ENV must be one of ' + FEATURE_ENVIRONMENTS.join(', ') + '; got ' + JSON.stringify(rawEnv));
  }
  return { env: rawEnv, config: readFeatureConfig(rawEnv, list, dir) };
}

// The one accessor. Code reads a switch only through the function this
// returns; an unknown feature name throws instead of reading as off.
function createFeatureAccessor(config, features) {
  const list = features ?? FEATURES;
  const frozen = Object.freeze({ ...config });
  return function isFeatureEnabled(name) {
    if (!list.includes(name)) throw new Error('unknown feature ' + name);
    return frozen[name] === true;
  };
}

module.exports = {
  FEATURES,
  FEATURE_ENVIRONMENTS,
  FEATURE_CONFIG_DIR,
  featureFilePath,
  checkFeatureConfig,
  readFeatureConfig,
  allFeaturesOff,
  selectFeatureConfig,
  createFeatureAccessor,
};
