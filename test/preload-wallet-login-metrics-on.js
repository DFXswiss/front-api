'use strict';

// A test preload (`node -r ./test/preload-wallet-login-metrics-on.js`): the
// server starts with a fixture feature configuration in which walletLoginMetrics
// is on and every other feature off, whatever any file in config/features/
// holds. No test depends on the position of a real environment file.

const features = require('../features');

features.selectFeatureConfig = () => ({
  env: 'fixture',
  config: { ...features.allFeaturesOff(features.FEATURES), walletLoginMetrics: true },
});
