import express from 'express';
import { resolve } from 'node:path';
import { ROOT } from './db.js';
import { ApiError } from './store.js';

const ALIAS_PATTERN = /^[A-Za-z0-9_-]{2,30}$/;
const startedAt = Date.now();

function validateBookingBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(
      400,
      'invalid_request',
      'Send a JSON object like {"sessionId": "S1", "alias": "owl42"} with Content-Type: application/json.',
    );
  }
  const problems = [];
  const { sessionId, alias } = body;
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    problems.push('sessionId is required and must be a non-empty string.');
  }
  if (typeof alias !== 'string' || alias.trim() === '') {
    problems.push('alias is required and must be a non-empty string.');
  } else if (!ALIAS_PATTERN.test(alias.trim())) {
    problems.push('alias must be 2-30 characters: letters, numbers, "-" or "_" (a fictional alias, not a real name or email).');
  }
  if (problems.length) {
    throw new ApiError(400, 'invalid_request', problems.join(' '), problems);
  }
  return { sessionId: sessionId.trim(), alias: alias.trim() };
}

function parseBookingId(raw) {
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) {
    throw new ApiError(400, 'invalid_booking_id', 'Booking id must be a positive whole number.');
  }
  return Number(raw);
}

export function createApp(store, { publicDir = resolve(ROOT, 'public') } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => {
    try {
      const { sessions } = store.health();
      res.json({
        status: 'ok',
        database: 'ok',
        sessions,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        time: new Date().toISOString(),
      });
    } catch (err) {
      console.error('[health] database check failed:', err);
      res.status(503).json({ status: 'error', database: 'unavailable', message: 'Database check failed.' });
    }
  });

  app.get('/sessions', (req, res) => {
    res.json({ sessions: store.listSessions() });
  });

  app.get('/sessions/:id', (req, res) => {
    res.json(store.getSession(req.params.id));
  });

  app.post('/bookings', (req, res) => {
    const { sessionId, alias } = validateBookingBody(req.body);
    const result = store.book(sessionId, alias);
    res.status(201).location(`/bookings/${result.booking.id}`).json(result);
  });

  app.get('/bookings/:id', (req, res) => {
    res.json(store.getBooking(parseBookingId(req.params.id)));
  });

  app.delete('/bookings/:id', (req, res) => {
    res.json(store.cancel(parseBookingId(req.params.id)));
  });

  app.use(express.static(publicDir));

  app.use((req, res) => {
    res.status(404).json({ error: 'not_found', message: `No route for ${req.method} ${req.path}.` });
  });

  // Every error gets a status code and a readable JSON body, never an empty 500.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) {
      const body = { error: err.code, message: err.message };
      if (err.details) body.details = err.details;
      return res.status(err.status).json(body);
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid_json', message: 'The request body is not valid JSON.' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'payload_too_large', message: 'The request body is larger than 10 KB.' });
    }
    console.error('[error]', err);
    return res.status(500).json({
      error: 'internal_error',
      message: 'Something went wrong on the server. The request was not completed.',
    });
  });

  return app;
}
