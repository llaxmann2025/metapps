import * as fs from 'fs';
import * as path from 'path';
import { getPool } from '../src/lib/db';
import { logger } from '../src/lib/logger';

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

async function migrate() {
  const pool = getPool();
  const client = await pool.connect();

  try {
    // Create migrations table
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // Get applied migrations
    const applied = await client.query(
      'SELECT version FROM schema_migrations ORDER BY version'
    );
    const appliedSet = new Set(applied.rows.map((r) => r.version as string));

    // Get migration files
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && !f.includes('rollback'))
      .sort();

    let count = 0;
    for (const file of files) {
      if (appliedSet.has(file)) continue;

      logger.info(`Applying migration: ${file}`);
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');

      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version) VALUES ($1)',
        [file]
      );
      await client.query('COMMIT');

      logger.info(`Migration applied: ${file}`);
      count++;
    }

    logger.info(`Migrations complete. ${count} new migration(s) applied.`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    logger.error('Migration failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

migrate();
