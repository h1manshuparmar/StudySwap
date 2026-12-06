// STRETCH: fires many simultaneous bookings at every session from several
// server processes that share one database file, then checks that no session
// ever holds more confirmed bookings than its capacity.
//   npm run stress                     (defaults: 3 servers, 10 rounds, 50 requests per session)
//   npm run stress -- 4 20 100         (servers, rounds, requests per session)
import { call, removeDb, seed, sql, startServer, tempDbPath } from './lib/harness.js';

const [servers = 3, rounds = 10, perSession = 50] = process.argv.slice(2).map(Number);
const dbPath = tempDbPath('stress');
let violations = 0;

try {
  seed(dbPath);
  const procs = await Promise.all(Array.from({ length: servers }, () => startServer(dbPath)));
  console.log(`Started ${servers} server processes on one SQLite file: ${procs.map((p) => p.baseUrl).join(', ')}`);

  for (let round = 1; round <= rounds; round++) {
    seed(dbPath); // --reset: empty all sessions
    const sessions = (await call(procs[0].baseUrl, 'GET', '/sessions')).json.sessions;
    const requests = [];
    for (const s of sessions) {
      for (let i = 0; i < perSession; i++) {
        const target = procs[(i + round) % procs.length].baseUrl;
        requests.push(call(target, 'POST', '/bookings', { sessionId: s.id, alias: `r${round}x${i}` }).then((r) => [s.id, r.status]));
      }
    }
    const results = await Promise.all(requests);
    const line = sessions.map((s) => {
      const granted = results.filter(([id, st]) => id === s.id && st === 201).length;
      const other = results.filter(([id, st]) => id === s.id && st !== 201 && st !== 409).length;
      const inDb = sql(dbPath, "SELECT count(*) AS n FROM bookings WHERE session_id = ? AND status = 'confirmed'", s.id)[0].n;
      const ok = granted === s.capacity && inDb === s.capacity && other === 0;
      if (!ok) violations++;
      return `${s.id}: ${granted}/${s.capacity} granted, ${inDb} in DB${other ? `, ${other} unexpected` : ''}${ok ? '' : '  <-- VIOLATION'}`;
    }).join(' | ');
    console.log(`Round ${String(round).padStart(2)} (${results.length} requests): ${line}`);
  }
  await Promise.all(procs.map((p) => p.stop()));
} finally {
  removeDb(dbPath);
}

console.log(violations ? `FAILED: ${violations} violation(s).` : 'PASSED: no session was ever overbooked.');
process.exitCode = violations ? 1 : 0;
