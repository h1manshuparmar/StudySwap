// Seed script: creates the schema and the three sessions from db/sessions.csv.
//   npm run seed    -> insert or update the sessions; keep existing bookings
//   npm run reset   -> delete ALL bookings and sessions, then seed again
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, ROOT } from './db.js';

const reset = process.argv.includes('--reset');
const csv = readFileSync(resolve(ROOT, 'db', 'sessions.csv'), 'utf8');

const [header, ...lines] = csv.split(/\r?\n/).filter((l) => l.trim() !== '');
const cols = header.split(',').map((c) => c.trim());
const sessions = lines.map((line) => {
  const values = line.split(',').map((v) => v.trim());
  const row = Object.fromEntries(cols.map((c, i) => [c, values[i]]));
  return { id: row.id, title: row.title, start: row.start, capacity: Number(row.capacity) };
});

const { db, path } = openDb();
const upsert = db.prepare(`
  INSERT INTO sessions (id, title, start, capacity) VALUES (?, ?, ?, ?)
  ON CONFLICT (id) DO UPDATE SET title = excluded.title, start = excluded.start, capacity = excluded.capacity`);

db.exec('BEGIN IMMEDIATE');
try {
  if (reset) {
    db.exec("DELETE FROM bookings; DELETE FROM sessions; DELETE FROM sqlite_sequence WHERE name = 'bookings';");
  }
  for (const s of sessions) upsert.run(s.id, s.title, s.start, s.capacity);
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  console.error('Seeding failed:', err.message);
  process.exit(1);
}

console.log(`${reset ? 'Reset and seeded' : 'Seeded'} ${path}`);
console.table(
  db.prepare(`SELECT s.id, s.title, s.start, s.capacity,
     (SELECT count(*) FROM bookings b WHERE b.session_id = s.id AND b.status = 'confirmed') AS booked
     FROM sessions s ORDER BY s.id`).all().map((r) => ({ ...r })),
);
db.close();
