'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createClient } = require('@libsql/client');
const { MAX_PAY } = require('./config');
const { asyncStatement } = require('./db-adapter');

const LOCAL_PRAGMAS = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA trusted_schema = OFF;
  PRAGMA secure_delete = ON;
`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'candidate', 'hr')),
    company TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS offers (
    id TEXT PRIMARY KEY,
    candidate_email TEXT NOT NULL,
    company TEXT NOT NULL,
    role TEXT NOT NULL,
    fixed REAL NOT NULL CHECK (fixed >= 0 AND fixed <= ${MAX_PAY}),
    variable REAL NOT NULL CHECK (variable >= 0 AND variable <= ${MAX_PAY}),
    expires TEXT NOT NULL DEFAULT '',
    file_hash TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Verified', 'Pending Verification', 'Rejected')),
    progress TEXT NOT NULL CHECK (progress IN ('Offered', 'Accepted', 'Declined', 'Withdrawn', 'Joined')),
    consent INTEGER NOT NULL DEFAULT 0 CHECK (consent IN (0, 1)),
    issued_by_email TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS offers_candidate_idx ON offers(candidate_email);
  CREATE INDEX IF NOT EXISTS offers_company_status_idx ON offers(company, status);
  CREATE INDEX IF NOT EXISTS offers_file_hash_idx ON offers(file_hash);
  CREATE INDEX IF NOT EXISTS offers_verified_stats_idx
    ON offers(company, role, expires, fixed, variable) WHERE status = 'Verified';

  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    offer_id TEXT NOT NULL REFERENCES offers(id),
    subject_email TEXT NOT NULL,
    reason TEXT NOT NULL,
    reporter_email TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('Open', 'Dismissed', 'Blacklisted')),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reports_state_idx ON reports(state);

  CREATE TABLE IF NOT EXISTS blacklists (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    reason TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('Active', 'Appealed', 'Lifted')),
    appeal TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    ref TEXT NOT NULL,
    at TEXT NOT NULL,
    prev TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    csrf_token TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    absolute_expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at, absolute_expires_at);
`;

function openTursoDatabase(url, authToken) {
  if (!authToken) {
    const error = new Error('TURSO_AUTH_TOKEN must be configured when using Turso.');
    error.code = 'OFFERTRUST_DEPLOYMENT_CONFIG';
    throw error;
  }
  const client = createClient({ url, authToken });
  const prepare = (sql) => asyncStatement(client, sql);
  return {
    prepare,
    exec: (sql) => client.executeMultiple(sql),
    transaction: (mode) => client.transaction(mode),
    close: () => client.close(),
    ready: client.executeMultiple(SCHEMA),
  };
}

/** Open a local SQLite database or the configured remote Turso database. */
function openDatabase(requestedPath) {
  let dbPath = requestedPath;
  if (!dbPath && process.env.TURSO_DATABASE_URL) {
    return openTursoDatabase(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN);
  }
  if (!dbPath && process.env.VERCEL) {
    // Demo fallback: Turso is not configured, so use Vercel's temporary /tmp storage.
    // Data here is NOT persistent and is lost on cold starts/redeploys.
    globalThis.console.warn(
      'OfferTrust: TURSO_DATABASE_URL/TURSO_AUTH_TOKEN not set; using temporary /tmp storage (demo mode, data will not persist).',
    );
    dbPath = path.join(os.tmpdir(), 'offertrust.sqlite');
  }
  const localPath = dbPath || path.join(__dirname, '..', 'data', 'offertrust.sqlite');
  if (localPath !== ':memory:') fs.mkdirSync(path.dirname(localPath), { recursive: true });
  const database = new DatabaseSync(localPath);
  database.exec(LOCAL_PRAGMAS);
  database.exec(SCHEMA);
  return database;
}

module.exports = { openDatabase, openTursoDatabase };
