/**
 * Data access for StudySwap. Every rule is enforced by the schema
 * (db/schema.sql). This file runs single SQL statements and turns database
 * refusals into readable API errors.
 */

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const SESSION_COLUMNS = `
  s.id, s.title, s.start, s.capacity,
  (SELECT count(*) FROM bookings b
    WHERE b.session_id = s.id AND b.status = 'confirmed') AS booked`;

const BOOKING_COLUMNS = 'id, session_id, alias, status, created_at, cancelled_at';
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function toSession(row) {
  return {
    id: row.id,
    title: row.title,
    start: row.start,
    capacity: row.capacity,
    booked: row.booked,
    remaining: row.capacity - row.booked,
    full: row.booked >= row.capacity,
  };
}

export function toBooking(row) {
  return {
    id: row.id,
    sessionId: row.session_id,
    alias: row.alias,
    status: row.status,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
  };
}

export function createStore(db) {
  const q = {
    listSessions: db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions s ORDER BY s.id`),
    getSession: db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions s WHERE s.id = ?`),
    confirmedBookings: db.prepare(
      `SELECT ${BOOKING_COLUMNS} FROM bookings
        WHERE session_id = ? AND status = 'confirmed' ORDER BY id`,
    ),
    // One statement: the capacity trigger, the FK and the unique index all run
    // inside this INSERT while it holds the database write lock.
    insertBooking: db.prepare(
      `INSERT INTO bookings (session_id, alias) VALUES (?, ?) RETURNING ${BOOKING_COLUMNS}`,
    ),
    getBooking: db.prepare(`SELECT ${BOOKING_COLUMNS} FROM bookings WHERE id = ?`),
    // Conditional update: it only changes a booking that is still confirmed,
    // so two cancels of the same booking can't both "succeed".
    cancelBooking: db.prepare(
      `UPDATE bookings SET status = 'cancelled', cancelled_at = ${NOW}
        WHERE id = ? AND status = 'confirmed' RETURNING ${BOOKING_COLUMNS}`,
    ),
    countSessions: db.prepare('SELECT count(*) AS n FROM sessions'),
  };

  function requireSession(id) {
    const row = q.getSession.get(id);
    if (!row) {
      throw new ApiError(404, 'session_not_found', `No session with id "${id}".`);
    }
    return toSession(row);
  }

  return {
    health() {
      return { sessions: q.countSessions.get().n };
    },

    listSessions() {
      return q.listSessions.all().map(toSession);
    },

    getSession(id) {
      const session = requireSession(id);
      const bookings = q.confirmedBookings.all(id).map(toBooking);
      return { session, bookings };
    },

    book(sessionId, alias) {
      let row;
      try {
        row = q.insertBooking.get(sessionId, alias);
      } catch (err) {
        throw translateDbError(err, { sessionId, alias });
      }
      return { booking: toBooking(row), session: requireSession(sessionId) };
    },

    getBooking(id) {
      const row = q.getBooking.get(id);
      if (!row) throw new ApiError(404, 'booking_not_found', `No booking with id ${id}.`);
      return { booking: toBooking(row) };
    },

    cancel(id) {
      let row;
      try {
        row = q.cancelBooking.get(id);
      } catch (err) {
        throw translateDbError(err, {});
      }
      if (!row) {
        const existing = q.getBooking.get(id);
        if (!existing) throw new ApiError(404, 'booking_not_found', `No booking with id ${id}.`);
        throw new ApiError(409, 'already_cancelled', `Booking ${id} is already cancelled.`);
      }
      return { booking: toBooking(row), session: requireSession(row.session_id) };
    },
  };
}

/** Turn a SQLite refusal into a readable API error. Unknown errors pass through as 500s. */
export function translateDbError(err, { sessionId, alias }) {
  const msg = String(err?.message ?? '');
  if (msg.includes('session_full')) {
    return new ApiError(409, 'session_full', 'This session has no places left.');
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    return new ApiError(404, 'session_not_found', `No session with id "${sessionId}".`);
  }
  if (msg.includes('UNIQUE constraint failed')) {
    return new ApiError(
      409,
      'already_booked',
      `"${alias}" already has a confirmed booking for this session.`,
    );
  }
  if (msg.includes('CHECK constraint failed')) {
    return new ApiError(400, 'invalid_request', 'The booking data failed validation.');
  }
  if (/database is (locked|busy)/i.test(msg)) {
    return new ApiError(503, 'busy', 'The server is busy. Please retry in a moment.');
  }
  return err;
}
