// Helpers shared by the tests, the evidence capture and the stress script.
// They start the REAL server as a separate process (node src/index.js) on a
// throwaway database file, so what is tested is what a user runs.
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from '../../src/db.js';

const NODE_FLAGS = ['--disable-warning=ExperimentalWarning'];

export function tempDbPath(name) {
  return resolve(ROOT, 'data', `${name}-${process.pid}-${Date.now()}.db`);
}

export function removeDb(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
}

/** Run the real seed script (npm run reset equivalent) against dbPath. */
export function seed(dbPath, { reset = true } = {}) {
  const r = spawnSync(
    process.execPath,
    [...NODE_FLAGS, resolve(ROOT, 'src', 'seed.js'), ...(reset ? ['--reset'] : [])],
    { env: { ...process.env, STUDYSWAP_DB: dbPath }, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`seed failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

/** Start `node src/index.js` on a free port. Resolves once it logs its URL. */
export function startServer(dbPath) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [...NODE_FLAGS, resolve(ROOT, 'src', 'index.js')], {
      env: { ...process.env, STUDYSWAP_DB: dbPath, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let started = false;
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`server did not start within 10 s:\n${output}`));
    }, 10_000);
    const onData = (chunk) => {
      output += chunk;
      const m = output.match(/listening on (http:\/\/localhost:\d+)/);
      if (m && !started) {
        started = true;
        clearTimeout(timer);
        resolvePromise({
          baseUrl: m[1],
          pid: child.pid,
          output: () => output,
          // Hard stop (like a crash or a killed process), not a graceful shutdown.
          stop: () => new Promise((done) => {
            if (child.exitCode !== null || child.signalCode !== null) return done();
            child.once('exit', () => done());
            child.kill('SIGKILL');
          }),
        });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => {
      if (!started) {
        clearTimeout(timer);
        reject(new Error(`server exited with code ${code} before starting:\n${output}`));
      }
    });
  });
}

/** Make an HTTP request and keep everything needed to show it as evidence. */
export async function call(baseUrl, method, path, body, { rawBody } = {}) {
  const init = { method, headers: {} };
  let sentBody;
  if (rawBody !== undefined) sentBody = rawBody;
  else if (body !== undefined) sentBody = JSON.stringify(body);
  if (sentBody !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = sentBody;
  }
  const res = await fetch(baseUrl + path, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
    text,
    json,
    request: { method, path, headers: init.headers, body: sentBody },
  };
}

/** Run one SQL query straight against the database file, bypassing the API. */
export function sql(dbPath, query, ...params) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    return db.prepare(query).all(...params).map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

/** Run a write straight against the database file. Returns { ok, error }. */
export function sqlWrite(dbPath, statement, ...params) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    db.prepare(statement).run(...params);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    db.close();
  }
}
