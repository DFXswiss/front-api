import { DynamicModule, Global, Module } from '@nestjs/common';
import { QueryPool } from '../db-read/pool';
import { FeatureSelection } from '../feature/features';
import { FrontApiConfig } from './config';

// Values selected once at boot, before the application is created: the
// settings from the environment, the feature selection and the optional
// Postgres pool. Every module reads them through these tokens.
export const FRONT_API_CONFIG = 'FRONT_API_CONFIG';
export const FEATURE_SELECTION = 'FEATURE_SELECTION';
export const PG_POOL = 'PG_POOL';

export interface BootValues {
  config: FrontApiConfig;
  featureSelection: FeatureSelection;
  pool: QueryPool | null;
}

@Global()
@Module({})
export class BootModule {
  static register(values: BootValues): DynamicModule {
    const providers = [
      { provide: FRONT_API_CONFIG, useValue: values.config },
      { provide: FEATURE_SELECTION, useValue: values.featureSelection },
      { provide: PG_POOL, useValue: values.pool },
    ];
    return {
      module: BootModule,
      providers,
      exports: providers.map((provider) => provider.provide),
    };
  }
}
