# StudySwap API contract

- **Base URL:** `http://localhost:3000` (change it with the `PORT` environment variable)
- **Format:** JSON in, JSON out. Send `Content-Type: application/json` with every request body.
- **Errors:** every error has a 4xx/5xx status code and this body. A refusal is never a `200`.

  ```json
  { "error": "machine_readable_code", "message": "A sentence a person can read." }
  ```
  Validation errors (`invalid_request`) also include `details`, an array of every problem found.
- **No accounts.** People are identified by a fictional alias. Anyone may list, view, book and cancel.

## Objects

**Session**
```json
{ "id": "S1", "title": "Algebra", "start": "Mon 16:00", "capacity": 3,
  "booked": 2, "remaining": 1, "full": false }
```
`booked` counts **confirmed** bookings only. `remaining = capacity - booked`.

**Booking**
```json
{ "id": 7, "sessionId": "S1", "alias": "owl42", "status": "confirmed",
  "createdAt": "2026-12-04T09:20:16.767Z", "cancelledAt": null }
```
`status` is `"confirmed"` or `"cancelled"`. Cancelled bookings are kept as history and never count toward capacity.

## Rules

| Rule | Detail |
|---|---|
| Capacity | A session never has more confirmed bookings than `capacity`. The database enforces this (see [ENTITY_DIAGRAM.md](ENTITY_DIAGRAM.md)). |
| Double booking | An alias may hold **at most one confirmed booking per session**. Aliases are compared without regard to case (`Owl42` = `owl42`). The same alias may book different sessions, and may book the same session again after cancelling. |
| Alias format | 2 to 30 characters, only `A-Z a-z 0-9 - _`. Leading and trailing spaces are trimmed. This rules out emails and full names with spaces, so aliases stay fictional. |
| Cancel | Sets `status` to `cancelled`. It does not delete the row. The place goes back to the pool at once. |

## Endpoints at a glance

| Method | Path | Flow | Success | Errors |
|---|---|---|---|---|
| GET | `/health` | health check | 200 | 503 |
| GET | `/sessions` | **List** | 200 | (none expected) |
| GET | `/sessions/:id` | **Details** | 200 | 404 `session_not_found` |
| POST | `/bookings` | **Book** | 201 | 400 `invalid_request`, 400 `invalid_json`, 404 `session_not_found`, 409 `session_full`, 409 `already_booked`, 413 `payload_too_large`, 503 `busy` |
| GET | `/bookings/:id` | look up a booking | 200 | 400 `invalid_booking_id`, 404 `booking_not_found` |
| DELETE | `/bookings/:id` | **Cancel** | 200 | 400 `invalid_booking_id`, 404 `booking_not_found`, 409 `already_cancelled` |
| any | any other path | | | 404 `not_found` |
| any | any route, unexpected failure | | | 500 `internal_error` (with a message, never empty) |

---

## GET /health

Checks that the process is up and can query the database.

**Inputs:** none.

**200 OK**
```json
{ "status": "ok", "database": "ok", "sessions": 3, "uptimeSeconds": 12, "time": "2026-12-04T09:25:03.388Z" }
```

**503 Service Unavailable**: the database query failed.
```json
{ "status": "error", "database": "unavailable", "message": "Database check failed." }
```

---

## GET /sessions (List)

**Inputs:** none.

**200 OK**: all sessions ordered by id, each with live counts.
```json
{ "sessions": [
  { "id": "S1", "title": "Algebra",       "start": "Mon 16:00", "capacity": 3, "booked": 0, "remaining": 3, "full": false },
  { "id": "S2", "title": "Resume review", "start": "Tue 17:00", "capacity": 2, "booked": 0, "remaining": 2, "full": false },
  { "id": "S3", "title": "Python",        "start": "Wed 16:00", "capacity": 4, "booked": 0, "remaining": 4, "full": false }
] }
```

---

## GET /sessions/:id (Details)

**Inputs:** path parameter `id`, for example `S1`.

**200 OK**: the session and its **confirmed** bookings, oldest first.
```json
{ "session": { "id": "S1", "title": "Algebra", "start": "Mon 16:00", "capacity": 3, "booked": 1, "remaining": 2, "full": false },
  "bookings": [ { "id": 1, "sessionId": "S1", "alias": "owl01", "status": "confirmed", "createdAt": "…", "cancelledAt": null } ] }
```

