// End-to-end tests: each one starts the real server process on a throwaway
// SQLite file and sends real HTTP requests to it. Run with: npm test
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { call, removeDb, seed, sql, sqlWrite, startServer, tempDbPath } from '../scripts/lib/harness.js';

const confirmedCount = (dbPath, sessionId) =>
  sql(dbPath, "SELECT count(*) AS n FROM bookings WHERE session_id = ? AND status = 'confirmed'", sessionId)[0].n;

describe('StudySwap API', () => {
  const dbPath = tempDbPath('test');
  let server;
  let base;

  before(async () => {
    seed(dbPath);
    server = await startServer(dbPath);
    base = server.baseUrl;
  });

  beforeEach(() => {
    // Start every test from the three seeded sessions with no bookings.
    sqlWrite(dbPath, 'DELETE FROM bookings');
  });

  after(async () => {
    await server?.stop();
    removeDb(dbPath);
  });

  it('GET /health reports ok and the database is reachable', async () => {
    const r = await call(base, 'GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.status, 'ok');
    assert.equal(r.json.database, 'ok');
    assert.equal(r.json.sessions, 3);
  });

  it('GET /sessions lists the three seeded sessions with capacities 3, 2, 4', async () => {
    const r = await call(base, 'GET', '/sessions');
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.json.sessions.map((s) => [s.id, s.title, s.start, s.capacity, s.booked, s.remaining]),
      [
        ['S1', 'Algebra', 'Mon 16:00', 3, 0, 3],
        ['S2', 'Resume review', 'Tue 17:00', 2, 0, 2],
        ['S3', 'Python', 'Wed 16:00', 4, 0, 4],
      ],
    );
  });

  it('GET /sessions/:id shows details and confirmed bookings; unknown id is 404', async () => {
    await call(base, 'POST', '/bookings', { sessionId: 'S3', alias: 'fox7' });
    const r = await call(base, 'GET', '/sessions/S3');
    assert.equal(r.status, 200);
    assert.equal(r.json.session.booked, 1);
    assert.deepEqual(r.json.bookings.map((b) => b.alias), ['fox7']);

    const missing = await call(base, 'GET', '/sessions/S9');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'session_not_found');
  });

  it('CASE 1: the fourth booking on a three-place session is refused with 409, then succeeds after a cancel', async () => {
    const ids = [];
    for (const alias of ['owl01', 'owl02', 'owl03']) {
      const r = await call(base, 'POST', '/bookings', { sessionId: 'S1', alias });
      assert.equal(r.status, 201, `booking ${alias}`);
      ids.push(r.json.booking.id);
    }

    const refused = await call(base, 'POST', '/bookings', { sessionId: 'S1', alias: 'owl42' });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json, { error: 'session_full', message: 'This session has no places left.' });
    assert.equal(confirmedCount(dbPath, 'S1'), 3, 'still exactly 3 confirmed bookings');
    assert.equal(sql(dbPath, "SELECT count(*) AS n FROM bookings WHERE session_id = 'S1'")[0].n, 3, 'no extra row written');

    const cancelled = await call(base, 'DELETE', `/bookings/${ids[1]}`);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.json.booking.status, 'cancelled');
    assert.equal(cancelled.json.session.remaining, 1);

    const retry = await call(base, 'POST', '/bookings', { sessionId: 'S1', alias: 'owl42' });
    assert.equal(retry.status, 201);
    assert.equal(confirmedCount(dbPath, 'S1'), 3);
  });

  it('CASE 2: a booking for a session that does not exist is refused and nothing is stored', async () => {
    const before = sql(dbPath, 'SELECT count(*) AS n FROM bookings')[0].n;
    const r = await call(base, 'POST', '/bookings', { sessionId: 'S9', alias: 'owl42' });
    assert.equal(r.status, 404);
    assert.equal(r.json.error, 'session_not_found');
    assert.equal(sql(dbPath, 'SELECT count(*) AS n FROM bookings')[0].n, before);
  });

  it('CASE 3: the same alias cannot hold two confirmed bookings in one session (case-insensitive), but can rebook after cancelling', async () => {
    const first = await call(base, 'POST', '/bookings', { sessionId: 'S3', alias: 'fox7' });
    assert.equal(first.status, 201);

    const again = await call(base, 'POST', '/bookings', { sessionId: 'S3', alias: 'fox7' });
    assert.equal(again.status, 409);
    assert.equal(again.json.error, 'already_booked');

    const shouting = await call(base, 'POST', '/bookings', { sessionId: 'S3', alias: 'FOX7' });
    assert.equal(shouting.status, 409);
    assert.equal(shouting.json.error, 'already_booked');

    // Same alias in a different session is allowed.
    const other = await call(base, 'POST', '/bookings', { sessionId: 'S1', alias: 'fox7' });
    assert.equal(other.status, 201);

    await call(base, 'DELETE', `/bookings/${first.json.booking.id}`);
    const rebook = await call(base, 'POST', '/bookings', { sessionId: 'S3', alias: 'fox7' });
    assert.equal(rebook.status, 201);
  });

  it('duplicate alias on a FULL session reports already_booked rather than session_full', async () => {
    for (const alias of ['a1', 'a2']) await call(base, 'POST', '/bookings', { sessionId: 'S2', alias });
    const r = await call(base, 'POST', '/bookings', { sessionId: 'S2', alias: 'a1' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'already_booked');
  });

  it('cancel: repeated cancel is 409, unknown booking is 404, bad id is 400', async () => {
    const b = await call(base, 'POST', '/bookings', { sessionId: 'S2', alias: 'cat3' });
    assert.equal((await call(base, 'DELETE', `/bookings/${b.json.booking.id}`)).status, 200);

    const twice = await call(base, 'DELETE', `/bookings/${b.json.booking.id}`);
    assert.equal(twice.status, 409);
    assert.equal(twice.json.error, 'already_cancelled');

    const unknown = await call(base, 'DELETE', '/bookings/999999');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error, 'booking_not_found');

    const bad = await call(base, 'DELETE', '/bookings/abc');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'invalid_booking_id');

    const fetched = await call(base, 'GET', `/bookings/${b.json.booking.id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.booking.status, 'cancelled');
  });

  it('book, cancel, book again, repeated, never leaks capacity', async () => {
    for (let round = 0; round < 5; round++) {
      const ids = [];
      for (const alias of ['p1', 'p2']) {
        const r = await call(base, 'POST', '/bookings', { sessionId: 'S2', alias });
        assert.equal(r.status, 201, `round ${round} ${alias}`);
        ids.push(r.json.booking.id);
      }
      assert.equal((await call(base, 'POST', '/bookings', { sessionId: 'S2', alias: 'p3' })).status, 409);
      for (const id of ids) assert.equal((await call(base, 'DELETE', `/bookings/${id}`)).status, 200);
      assert.equal(confirmedCount(dbPath, 'S2'), 0);
    }
  });

  it('invalid input gets 400 with a readable reason, never 500 or 200', async () => {
    const cases = [
      [{ sessionId: 'S1' }, 'invalid_request'],
      [{ alias: 'owl42' }, 'invalid_request'],
      [{ sessionId: 'S1', alias: 'x' }, 'invalid_request'],
      [{ sessionId: 'S1', alias: 'someone@example.com' }, 'invalid_request'],
      [{ sessionId: 'S1', alias: 'a'.repeat(31) }, 'invalid_request'],
      [{ sessionId: 1, alias: 'owl42' }, 'invalid_request'],
    ];
    for (const [body, code] of cases) {
      const r = await call(base, 'POST', '/bookings', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error, code);
      assert.ok(r.json.message.length > 10);
    }
    const malformed = await call(base, 'POST', '/bookings', undefined, { rawBody: '{"sessionId": "S1", ' });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.json.error, 'invalid_json');

    const noBody = await call(base, 'POST', '/bookings');
    assert.equal(noBody.status, 400);
    assert.equal(sql(dbPath, 'SELECT count(*) AS n FROM bookings')[0].n, 0);
  });

  it('unknown routes return a JSON 404', async () => {
    const r = await call(base, 'GET', '/nope');
    assert.equal(r.status, 404);
    assert.equal(r.json.error, 'not_found');
  });

  it('the schema refuses an overbooking even when the API is bypassed (direct SQL insert)', async () => {
    for (const alias of ['d1', 'd2']) await call(base, 'POST', '/bookings', { sessionId: 'S2', alias });
    const direct = sqlWrite(dbPath, "INSERT INTO bookings (session_id, alias) VALUES ('S2', 'sneaky')");
    assert.equal(direct.ok, false);
    assert.match(direct.error, /session_full/);
    assert.equal(confirmedCount(dbPath, 'S2'), 2);

    const orphan = sqlWrite(dbPath, "INSERT INTO bookings (session_id, alias) VALUES ('S9', 'ghost')");
    assert.equal(orphan.ok, false);
    assert.match(orphan.error, /FOREIGN KEY/);

    const shrink = sqlWrite(dbPath, "UPDATE sessions SET capacity = 1 WHERE id = 'S2'");
    assert.equal(shrink.ok, false);
    assert.match(shrink.error, /capacity_below_bookings/);
  });
});

describe('CASE 4: persistence across a server restart', () => {
  const dbPath = tempDbPath('restart');
  after(() => removeDb(dbPath));

  it('every booking is still there after the server process is killed and started again', async () => {
    seed(dbPath);
    const first = await startServer(dbPath);
    const made = [];
    for (const [sessionId, alias] of [['S1', 'owl01'], ['S1', 'owl02'], ['S2', 'cat3'], ['S3', 'fox7']]) {
      const r = await call(first.baseUrl, 'POST', '/bookings', { sessionId, alias });
      assert.equal(r.status, 201);
      made.push(r.json.booking);
    }
    await call(first.baseUrl, 'DELETE', `/bookings/${made[3].id}`);
    const beforeList = (await call(first.baseUrl, 'GET', '/sessions')).json;
    await first.stop(); // hard kill, no graceful shutdown

    const second = await startServer(dbPath);
    try {
      assert.notEqual(second.pid, first.pid);
      const afterList = (await call(second.baseUrl, 'GET', '/sessions')).json;
      assert.deepEqual(afterList, beforeList);
      for (const b of made.slice(0, 3)) {
        const r = await call(second.baseUrl, 'GET', `/bookings/${b.id}`);
        assert.equal(r.status, 200);
        assert.equal(r.json.booking.status, 'confirmed');
      }
      assert.equal((await call(second.baseUrl, 'GET', `/bookings/${made[3].id}`)).json.booking.status, 'cancelled');
      // And the full rule still applies to data that existed before the restart.
      assert.equal((await call(second.baseUrl, 'POST', '/bookings', { sessionId: 'S1', alias: 'owl03' })).status, 201);
      assert.equal((await call(second.baseUrl, 'POST', '/bookings', { sessionId: 'S1', alias: 'owl42' })).status, 409);
    } finally {
      await second.stop();
    }
  });
});

describe('STRETCH: concurrent bookings across two server processes', () => {
  const dbPath = tempDbPath('race');
  after(() => removeDb(dbPath));

  it('60 simultaneous requests for S2 (capacity 2) produce exactly 2 bookings', async () => {
    seed(dbPath);
    const servers = await Promise.all([startServer(dbPath), startServer(dbPath)]);
    try {
      const results = await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          call(servers[i % 2].baseUrl, 'POST', '/bookings', { sessionId: 'S2', alias: `racer${i}` })),
      );
      const tally = {};
      for (const r of results) tally[r.status] = (tally[r.status] ?? 0) + 1;
      assert.deepEqual(tally, { 201: 2, 409: 58 });
      for (const r of results.filter((x) => x.status === 409)) assert.equal(r.json.error, 'session_full');
      assert.equal(confirmedCount(dbPath, 'S2'), 2);
    } finally {
      await Promise.all(servers.map((s) => s.stop()));
    }
  });
});
