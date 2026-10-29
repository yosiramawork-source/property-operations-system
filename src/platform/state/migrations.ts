/**
 * Forward-only migrations (context/rules.md §7.2). Every file runs once, in
 * name order, inside a transaction, and its checksum is remembered so a
 * silently edited migration is detected instead of ignored.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db.ts';

const DEFAULT_DIR = path.resolve(import.meta.dirname, '../../../migrations');

async function ensureRegistry(db: Db): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

function checksumOf(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export async function applyMigrations(
  db: Db,
  dir: string = DEFAULT_DIR,
): Promise<{ applied: string[]; skipped: string[] }> {
  await ensureRegistry(db);
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
    const checksum = checksumOf(sql);
    const existing = await db.query<{ version: string; checksum: string }>(
      'SELECT version, checksum FROM schema_migrations WHERE version = $1',
      [file],
    );

    if (existing.length > 0) {
      if (existing[0]!.checksum !== checksum) {
        throw new Error(
          `migration ${file} changed after it was applied (checksum mismatch). ` +
            'Migrations are forward-only: add a new file instead of editing this one.',
        );
      }
      skipped.push(file);
      continue;
    }

    await db.tx(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
        file,
        checksum,
      ]);
    });
    applied.push(file);
  }

  return { applied, skipped };
}
