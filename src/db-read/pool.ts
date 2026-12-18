import { EventEmitter } from 'events';
import type { Pool } from 'pg';

// A row of the read tables, as Postgres returns it.
export type Row = Record<string, any>;

// The part of a pg Pool the database read uses.
export interface QueryPool {
  query(sql: string): Promise<{ rows?: Row[] } | null | undefined>;
}

interface PoolClient {
  query(sql: string): unknown;
  release?(force: boolean): void;
  end?(): void;
}

export function onPoolConnect(client: PoolClient): unknown {
  return client.query('SET statement_timeout TO 90');
}

export function attachPoolGuards<P extends EventEmitter>(p: P): P {
  p.on('connect', (client: PoolClient) => {
    Promise.resolve(onPoolConnect(client)).catch((err: Error) => {
      console.error('pg statement_timeout', err.message);
      if (typeof client.release === 'function') client.release(true);
      else if (typeof client.end === 'function') client.end();
    });
  });
  return p;
}

// The optional Postgres pool for the country/language read, opened at boot
// when SQL_HOST is set. An incomplete SQL_* set stops the boot. pg is loaded
// only then.
export function openPool(): Pool | null {
  if (!process.env.SQL_HOST) return null;
  if (!process.env.SQL_PORT || !process.env.SQL_DB || !process.env.SQL_USERNAME || process.env.SQL_PASSWORD === undefined) {
    console.error('SQL_HOST set but SQL_PORT/SQL_DB/SQL_USERNAME/SQL_PASSWORD missing');
    process.exit(1);
  }
  const pg = require('pg') as typeof import('pg');
  const sslOn = String(process.env.SQL_SSL ?? '') === 'true';
  const pool = new pg.Pool({
    host: process.env.SQL_HOST,
    port: +process.env.SQL_PORT,
    user: process.env.SQL_USERNAME,
    password: process.env.SQL_PASSWORD,
    database: process.env.SQL_DB,
    ssl: sslOn ? { rejectUnauthorized: false } : false,
    max: 4,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 90,
  });
  pool.on('error', (err) => console.error('pg pool', err.message));
  attachPoolGuards(pool);
  return pool;
}
