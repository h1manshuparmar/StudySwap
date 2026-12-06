-- StudySwap schema.
-- The database itself enforces every booking rule. The API handler does not
-- count places and then insert, so two requests cannot both pass a check.
--
--   Rule                                  Enforced by
--   ------------------------------------  ---------------------------------------------
--   booking must point at a real session  FOREIGN KEY bookings.session_id -> sessions.id
--   confirmed bookings <= capacity        TRIGGER bookings_capacity_insert (BEFORE INSERT)
--                                         TRIGGER bookings_capacity_reactivate (BEFORE UPDATE)
--   one confirmed booking per alias       UNIQUE INDEX one_confirmed_booking_per_alias
--     per session (case-insensitive)        (partial: WHERE status = 'confirmed')
--   capacity can't drop below bookings    TRIGGER sessions_capacity_shrink
--   booking can't move session            TRIGGER bookings_session_immutable
--
-- Why this is safe under concurrency: SQLite allows one writer at a time.
-- An INSERT takes the write lock before it runs, so the trigger's count and
-- the insert happen in one atomic step against the latest committed data.
-- A second concurrent INSERT waits (busy_timeout) and then sees the first one's row.

CREATE TABLE IF NOT EXISTS sessions (
  id        TEXT    PRIMARY KEY,
  title     TEXT    NOT NULL CHECK (length(title) > 0),
  start     TEXT    NOT NULL CHECK (length(start) > 0),
  capacity  INTEGER NOT NULL CHECK (capacity > 0)
);

CREATE TABLE IF NOT EXISTS bookings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT    NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
  alias         TEXT    NOT NULL COLLATE NOCASE
                        CHECK (length(alias) BETWEEN 2 AND 30),
  status        TEXT    NOT NULL DEFAULT 'confirmed'
                        CHECK (status IN ('confirmed', 'cancelled')),
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  cancelled_at  TEXT,
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS bookings_by_session_status
  ON bookings (session_id, status);

-- Double-booking rule: an alias can hold at most ONE confirmed booking per
-- session. Cancelled rows don't count, so after a cancel the alias can book again.
CREATE UNIQUE INDEX IF NOT EXISTS one_confirmed_booking_per_alias
  ON bookings (session_id, alias)
  WHERE status = 'confirmed';

-- Capacity rule on insert. If the session doesn't exist, capacity is NULL,
-- the comparison is NULL, and the trigger doesn't fire, so the FOREIGN KEY
-- rejects the row instead. If the alias already holds a confirmed booking,
-- the trigger also stays quiet so the UNIQUE index can report "already booked".
CREATE TRIGGER IF NOT EXISTS bookings_capacity_insert
BEFORE INSERT ON bookings
WHEN NEW.status = 'confirmed'
 AND NOT EXISTS (SELECT 1 FROM bookings
                  WHERE session_id = NEW.session_id
                    AND alias = NEW.alias
                    AND status = 'confirmed')
 AND (SELECT count(*) FROM bookings
       WHERE session_id = NEW.session_id AND status = 'confirmed')
     >= (SELECT capacity FROM sessions WHERE id = NEW.session_id)
BEGIN
  SELECT RAISE(ABORT, 'session_full');
END;

-- The same rule if a cancelled booking is ever set back to confirmed.
CREATE TRIGGER IF NOT EXISTS bookings_capacity_reactivate
BEFORE UPDATE OF status ON bookings
WHEN NEW.status = 'confirmed' AND OLD.status <> 'confirmed'
 AND (SELECT count(*) FROM bookings
       WHERE session_id = NEW.session_id AND status = 'confirmed')
     >= (SELECT capacity FROM sessions WHERE id = NEW.session_id)
BEGIN
  SELECT RAISE(ABORT, 'session_full');
END;

-- A booking belongs to one session for life; moving it would skip the capacity check.
CREATE TRIGGER IF NOT EXISTS bookings_session_immutable
BEFORE UPDATE OF session_id ON bookings
WHEN NEW.session_id <> OLD.session_id
BEGIN
  SELECT RAISE(ABORT, 'booking_session_immutable');
END;

-- Shrinking a session below its confirmed bookings would overbook it after the fact.
CREATE TRIGGER IF NOT EXISTS sessions_capacity_shrink
BEFORE UPDATE OF capacity ON sessions
WHEN NEW.capacity < (SELECT count(*) FROM bookings
                      WHERE session_id = NEW.id AND status = 'confirmed')
BEGIN
  SELECT RAISE(ABORT, 'capacity_below_bookings');
END;
