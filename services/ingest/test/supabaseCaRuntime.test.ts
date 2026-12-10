/** The ingest Lambdas' REAL SQL client settings (ingestSqlClient, used by the default makeStore): the URL's sslmode must not win over the pinned CA. */
import { SUPABASE_ROOT_2021_CA } from '@alarmops/core';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { dbConnOptions } from '../src/lambda/dbOptions.js';
import { ingestSqlClient } from '../src/lambda/runtime.js';

const LAM = { AWS_LAMBDA_FUNCTION_NAME: 'alarmops-ingest-webhook' };
const url = 'postgresql://engine:pw@db.internal.example:6543/postgres?sslmode=require&application_name=ingest';
const pools: pg.Pool[] = [];
afterEach(async () => { await Promise.all(pools.splice(0).map((p) => p.end())); });

describe('ingestSqlClient (the default makeStore path)', () => {
  it('Lambda: no sslmode in the pool connection string, and a client built from it pins the CA', () => {
    const { pool } = ingestSqlClient(url, dbConnOptions(url, LAM));
    pools.push(pool);
    const o = pool.options as pg.PoolConfig;
    expect(o.connectionString).not.toMatch(/ssl/i);
    expect(o.connectionString).toContain('application_name=ingest');
    const ssl = new pg.Client(o).ssl as unknown as { ca?: string; rejectUnauthorized?: boolean };
    expect(ssl.ca).toBe(SUPABASE_ROOT_2021_CA);
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it('outside Lambda: the URL stays as given (ssl comes from its sslmode)', () => {
    const { pool } = ingestSqlClient(url, dbConnOptions(url, {}));
    pools.push(pool);
    expect((pool.options as pg.PoolConfig).connectionString).toBe(url);
    expect(new pg.Client(pool.options as pg.PoolConfig).ssl).toBeTruthy();
  });
});
