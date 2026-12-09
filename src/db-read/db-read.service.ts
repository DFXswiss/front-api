import { Inject, Injectable } from '@nestjs/common';
import { PG_POOL } from '../config/boot.module';
import { QueryPool, Row } from './pool';

export function countryDto(row: Row): Record<string, unknown> {
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name,
    foreignName: row.foreignName,
    locationAllowed: !!row.ipEnable,
    ibanAllowed: !!row.fatfEnable,
    kycAllowed: !!row.dfxEnable,
    kycOrganizationAllowed: !!row.dfxOrganizationEnable,
    nationalityAllowed: !!row.nationalityStepEnable,
    bankAllowed: !!(row.bankEnable && row.dfxEnable),
    cardAllowed: !!(row.checkoutEnable && row.fatfEnable),
    cryptoAllowed: !!row.cryptoEnable,
  };
}

export function languageDto(row: Row): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    symbol: row.symbol,
    foreignName: row.foreignName,
    enable: !!row.enable,
  };
}

interface DbRead {
  sql: string;
  map: (rows: Row[]) => Record<string, unknown>[];
}

export const DB_READ: Record<string, DbRead | undefined> = {
  '/v1/country': {
    sql:
      'SELECT id, symbol, name, "foreignName", "ipEnable", "fatfEnable", "dfxEnable", ' +
      '"dfxOrganizationEnable", "nationalityStepEnable", "bankEnable", "checkoutEnable", "cryptoEnable" ' +
      'FROM country ORDER BY id',
    map: (rows) => rows.map(countryDto),
  },
  '/v1/language': {
    sql: 'SELECT id, name, symbol, "foreignName", enable FROM language ORDER BY id',
    map: (rows) => rows.map(languageDto),
  },
};

// The optional Postgres read for a cache miss on /v1/country and
// /v1/language. Active only while a pool exists (SQL_HOST set at boot).
@Injectable()
export class DbReadService {
  constructor(@Inject(PG_POOL) public pool: QueryPool | null) {}

  readsPath(path: string): boolean {
    return this.pool !== null && DB_READ[path] !== undefined;
  }

  async tryDbRead(path: string): Promise<Buffer | null> {
    if (!this.pool) return null;
    const spec = DB_READ[path];
    if (!spec) return null;
    const result = await this.pool.query(spec.sql);
    if (!result || !result.rows) return null;
    return Buffer.from(JSON.stringify(spec.map(result.rows)));
  }
}
