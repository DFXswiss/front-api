import { INestApplication } from '@nestjs/common';
import { createFrontApi } from './app';
import { openPool, QueryPool } from './db-read/pool';
import { FeatureSelection, selectFeatureConfig } from './feature/features';
import { FrontServerService } from './front-server/front-server.service';
import { ShutdownService } from './shutdown/shutdown.service';

// Process entry: the boot checks, then create the application and listen.
export async function bootstrap(): Promise<INestApplication> {
  if (!process.env.BACKEND_URL) {
    console.error('BACKEND_URL required');
    process.exit(1);
  }
  // Feature switches are selected once here, at boot. FEATURE_ENV unset keeps
  // every feature off; an unknown value stops the boot.
  let featureSelection: FeatureSelection;
  try {
    featureSelection = selectFeatureConfig(process.env.FEATURE_ENV);
  } catch (err) {
    console.error('feature config:', (err as Error).message);
    process.exit(1);
  }
  console.log(featureSelection.env === null ? 'feature config: FEATURE_ENV unset, every feature off' : 'feature config: ' + featureSelection.env);

  let pool: QueryPool | null;
  try {
    pool = openPool();
  } catch (err) {
    console.error('pg init failed:', (err as Error).message);
    process.exit(1);
  }

  const app = await createFrontApi({ featureSelection, pool });
  const frontServer = app.get(FrontServerService);
  frontServer.maybeExitAfterBoot();
  frontServer.boot();
  // SIGTERM/SIGINT drain the open requests instead of being ignored (node runs
  // as PID 1 in the image, which has no default handler for them).
  app.get(ShutdownService).install();
  return app;
}

if (require.main === module) {
  void bootstrap();
}