| Status | `error` | When | `message` |
|---|---|---|---|
| 404 | `session_not_found` | no session has that id | `No session with id "S9".` |

---

## POST /bookings (Book)

**Inputs:** JSON body

| Field | Type | Required | Rule |
|---|---|---|---|
| `sessionId` | string | yes | must be the id of an existing session |
| `alias` | string | yes | 2 to 30 chars of `A-Z a-z 0-9 - _` |

```json
{ "sessionId": "S1", "alias": "owl42" }
```

**201 Created**: includes a `Location: /bookings/{id}` header. The body has the new booking and the session's updated counts.
```json
{ "booking": { "id": 4, "sessionId": "S1", "alias": "owl42", "status": "confirmed", "createdAt": "…", "cancelledAt": null },
  "session": { "id": "S1", "title": "Algebra", "start": "Mon 16:00", "capacity": 3, "booked": 3, "remaining": 0, "full": true } }
```

**Errors.** Nothing is stored for any of these.

| Status | `error` | When | `message` |
|---|---|---|---|
| 400 | `invalid_json` | body is not valid JSON | `The request body is not valid JSON.` |
| 400 | `invalid_request` | body missing or not an object; `sessionId` or `alias` missing or wrong type; alias fails the format rule | lists every problem, for example `alias is required and must be a non-empty string.` Also returns a `details` array. |
| 404 | `session_not_found` | `sessionId` does not exist (the foreign key refused it) | `No session with id "S9".` |
| 409 | `session_full` | the session already has `capacity` confirmed bookings (the trigger refused it) | `This session has no places left.` |
| 409 | `already_booked` | this alias already holds a confirmed booking for this session (the unique index refused it). Takes priority over `session_full`. | `"owl42" already has a confirmed booking for this session.` |
| 413 | `payload_too_large` | body over 10 KB | `The request body is larger than 10 KB.` |
| 503 | `busy` | the database stayed locked for more than 5 s (not seen in testing) | `The server is busy. Please retry in a moment.` |

The case that decides the grade:
```http
POST /bookings
Content-Type: application/json

{"sessionId":"S1","alias":"owl42"}
```
When S1 has 3 confirmed bookings, the response is:
```http
HTTP/1.1 409 Conflict
Content-Type: application/json; charset=utf-8

{"error":"session_full","message":"This session has no places left."}
```

---

## GET /bookings/:id

**Inputs:** path parameter `id`, a positive whole number.

**200 OK**
```json
{ "booking": { "id": 2, "sessionId": "S1", "alias": "owl02", "status": "cancelled", "createdAt": "…", "cancelledAt": "…" } }
```

| Status | `error` | When | `message` |
|---|---|---|---|
| 400 | `invalid_booking_id` | id is not a positive whole number | `Booking id must be a positive whole number.` |
| 404 | `booking_not_found` | no booking has that id | `No booking with id 99999.` |

---

## DELETE /bookings/:id (Cancel)

Cancels a confirmed booking and frees its place at once. The row is kept with `status: "cancelled"`.

**Inputs:** path parameter `id`, a positive whole number. No body.

**200 OK**: the cancelled booking and the session's updated counts.
```json
{ "booking": { "id": 2, "sessionId": "S1", "alias": "owl02", "status": "cancelled", "createdAt": "…", "cancelledAt": "…" },
  "session": { "id": "S1", "title": "Algebra", "start": "Mon 16:00", "capacity": 3, "booked": 2, "remaining": 1, "full": false } }
```

| Status | `error` | When | `message` |
|---|---|---|---|
| 400 | `invalid_booking_id` | id is not a positive whole number | `Booking id must be a positive whole number.` |
| 404 | `booking_not_found` | no booking has that id | `No booking with id 99999.` |
| 409 | `already_cancelled` | the booking was already cancelled | `Booking 2 is already cancelled.` |

---

## Try it with curl

These work in Git Bash, macOS and Linux. In Windows PowerShell, type `curl.exe` instead of `curl`.

```bash
curl -i http://localhost:3000/health
curl -i http://localhost:3000/sessions
curl -i http://localhost:3000/sessions/S1
curl -i -X POST http://localhost:3000/bookings -H "Content-Type: application/json" -d '{"sessionId":"S1","alias":"owl42"}'
curl -i http://localhost:3000/bookings/1
curl -i -X DELETE http://localhost:3000/bookings/1
```

Real captured responses for every endpoint and every error case are in
[evidence/captured-examples.md](evidence/captured-examples.md).
