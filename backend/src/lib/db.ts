import { Pool, PoolClient, QueryResult } from 'pg';
import { logger } from './logger';

// ─────────────────────────────────────────────────────────────────────────────
// Database Layer
// Provides connection pooling, transaction helpers, and tenant-scoped queries.
// ─────────────────────────────────────────────────────────────────────────────

let pool: Pool;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: parseInt(process.env.DB_POOL_MAX ?? '20'),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : false,
    });

    pool.on('error', (err) => {
      logger.error('Unexpected error on idle client', { error: err.message });
    });

    pool.on('connect', () => {
      logger.debug('New database connection established');
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    logger.info('Database pool closed');
  }
}

// ── Query with automatic tenant scoping ──────────────────────────────────────

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
  tenantId?: string
): Promise<QueryResult<T>> {
  const client = await getPool().connect();
  try {
    if (tenantId) {
      await client.query(`SET LOCAL app.tenant_id = '${tenantId}'`);
    }
    return await client.query<T>(sql, params);
  } finally {
    client.release();
  }
}

// ── Transaction helper ────────────────────────────────────────────────────────

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  tenantId?: string
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (tenantId) {
      await client.query(`SET LOCAL app.tenant_id = '${tenantId}'`);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ── Serializable transaction (for Valve) ─────────────────────────────────────

export async function withSerializableTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  tenantId?: string
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    if (tenantId) {
      await client.query(`SET LOCAL app.tenant_id = '${tenantId}'`);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ── Health check ──────────────────────────────────────────────────────────────

export async function checkDbHealth(): Promise<boolean> {
  try {
    await query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
