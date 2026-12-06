import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DB_PATH = resolve(ROOT, 'data', 'studyswap.db');
const SCHEMA_SQL = readFileSync(resolve(ROOT, 'db', 'schema.sql'), 'utf8');

/**
 * Open (and create if needed) the SQLite database file, then apply the schema.
 * The schema uses CREATE ... IF NOT EXISTS, so applying it again is safe.
 */
export function openDb(file = process.env.STUDYSWAP_DB || DEFAULT_DB_PATH) {
  const path = resolve(file);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Wait up to 5 s for another writer instead of failing straight away.
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  // Foreign keys are off by default in SQLite; this turns them on.
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  return { db, path };
}
