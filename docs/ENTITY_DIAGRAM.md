# Entity diagram: sessions and bookings

```mermaid
erDiagram
    SESSIONS ||--o{ BOOKINGS : "has 0..capacity confirmed"
    SESSIONS {
        TEXT    id PK "S1, S2, S3"
        TEXT    title "NOT NULL"
        TEXT    start "NOT NULL, e.g. Mon 16:00"
        INTEGER capacity "NOT NULL, CHECK capacity > 0"
    }
    BOOKINGS {
        INTEGER id PK "AUTOINCREMENT"
        TEXT    session_id FK "NOT NULL, REFERENCES sessions(id)"
        TEXT    alias "NOT NULL, COLLATE NOCASE, 2-30 chars"
        TEXT    status "confirmed | cancelled"
        TEXT    created_at "UTC timestamp"
        TEXT    cancelled_at "set only when cancelled"
    }
```

Plain-text version, for viewers that don't render Mermaid:

```text
┌──────────────────────────┐            ┌────────────────────────────────────────┐
│ sessions                 │            │ bookings                               │
├──────────────────────────┤ 1      0..N├────────────────────────────────────────┤
│ id        TEXT  PK       │◄───────────┤ id           INTEGER PK AUTOINCREMENT  │
│ title     TEXT           │            │ session_id   TEXT  FK -> sessions.id   │
│ start     TEXT           │            │ alias        TEXT  COLLATE NOCASE      │
│ capacity  INTEGER  (>0)  │            │ status       'confirmed'|'cancelled'   │
└──────────────────────────┘            │ created_at   TEXT                      │
                                        │ cancelled_at TEXT (NULL unless cancel) │
                                        └────────────────────────────────────────┘
   Invariant: count(bookings WHERE session_id = s.id AND status = 'confirmed') <= s.capacity
```

**Relationship:** one session has zero or more bookings, and every booking belongs to exactly one session.
At most `capacity` of a session's bookings can be `confirmed` at any moment. Cancelled bookings stay in the
table as history and do not count.

The full schema is in [`db/schema.sql`](../db/schema.sql).

## Where capacity is enforced, and how

**Capacity is enforced in the database schema, not in the request handler.** The handler never counts
places and then decides whether to insert. It sends a single `INSERT`, and the database accepts or
refuses it.

| Rule | Enforced by (in `db/schema.sql`) | API response when it fires |
|---|---|---|
| A session never has more confirmed bookings than its capacity | `BEFORE INSERT` trigger `bookings_capacity_insert` counts the session's confirmed bookings **inside the same INSERT statement** and aborts with `session_full` | `409 session_full` |
| A cancelled booking cannot be turned back into a confirmed one to sneak past capacity | `BEFORE UPDATE OF status` trigger `bookings_capacity_reactivate` | `409 session_full` (the API has no re-activate route) |
| A booking cannot point at a session that does not exist | `FOREIGN KEY (session_id) REFERENCES sessions(id)`, with `PRAGMA foreign_keys = ON` set on every connection in `src/db.js` | `404 session_not_found` |
| One alias, at most one confirmed booking per session | Partial unique index `one_confirmed_booking_per_alias ON bookings(session_id, alias) WHERE status = 'confirmed'`, case-insensitive through `COLLATE NOCASE` | `409 already_booked` |
| A booking cannot be moved to another (possibly full) session | `BEFORE UPDATE OF session_id` trigger `bookings_session_immutable` | n/a (no API route moves bookings) |
| A session's capacity cannot be lowered below its confirmed bookings | `BEFORE UPDATE OF capacity` trigger `sessions_capacity_shrink` | n/a (no API route edits sessions) |
| Cancelling frees the place | Cancel sets `status = 'cancelled'`. Every count everywhere (trigger, unique index, API) counts only `status = 'confirmed'` rows. | `200` |

### What stops two simultaneous requests from both taking the last place?

SQLite allows **one writer at a time**. Before an `INSERT` reads anything, it takes the database's write
lock. The trigger's `count(*)` and the row insert then run inside that one locked, atomic statement.
If two requests for the last place arrive together:

1. Request A's `INSERT` takes the write lock. Its trigger counts 2 of 3, and the row is written and committed.
2. Request B's `INSERT` waits on the lock (`PRAGMA busy_timeout = 5000` in `src/db.js`), then takes it and
   counts again. It sees A's committed row (3 of 3), so the trigger aborts with `session_full`. Nothing is written.

There is no gap between "check" and "insert" for another request to slip into, because they are the same
statement. This holds when the requests come from **different server processes** too, because the lock
belongs to the database file, not to the Node.js process. The stretch test and `npm run stress` check this
with 2 to 3 server processes sharing one database file
(see [`docs/EVIDENCE.md`](EVIDENCE.md), rows E9 and E10).

Cancelling uses a **conditional update** (`UPDATE … WHERE id = ? AND status = 'confirmed'`). If two cancels
of the same booking race, only one changes a row, and the other gets `409 already_cancelled`.

### Why not an if-statement in the handler?

A handler that runs `SELECT count(*)`, compares it with capacity in JavaScript, and then runs `INSERT` uses two
separate statements. Two requests can both read "2 of 3" before either inserts. Both then insert and the session
holds 4. Moving the rule into the schema also protects the data from anything that bypasses the API, such as a
script or a manual SQL session. [`docs/evidence/captured-examples.md`](evidence/captured-examples.md), section 8,
shows a direct SQL `INSERT` into a full session being refused.
