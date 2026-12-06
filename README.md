# StudySwap: peer study sessions that cannot be overbooked

StudySwap lists peer study sessions, shows one in detail, books a place and cancels a booking. People
use a fictional alias. There are no accounts, passwords or payments. The centre of the project is one
rule: **a session with three places never gets a fourth booking, however the requests arrive.** The
database enforces it, and every booking survives a server restart.

Stack: **Node.js + Express 5 + SQLite** (SQLite comes built into Node.js as `node:sqlite`, so there is no
database server to install). The frontend is one plain HTML/CSS/JS page served by the same process.

---

## For the reviewer: what to open first

| # | Deliverable | Where |
|---|---|---|
| 1 | **Setup guide** (exact commands and versions) | [This README, Setup](#setup-under-10-minutes) |
| 2 | **Entity diagram, and where and how capacity is enforced** | [docs/ENTITY_DIAGRAM.md](docs/ENTITY_DIAGRAM.md) |
| 3 | **Proof the app starts on a clean copy** (terminal capture, health check) | [docs/evidence/clean-start.txt](docs/evidence/clean-start.txt) |
| 4 | **API contract** (every endpoint, input, success and error) | [docs/API_CONTRACT.md](docs/API_CONTRACT.md) |
| 5 | **Schema** that enforces capacity | [db/schema.sql](db/schema.sql) |
| 6 | **Seed script and seed data** | [src/seed.js](src/seed.js), [db/sessions.csv](db/sessions.csv) |
| 7 | **Captured request/response examples**, including the rejected fourth booking | [docs/evidence/captured-examples.md](docs/evidence/captured-examples.md) (section 3) |
| 8 | **Evidence log** (expected → actual → proof → conclusion, plus limits) | [docs/EVIDENCE.md](docs/EVIDENCE.md) |
| 9 | Stretch: concurrency proof | `npm run stress`, and test "STRETCH" in [test/studyswap.test.js](test/studyswap.test.js) |

---

## Setup (under 10 minutes)

This assumes Node.js is installed and nothing else. You need nothing from me to run it.

### 1. Requirements

| Tool | Version used and tested | Minimum | Check with |
|---|---|---|---|
| Node.js | **24.22.3** | 22.13.0 (first version with `node:sqlite` available without a flag) | `node --version` |
| npm | **11.19.1** (comes with Node.js) | 10 | `npm --version` |
| Express | 5.3.0 (installed for you by `npm ci`) | n/a | |
| SQLite | 3.54.1 (built into Node.js; nothing to install) | n/a | `node -p process.versions.sqlite` |

If `node --version` is older than 22.13, install the current LTS from <https://nodejs.org> first.
Tested on Windows 11. The commands are the same on macOS and Linux.

### 2. Get the code

```bash
git clone <your-repository-url> studyswap
cd studyswap
```
(Or download the ZIP, unzip it, and open a terminal in the unzipped folder.)

### 3. Install dependencies

```bash
npm ci
```
This installs the exact versions in `package-lock.json`. Express is the only runtime dependency.

### 4. Create the database and seed the three sessions

```bash
npm run seed
```
This creates `data/studyswap.db`, applies [db/schema.sql](db/schema.sql) and inserts S1 Algebra (Mon 16:00, 3 places),
S2 Resume review (Tue 17:00, 2) and S3 Python (Wed 16:00, 4). It prints a table of the three sessions.
Running it again is safe: it keeps existing bookings. To wipe all bookings and start over, run `npm run reset`.

### 5. Start the server

```bash
npm start
```
Expected output:
```text
StudySwap listening on http://localhost:3000
Database file: …/data/studyswap.db
Sessions in database: 3
```

### 6. Check it works

- Open **<http://localhost:3000>** in a browser to use the app.
- Health check: open <http://localhost:3000/health>, or run
  `curl http://localhost:3000/health` (in Windows PowerShell type `curl.exe`). Expected:
  `{"status":"ok","database":"ok","sessions":3,…}`

Stop the server with `Ctrl+C`. Bookings are stored in `data/studyswap.db` and are still there the next time you run `npm start`.

### Configuration (optional)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `STUDYSWAP_DB` | `data/studyswap.db` | Path of the SQLite database file |

macOS/Linux/Git Bash: `PORT=4000 npm start`. Windows PowerShell: `$env:PORT=4000; npm start`.
No secrets are needed, and none are in the source.

### Troubleshooting

| Symptom | Fix |
|---|---|
| `No such built-in module: node:sqlite` | Your Node.js is older than 22.13. Upgrade it. |
| `EADDRINUSE: address already in use :::3000` | Something else is using port 3000. Start with another port (see above). |
| The page says "No sessions yet" | You skipped `npm run seed`. Run it, then refresh. |
| `npm ci` complains about the lock file | Use `npm install` instead. |

---

## Rules I decided (the brief left these open)

| Question | Decision | Enforced by |
|---|---|---|
| Can the same person book twice? | **No.** An alias may hold at most **one confirmed booking per session**. Aliases are compared without regard to case (`Owl42` = `owl42`). The same alias may book *different* sessions, and may book the same session again after cancelling. A second attempt gets `409 already_booked`. | Partial unique index on `(session_id, alias) WHERE status = 'confirmed'` |
| Cancel: delete or set a status? | **Set `status = 'cancelled'`.** The row stays as history. Every count everywhere uses `status = 'confirmed'` only, so the place is freed at once. | `UPDATE … WHERE id = ? AND status = 'confirmed'`. Cancelling twice gets `409 already_cancelled`. |
| What is a valid alias? | 2 to 30 characters, only letters, digits, `-` and `_`. This rules out emails and full names, so aliases stay fictional. | API validation (400) and a schema `CHECK` on length |
| Booking an unknown session | `404 session_not_found`. Nothing is stored. | Foreign key `bookings.session_id → sessions.id` |
| Duplicate alias on a full session | Reports `already_booked` rather than `session_full`, because that is the more accurate reason | Trigger condition in `db/schema.sql` |
| Who can cancel? | Anyone who knows the booking id. The brief has no accounts, so there is no ownership check. | n/a (listed as a limitation) |

## How the overbooking rule is enforced (short version)

The booking handler sends **one** `INSERT`. A `BEFORE INSERT` trigger in the schema counts the session's
confirmed bookings and aborts with `session_full` if the session is already at capacity. SQLite runs that
count and the insert as one atomic statement while holding the database's single write lock. So two
simultaneous requests (even from separate server processes) cannot both see "one place left". The second
one waits for the lock, counts again, and is refused. The API turns that refusal into
`409 {"error":"session_full","message":"This session has no places left."}`.
Full explanation and diagram: [docs/ENTITY_DIAGRAM.md](docs/ENTITY_DIAGRAM.md).

## API at a glance

| Method | Path | Does |
|---|---|---|
| GET | `/health` | Health check (queries the database) |
| GET | `/sessions` | List sessions with booked and remaining counts |
| GET | `/sessions/:id` | One session and its confirmed bookings |
| POST | `/bookings` | Book: `{"sessionId":"S1","alias":"owl42"}` |
| GET | `/bookings/:id` | Look up a booking |
| DELETE | `/bookings/:id` | Cancel a booking |

Every error returns a 4xx/5xx status and `{"error": "...", "message": "..."}`. Full contract: [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

## Tests and evidence

| Command | What it does |
|---|---|
| `npm test` | 14 end-to-end tests. Each starts the real server process on a throwaway database and sends real HTTP requests: the four cases, cancel and rebook cycles, validation, restart persistence, direct-SQL bypass, and a 60-request race across two server processes. |
| `npm run evidence` | Re-captures [docs/evidence/captured-examples.md](docs/evidence/captured-examples.md) from a live server (39 checks). It exits non-zero if any check fails. |
| `npm run stress` | **Stretch.** 3 server processes, 10 rounds, 150 simultaneous bookings per round. Checks no session ever exceeds its capacity. Usage: `npm run stress -- <servers> <rounds> <perSession>`. |

None of these touch `data/studyswap.db`. They use temporary database files and delete them afterwards.

## Project structure

```text
db/schema.sql          tables, foreign key, unique index and triggers (the rules live here)
db/sessions.csv        seed data: S1, S2, S3
src/db.js              opens SQLite, sets busy_timeout / WAL / foreign_keys, applies schema
src/store.js           one SQL statement per operation; turns DB refusals into API errors
src/app.js             Express routes, input validation, JSON error handler
src/index.js           starts the server
src/seed.js            seed / reset script
public/                the web page (index.html, app.js, style.css)
test/                  end-to-end tests (node:test)
scripts/               evidence capture, stress test, shared test harness
docs/                  entity diagram, API contract, evidence log, captured evidence
data/                  the SQLite database (created at run time; not committed)
```

## Known limitations

- No accounts, so anyone who knows a booking id can cancel it. (The brief rules out logins.)
- SQLite suits one machine. Several server processes on the same machine are safe (tested). Running servers on several machines against a shared network file is not.
- Session times are stored as given in the brief (`Mon 16:00`) rather than as full dates.
- No waitlist (an optional stretch I did not build). The concurrency proof was the stretch chosen.

See [docs/EVIDENCE.md](docs/EVIDENCE.md#what-this-evidence-does-not-establish) for what the evidence does not prove.

## Honesty and AI-assistance disclosure

- All people in this project are fictional aliases (`owl42`, `fox7`, …). No real names, emails or student numbers are used.
- Reused software: [Express](https://expressjs.com) (MIT) and SQLite through Node.js's built-in `node:sqlite`.
- **AI assistance:** this project was built with help from an AI coding assistant (Claude Code). It helped write the code, tests and documentation. Every captured response, test result and screenshot in `docs/` comes from actually running the code. None was typed by hand.
- **What I checked myself:** _TODO (fill this in before submitting): list what you personally ran, read and verified. For example: followed this README in a fresh folder, ran `npm test`, read `db/schema.sql` and can explain the trigger, tried booking the fourth place in the browser._

Submission name: `CS_full-stack-web-development_YourName_v1`
