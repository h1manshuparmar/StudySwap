import { openDb } from './db.js';
import { createStore } from './store.js';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const { db, path } = openDb();
const store = createStore(db);
const app = createApp(store);

const server = app.listen(port, () => {
  const actual = server.address().port;
  console.log(`StudySwap listening on http://localhost:${actual}`);
  console.log(`Database file: ${path}`);
  const { sessions } = store.health();
  if (sessions === 0) {
    console.warn('No sessions found. Run "npm run seed" to create S1, S2 and S3.');
  } else {
    console.log(`Sessions in database: ${sessions}`);
  }
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down.`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
