'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApplication, listen, sessionCookie, send, createAdmin } = require('./support.js');

test('one-time setup token bootstraps admin and protected mutations require CSRF', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());

  const session = await send(base, '/api/session');
  assert.equal(session.data.setupRequired, true);
  assert.equal(Object.hasOwn(session.data, 'setupToken'), false);

  const invalidSetup = await send(base, '/api/setup', {
    method: 'POST',
    body: { setupToken: 'wrong-token', name: 'Test Admin', email: 'admin@example.test', password: 'TestAdmin!Password2026' },
  });
  assert.equal(invalidSetup.response.status, 403);

  const created = await createAdmin(base);
  assert.equal(created.response.status, 201);
  assert.equal(created.data.user.role, 'admin');
  assert.match(created.data.csrfToken, /^[a-f0-9]{64}$/);
  assert.match(created.response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(created.response.headers.get('set-cookie'), /SameSite=Lax/);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
  assert.match(app.database.prepare('SELECT password_hash FROM users').get().password_hash, /^pbkdf2-sha256\$600000\$/);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 1);

  const afterSetup = await send(base, '/api/session');
  assert.equal(afterSetup.data.setupRequired, false);
  assert.equal(Object.hasOwn(afterSetup.data, 'setupToken'), false);
  const publicAdminRegistration = await send(base, '/api/register', {
    method: 'POST',
    body: { name: 'Another Admin', email: 'another-admin@example.test', password: 'TestAdmin!Password2026', role: 'admin' },
  });
  assert.equal(publicAdminRegistration.response.status, 400);
  assert.equal(app.database.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count, 1);

  const rejectedLogout = await send(base, '/api/logout', { method: 'POST', body: {}, cookie: created.cookie });
  assert.equal(rejectedLogout.response.status, 403);
  const logout = await send(base, '/api/logout', {
    method: 'POST', body: {}, cookie: created.cookie, csrf: created.data.csrfToken,
  });
  assert.equal(logout.response.status, 200);
  const afterLogout = await send(base, '/api/session', { cookie: created.cookie });
  assert.equal(afterLogout.data.user, null);
});

test('concurrent initial setup requests cannot create more than one administrator', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());

  const results = await Promise.all([createAdmin(base), createAdmin(base)]);
  assert.equal(results.filter((result) => result.response.status === 201).length, 1);
  assert.equal(results.every((result) => [201, 403, 409].includes(result.response.status)), true);
  assert.equal(app.database.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count, 1);
});

test('idle timeout expires a session on the next protected request', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  const app = createApplication({
    dbPath: ':memory:',
    bootstrapToken: 'setup-token-123',
    clock: () => now,
    idleSessionMs: 1000,
    absoluteSessionMs: 5000,
  });
  const base = await listen(app);
  t.after(() => app.close());
  const created = await createAdmin(base);
  assert.equal(created.response.status, 201);

  now += 1001;
  const expired = await send(base, '/api/offers', { cookie: created.cookie });
  assert.equal(expired.response.status, 401);
  assert.match(expired.response.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 0);
});

test('idle activity cannot extend the absolute session lifetime', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  const app = createApplication({
    dbPath: ':memory:',
    bootstrapToken: 'setup-token-123',
    clock: () => now,
    idleSessionMs: 1000,
    absoluteSessionMs: 2500,
  });
  const base = await listen(app);
  t.after(() => app.close());
  const created = await createAdmin(base);

  now += 900;
  assert.equal((await send(base, '/api/offers', { cookie: created.cookie })).response.status, 200);
  now += 900;
  assert.equal((await send(base, '/api/offers', { cookie: created.cookie })).response.status, 200);
  now += 700;
  const expired = await send(base, '/api/session', { cookie: created.cookie });
  assert.equal(expired.data.user, null);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 0);
});

