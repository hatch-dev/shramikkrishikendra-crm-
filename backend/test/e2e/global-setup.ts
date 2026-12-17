/**
 * Prepares the e2e database: applies migrations to TEST_DATABASE_URL and empties every table.
 * Refuses to run unless the database name ends in "_test", so it can never wipe real data.
 */
import 'dotenv/config';
import { execSync } from 'node:child_process';
import pg from 'pg';

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see backend/.env.example).');
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) throw new Error(`Refusing to reset "${dbName}": the e2e database name must end in _test.`);

  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations'`,
    );
    if (rows.length) {
      await client.query('begin');
      await client.query(`set local app.audit_purge = 'on'`);
      await client.query(`truncate ${rows.map((r) => `"${r.tablename}"`).join(', ')} restart identity cascade`);
      await client.query('commit');
    }
  } finally {
    await client.end();
  }
}
