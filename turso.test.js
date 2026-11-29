'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createApplication, listen, createAdmin } = require('./support.js');

test('Turso-compatible database executes API transactions and returns rows asynchronously', async (t) => {
  const previous = {
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
    dbPath: process.env.OFFERTRUST_DB,
    adminSetupToken: process.env.ADMIN_SETUP_TOKEN,
    vercel: process.env.VERCEL,
  };
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  process.env.TURSO_AUTH_TOKEN = 'local-test-token';
  delete process.env.OFFERTRUST_DB;
  delete process.env.VERCEL;

  const app = createApplication({ secureCookies: false, bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(async () => {
    await app.close();
    if (previous.url === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previous.url;
    if (previous.token === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = previous.token;
    if (previous.dbPath === undefined) delete process.env.OFFERTRUST_DB;
    else process.env.OFFERTRUST_DB = previous.dbPath;
    if (previous.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous.vercel;
  });

  const created = await createAdmin(base);
  assert.equal(created.response.status, 201);
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS count FROM users').get()).count, 1);
  assert.equal((await app.database.prepare('SELECT COUNT(*) AS count FROM audit').get()).count, 1);
});

test('Vercel Node handler serves real login setup through Turso', async () => {
  const vercelHandler = require('./api/index.js');
  const previous = {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
    dbPath: process.env.OFFERTRUST_DB,
    adminSetupToken: process.env.ADMIN_SETUP_TOKEN,
    appOrigin: process.env.APP_ORIGIN,
  };
  process.env.VERCEL = '1';
  process.env.TURSO_DATABASE_URL = 'file::memory:';
  process.env.TURSO_AUTH_TOKEN = 'local-test-token';
  process.env.ADMIN_SETUP_TOKEN = 'one-time-setup-token';
  process.env.APP_ORIGIN = 'https://offer-trust.vercel.app';
  delete process.env.OFFERTRUST_DB;

  try {
    const request = Readable.from([]);
    request.method = 'GET';
    request.url = '/api/index?__route=%2Fapi%2Fsession';
    request.headers = { host: 'offer-trust.vercel.app' };
    request.socket = { remoteAddress: '127.0.0.1', encrypted: true };
    const response = {
      headers: {},
      headersSent: false,
      statusCode: 200,
      setHeader(name, value) {
        this.headers[name] = value;
      },
      writeHead(status, headers = {}) {
        this.statusCode = status;
        Object.assign(this.headers, headers);
        this.headersSent = true;
      },
      end(body) {
        this.body = body === undefined ? '' : String(body);
      },
      destroy() {
        this.body = '';
      },
    };

    await vercelHandler(request, response);
    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).setupRequired, true);
  } finally {
    if (previous.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous.vercel;
    if (previous.url === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previous.url;
    if (previous.token === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = previous.token;
    if (previous.dbPath === undefined) delete process.env.OFFERTRUST_DB;
    else process.env.OFFERTRUST_DB = previous.dbPath;
    if (previous.adminSetupToken === undefined) delete process.env.ADMIN_SETUP_TOKEN;
    else process.env.ADMIN_SETUP_TOKEN = previous.adminSetupToken;
    if (previous.appOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous.appOrigin;
  }
});

test('Vercel without Turso falls back to temporary demo storage instead of failing', async () => {
  const { openDatabase } = require('./src/schema.js');
  const previous = {
    vercel: process.env.VERCEL,
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.VERCEL = '1';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
  const warn = globalThis.console.warn;
  globalThis.console.warn = () => {};
  let database;
  try {
    database = openDatabase();
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0);
  } finally {
    globalThis.console.warn = warn;
    if (database) database.close();
    if (previous.vercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous.vercel;
    if (previous.url !== undefined) process.env.TURSO_DATABASE_URL = previous.url;
    if (previous.token !== undefined) process.env.TURSO_AUTH_TOKEN = previous.token;
  }
});