test('server validates file contents, role, and duplicate offers before storing', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());
  const admin = await createAdmin(base);
  assert.equal(admin.response.status, 201);

  const candidateResponse = await send(base, '/api/register', {
    method: 'POST',
    body: { name: 'Candidate', email: 'candidate@example.test', password: 'Candidate!Password2026', role: 'candidate' },
  });
  assert.equal(candidateResponse.response.status, 201);
  const candidateCookie = sessionCookie(candidateResponse.response);
  const candidateCsrf = candidateResponse.data.csrfToken;
  const payload = {
    company: 'Acme',
    role: 'Engineer',
    fixed: 100000,
    variable: 20000,
    document: { mimeType: 'application/pdf', base64: Buffer.from('not a PDF').toString('base64') },
  };
  const spoofedFile = await send(base, '/api/offers', {
    method: 'POST', body: payload, cookie: candidateCookie, csrf: candidateCsrf,
  });
  assert.equal(spoofedFile.response.status, 400);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM offers').get().count, 0);

  const validPayload = {
    ...payload,
    document: { mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.7').toString('base64') },
  };
  const invalidCompensation = await send(base, '/api/offers', {
    method: 'POST',
    body: { ...validPayload, fixed: 1000000001 },
    cookie: candidateCookie,
    csrf: candidateCsrf,
  });
  assert.equal(invalidCompensation.response.status, 400);
  const invalidDate = await send(base, '/api/offers', {
    method: 'POST',
    body: { ...validPayload, expires: '2026-02-31' },
    cookie: candidateCookie,
    csrf: candidateCsrf,
  });
  assert.equal(invalidDate.response.status, 400);

  const submissions = await Promise.all([1, 2].map(() => send(base, '/api/offers', {
    method: 'POST', body: validPayload, cookie: candidateCookie, csrf: candidateCsrf,
  })));
  assert.equal(submissions.filter((result) => result.response.status === 201).length, 1);
  assert.equal(submissions.filter((result) => result.response.status === 409).length, 1);
  assert.equal(app.database.prepare('SELECT COUNT(*) AS count FROM offers').get().count, 1);
  assert.ok(app.database.prepare('SELECT file_hash FROM offers').get().file_hash);

  const duplicate = await send(base, '/api/offers', {
    method: 'POST', body: validPayload, cookie: candidateCookie, csrf: candidateCsrf,
  });
  assert.equal(duplicate.response.status, 409);

  const forbiddenAdminRead = await send(base, '/api/admin/organizations', { cookie: candidateCookie });
  assert.equal(forbiddenAdminRead.response.status, 403);
});

test('verified HR can only see compensation after candidate consent', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());
  const admin = await createAdmin(base);
  const hr = await send(base, '/api/register', {
    method: 'POST',
    body: { name: 'Acme HR', email: 'hr@example.test', password: 'TestHR!Password2026', role: 'hr', company: 'Acme' },
  });
  const candidate = await send(base, '/api/register', {
    method: 'POST',
    body: { name: 'Candidate', email: 'candidate@example.test', password: 'Candidate!Password2026', role: 'candidate' },
  });
  const hrCookie = sessionCookie(hr.response);
  const candidateCookie = sessionCookie(candidate.response);
  const offerResponse = await send(base, '/api/offers', {
    method: 'POST',
    cookie: candidateCookie,
    csrf: candidate.data.csrfToken,
    body: {
      company: 'Acme',
      role: 'Engineer',
      fixed: 100000,
      variable: 20000,
      document: { mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.7').toString('base64') },
    },
  });
  assert.equal(offerResponse.response.status, 201);

  const hrId = hr.data.user.id;
  const verified = await send(base, `/api/admin/organizations/${hrId}/verify`, {
    method: 'POST', body: {}, cookie: admin.cookie, csrf: admin.data.csrfToken,
  });
  assert.equal(verified.response.status, 200);
  const decisions = await Promise.all([1, 2].map(() => send(base, `/api/offers/${offerResponse.data.id}/decision`, {
    method: 'POST', body: { decision: 'verify' }, cookie: hrCookie, csrf: hr.data.csrfToken,
  })));
  assert.equal(decisions.filter((result) => result.response.status === 200).length, 1);
  assert.equal(decisions.filter((result) => result.response.status === 409).length, 1);

  const lookupUrl = '/api/offers/lookup';
  const lookup = { method: 'POST', body: { email: 'candidate@example.test' }, cookie: hrCookie, csrf: hr.data.csrfToken };
  const hidden = await send(base, lookupUrl, lookup);
  assert.equal(hidden.data.offers[0].compensationHidden, true);
  assert.equal(hidden.data.offers[0].ctc, null);

  const consent = await send(base, `/api/offers/${offerResponse.data.id}/consent`, {
    method: 'POST', body: { consent: true }, cookie: candidateCookie, csrf: candidate.data.csrfToken,
  });
  assert.equal(consent.response.status, 200);
  const visible = await send(base, lookupUrl, lookup);
  assert.equal(visible.data.offers[0].compensationHidden, false);
  assert.equal(visible.data.offers[0].ctc, 120000);

  const crossRoleDecision = await send(base, `/api/offers/${offerResponse.data.id}/decision`, {
    method: 'POST', body: { decision: 'reject' }, cookie: candidateCookie, csrf: candidate.data.csrfToken,
  });
  assert.equal(crossRoleDecision.response.status, 403);
});

test('login is throttled and state changes reject a foreign origin', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123', clock: () => now });
  const base = await listen(app);
  t.after(() => app.close());
  const admin = await createAdmin(base);

  const foreignOrigin = await send(base, '/api/logout', {
    method: 'POST',
    body: {},
    cookie: admin.cookie,
    csrf: admin.data.csrfToken,
    origin: 'https://attacker.example',
  });
  assert.equal(foreignOrigin.response.status, 403);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalid = await send(base, '/api/login', {
      method: 'POST',
      body: { email: 'admin@example.test', password: 'WrongPassword!2026' },
    });
    assert.equal(invalid.response.status, 401);
  }
  const throttled = await send(base, '/api/login', {
    method: 'POST',
    body: { email: 'admin@example.test', password: 'TestAdmin!Password2026' },
  });
  assert.equal(throttled.response.status, 429);

  now += 15 * 60 * 1000;
  const afterWindow = await send(base, '/api/login', {
    method: 'POST',
    body: { email: 'admin@example.test', password: 'TestAdmin!Password2026' },
  });
  assert.equal(afterWindow.response.status, 200);
});

