import { URL } from 'url';

// Settings read once from the environment when the application is created.
// Connection settings and runtime settings are environment variables; feature
// switches are not read here (src/feature/).

export const MAX_RESPONSE_MS = 100;

export function orFallback<T, F>(value: T | null | undefined, fallback: F): T | F {
  if (value === undefined || value === null || value === '') return fallback;
  return value;
}

export function backendPortFor(target: URL): number {
  return +(orFallback(target.port, target.protocol === 'https:' ? '443' : '80'));
}

export function outboundTimeoutMs(raw: unknown): number {
  const n = +(raw as number);
  if (!Number.isFinite(n) || n <= 0) return MAX_RESPONSE_MS;
  return Math.min(MAX_RESPONSE_MS, n);
}

export interface FrontApiConfig {
  port: number;
  bind: string;
  backendUrl: string;
  cacheTtlMs: number;
  cacheMax: number;
  requestTimeoutMs: number;
  startedAt: string;
  upstreamCheckIntervalMs: number;
  upstreamStaleMs: number;
  dbRoutes: string;
  dbRefreshMs: number;
  backendRetryWindowMs: number;
  shutdownGraceMs: number;
}

export function readConfig(): FrontApiConfig {
  return {
    port: +(orFallback(process.env.PORT, 3000)),
    bind: orFallback(process.env.BIND, '0.0.0.0'),
    backendUrl: process.env.BACKEND_URL as string,
    cacheTtlMs: +(orFallback(process.env.CACHE_TTL_MS, 300000)),
    cacheMax: +(orFallback(process.env.CACHE_MAX, 500)),
    requestTimeoutMs: outboundTimeoutMs(orFallback(process.env.REQUEST_TIMEOUT_MS, MAX_RESPONSE_MS)),
    startedAt: new Date().toISOString(),
    upstreamCheckIntervalMs: +(orFallback(process.env.UPSTREAM_CHECK_INTERVAL_MS, 10000)),
    upstreamStaleMs: +(orFallback(process.env.UPSTREAM_STALE_MS, 30000)),
    dbRoutes: orFallback(process.env.FRONT_API_DB_ROUTES, ''),
    dbRefreshMs: +(orFallback(process.env.FRONT_API_DB_REFRESH_MS, 30000)),
    backendRetryWindowMs: +(orFallback(process.env.BACKEND_RETRY_WINDOW_MS, 6000)),
    shutdownGraceMs: +(orFallback(process.env.SHUTDOWN_GRACE_MS, 5000)),
  };
}
