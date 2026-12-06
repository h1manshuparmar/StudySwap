# Evidence log

Each row follows the brief's format: **expected result → actual result → captured proof → conclusion**.
The limits of this evidence are listed at the end.

Raw captures:

- [`evidence/captured-examples.md`](evidence/captured-examples.md): every request and response, captured live by `npm run evidence` (39 automated checks)
- [`evidence/clean-start.txt`](evidence/clean-start.txt): terminal capture of the README setup steps run in a fresh copy of the repository
- [`evidence/screenshots/`](evidence/screenshots/): the web page rendered against a live server
- `npm test`: 14 end-to-end tests. Each one starts the real server process.
- `npm run stress`: the optional stretch concurrency test

Reproduce all of it with `npm test`, `npm run evidence` and `npm run stress`.

| # | Case | Expected | Actual | Proof | Conclusion |
|---|---|---|---|---|---|
| E1 | App starts from a clean copy | `npm ci`, `npm run seed` and `npm start` work with no other steps; `/health` returns 200 | 200 `{"status":"ok","database":"ok","sessions":3,…}` | `clean-start.txt` | The README steps are enough to run it |
| E2 | List, Details flows | 3 sessions with capacities 3, 2, 4; details show confirmed bookings; unknown id is 404 | As expected | captured-examples §2 | Both flows work |
| E3 | **Fourth booking on a 3-place session** | `409` with `{"error":"session_full","message":"This session has no places left."}`; S1 still has 3 rows | 409 with exactly that body; `SELECT count(*) … 'S1'` returned 3 | captured-examples §3 (3d) | Refused, with a reason, and nothing written |
| E4 | **Cancel, then the same request succeeds** | Cancel returns 200 and frees a place; the repeated owl42 request returns 201; S1 has 3 confirmed, never 4 | 200, then 201; confirmed count 3 | captured-examples §3 (3e, 3f) | Cancelling returns the place to the pool. All three responses are captured. |
| E5 | **Booking for a session that does not exist** | 404 `session_not_found`; no row stored | 404; `count(*) WHERE session_id='S9'` = 0 | captured-examples §4 | Refused by the foreign key; no orphan rows |
| E6 | **Same person booking twice** (rule: one confirmed booking per alias per session, case-insensitive) | 2nd booking and different-case booking: 409 `already_booked`; another session: 201; after cancelling: 201 | As expected | captured-examples §5 | The rule is enforced consistently by a partial unique index |
| E7 | Bad input never yields 200 or an empty 500 | 400/404/409 with `error` and `message` | As expected for 8 cases (missing alias, email alias, broken JSON, double cancel, unknown booking, bad id, unknown route) | captured-examples §6 | Every refusal has a status code and a readable reason |
| E8 | **Server restart** | After the server process is killed (not shut down gracefully) and a new one starts, sessions and bookings are identical; S1 is still full | Identical JSON before and after; new process refuses the 4th S1 booking with 409 | captured-examples §7; test "CASE 4" | Data is on disk (SQLite file), not in memory |
| E9 | The rule lives in the schema, not the handler | Direct SQL that bypasses the API: overbooking, an orphan booking, shrinking capacity, and moving a booking are all refused | All four refused (`session_full`, `FOREIGN KEY constraint failed`, `capacity_below_bookings`, `booking_session_immutable`) | captured-examples §8 | Enforcement lives with the data |
| E10 | **Stretch:** simultaneous bookings | 40 requests at once for 2 free places in S2, across **2 server processes**: exactly 2 × 201 and 38 × 409 | 2 × 201, 38 × 409 `session_full`; DB count 2 | captured-examples §9 | No overbooking under contention |
| E11 | **Stretch:** sustained race | `npm run stress`: 3 processes, 10 rounds, 50 requests per session per round (1,500 requests) | Every round granted exactly 3 / 2 / 4 places; DB counts matched | Output below | No session was ever overbooked |
| E12 | Web page | Page loads from the server, shows live counts, details and the full state | Rendered in headless Edge against the live API | `screenshots/ui-s1-full.png`, `ui-s3-details.png` | The UI reads the same API |

`npm run stress` output (2026-12-04, Windows 11, Node 24.22.3):

```text
Started 3 server processes on one SQLite file: http://localhost:63298, http://localhost:63299, http://localhost:63300
Round  1 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  2 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  3 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  4 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  5 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  6 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  7 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  8 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round  9 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
Round 10 (150 requests): S1: 3/3 granted, 3 in DB | S2: 2/2 granted, 2 in DB | S3: 4/4 granted, 4 in DB
PASSED: no session was ever overbooked.
```

## What this evidence does not establish

- **Separate machines.** Every test ran on one Windows 11 machine. "Clean" means a fresh copy of the
  repository with no `node_modules/` or `data/`. It does not mean a newly installed computer. Node.js 24.22.3
  was already installed. The project should work on Node 22.13 or later (when `node:sqlite` became available
  without a flag), but only 24.22.3 was tested.
- **Network file systems and many machines.** SQLite's locking works for processes on one machine sharing
  one local file. It was not tested over a network drive, and it is not meant for that.
- **Performance.** The concurrency runs show the rule holds under contention. They are not load tests.
- **Power loss.** The restart test kills the process. It does not cut power to the machine.
- **Who may cancel.** There are no accounts, so anyone who knows a booking id can cancel it. The brief
  allows this, but it is not access control.
- **UI interaction.** The page was rendered and checked visually. Clicking Book and Cancel in a browser was
  not automated. The same requests are covered at API level.