test('SQLite records survive an application restart', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'offertrust-test-'));
  const dbPath = path.join(directory, 'offertrust.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    fs.rmdirSync(directory);
  });

  const first = createApplication({ dbPath, bootstrapToken: 'setup-token-123' });
  const firstBase = await listen(first);
  const created = await createAdmin(firstBase);
  assert.equal(created.response.status, 201);
  await first.close();

  const second = createApplication({ dbPath });
  assert.equal(second.getBootstrapToken(), null);
  assert.equal(second.database.prepare('SELECT email FROM users WHERE role = ?').get('admin').email, 'admin@example.test');
  await second.close();
});

test('session reads are one query and the idle expiry is only rewritten when stale', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  const app = createApplication({
    dbPath: ':memory:', bootstrapToken: 'setup-token-123', clock: () => now,
    idleSessionMs: 100000, absoluteSessionMs: 1000000,
  });
  const base = await listen(app);
  t.after(() => app.close());
  const created = await createAdmin(base);
  const expiry = () => app.database.prepare('SELECT expires_at FROM sessions').get().expires_at;
  const initial = expiry();

  now += 100; // well inside the touch interval: no write
  assert.equal((await send(base, '/api/offers', { cookie: created.cookie })).response.status, 200);
  assert.equal(expiry(), initial);

  now += 20000; // past a tenth of the idle timeout: the idle expiry moves forward
  assert.equal((await send(base, '/api/offers', { cookie: created.cookie })).response.status, 200);
  assert.equal(expiry(), now + 100000);
});

test('static files are served with an ETag and revalidate with 304', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());

  const first = await fetch(`${base}/styles.css`);
  const etag = first.headers.get('etag');
  assert.equal(first.status, 200);
  assert.match(etag, /^W\/"[a-f0-9]+-[a-f0-9]+"$/);
  assert.match(await first.text(), /:root/);

  const again = await fetch(`${base}/styles.css`, { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), '');

  assert.equal((await fetch(`${base}/js`)).status, 404, 'directories are not served');
  assert.equal((await fetch(`${base}/missing.css`)).status, 404);
});

test('static files are gzip-compressed on request and plain otherwise', async (t) => {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123' });
  const base = await listen(app);
  t.after(() => app.close());
  const { gunzipSync } = require('node:zlib');

  const zipped = await fetch(`${base}/styles.css`, { headers: { 'Accept-Encoding': 'gzip' } });
  const plain = await fetch(`${base}/styles.css`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  const plainText = await plain.text();
  const rawZipped = await new Promise((resolve, reject) => {
    require('node:http').get(`${base}/styles.css`, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  assert.equal(zipped.status, 200);
  assert.equal(rawZipped.res.headers['content-encoding'], 'gzip');
  assert.equal(rawZipped.res.headers.vary, 'Accept-Encoding');
  assert.equal(gunzipSync(rawZipped.body).toString('utf8'), plainText);
  assert.ok(rawZipped.body.length < plainText.length);
});

test('dashboard aggregates are cached until a write commits or the TTL passes', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123', clock: () => now });
  const base = await listen(app);
  t.after(() => app.close());
  await createAdmin(base);

  const insertVerified = (id, role, fixed, company = 'acme', expires = '') => app.database.prepare(
    `INSERT INTO offers (id, candidate_email, company, role, fixed, variable, expires, file_hash, status,
      progress, consent, issued_by_email, created_at)
     VALUES (?, 'c@x.com', ?, ?, ?, 0, ?, '', 'Verified', 'Offered', 0, 'hr@acme.com', 1)`)
    .run(id, company, role, fixed, expires);
  const stats = async () => (await send(base, '/api/dashboard')).data.stats;

  insertVerified('a'.repeat(32), 'SDE', 100);
  insertVerified('b'.repeat(32), 'sde', 200, ' ACME  ');
  insertVerified('c'.repeat(32), 'SDE', 999, 'acme', '2025-12-31');
  assert.deepEqual(await stats(), [{ company: 'acme', role: 'SDE', count: 2, min: 100, max: 200, avg: 150 }]);

  insertVerified('d'.repeat(32), 'QA', 50); // written behind the app's back, so the cache still holds
  assert.equal((await stats()).length, 1, 'served from cache');

  const login = await send(base, '/api/login', {
    method: 'POST', body: { email: 'admin@example.test', password: 'TestAdmin!Password2026' },
  });
  assert.equal(login.response.status, 200); // committed transaction bumps the data version
  assert.equal((await stats()).length, 2, 'a committed write invalidates the cache');

  insertVerified('e'.repeat(32), 'PM', 10);
  assert.equal((await stats()).length, 2, 'cached again');
  now += 31 * 1000;
  assert.equal((await stats()).length, 3, 'recomputed once the TTL has passed');
});
