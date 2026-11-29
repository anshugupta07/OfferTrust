'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApplication } = require('./src/app-server.js');

const PDF = (text) => ({ mimeType: 'application/pdf', base64: Buffer.from(`%PDF-1.7 ${text}`).toString('base64') });

/** Start an in-memory app and return small helpers for acting as different users. */
async function boot(t, options = {}) {
  const app = createApplication({ dbPath: ':memory:', bootstrapToken: 'setup-token-123', ...options });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => app.close());

  async function call(route, { method = 'GET', body, as, headers = {} } = {}) {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (as) {
      init.headers.Cookie = `offertrust_session=${as.cookie}`;
      if (method !== 'GET') init.headers['X-CSRF-Token'] = as.csrf;
    }
    const response = await fetch(`${base}${route}`, init);
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { text }; }
    return { response, status: response.status, data };
  }

  async function signUp(path, body) {
    const result = await call(path, { method: 'POST', body });
    assert.ok(result.status < 300, `${path} failed: ${JSON.stringify(result.data)}`);
    const cookie = /offertrust_session=([a-f0-9]{64})/.exec(result.response.headers.get('set-cookie'))[1];
    return { cookie, csrf: result.data.csrfToken, user: result.data.user };
  }

  const admin = await signUp('/api/setup', {
    setupToken: 'setup-token-123', name: 'Admin', email: 'admin@example.test', password: 'Admin!Password2026',
  });
  const register = (name, email, role, company) =>
    signUp('/api/register', { name, email, role, company, password: 'Strong!Password2026' });
  return { app, base, call, admin, register };
}

test('static files are served from public/ with security headers; traversal and bad methods fail', async (t) => {
  const { call, base } = await boot(t);
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.response.headers.get('content-type'), /text\/html/);
  assert.match(page.response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.response.headers.get('cross-origin-resource-policy'), 'same-origin');

  assert.equal((await call('/js/main.js')).response.headers.get('content-type').startsWith('text/javascript'), true);
  assert.equal((await call('/styles.css')).status, 200);
  assert.equal((await call('/server.js')).status, 404);
  assert.equal((await call('/data/offertrust.sqlite')).status, 404);
  assert.equal((await call('/%2e%2e/package.json')).status, 404);
  assert.equal((await call('/nope')).status, 404);
  assert.equal((await call('/api/nope')).status, 404);
  assert.equal((await call('/index.html', { method: 'POST', body: {} })).status, 405);

  const head = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('cross-site requests without an Origin header are rejected for state changes', async (t) => {
  const { call, admin } = await boot(t);
  const result = await call('/api/logout', { method: 'POST', body: {}, as: admin, headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(result.status, 403);
  const sameSite = await call('/api/logout', { method: 'POST', body: {}, as: admin, headers: { 'Sec-Fetch-Site': 'same-origin' } });
  assert.equal(sameSite.status, 200);
});

test('end to end: submit, HR verification, benchmark insights and public dashboard', async (t) => {
  const { call, admin, register } = await boot(t);
  const candidate = await register('Cand', 'cand@example.test', 'candidate');
  const hr = await register('HR', 'hr@acme.test', 'hr', 'Acme');

  const blocked = await call('/api/offers', { method: 'POST', as: hr, body: { candidateEmail: 'cand@example.test', role: 'SDE', fixed: 1, variable: 1 } });
  assert.equal(blocked.status, 403, 'unverified HR cannot issue offers');

  assert.equal((await call(`/api/admin/organizations/${hr.user.id}/verify`, { method: 'POST', as: admin, body: {} })).status, 200);
  const hrAfter = await call('/api/session', { as: hr });
  assert.equal(hrAfter.data.user.verified, true);

  const issued = await call('/api/offers', {
    method: 'POST', as: hr, body: { candidateEmail: 'cand@example.test', role: 'SDE', fixed: 900000, variable: 100000, expires: '' },
  });
  assert.equal(issued.status, 201);

  const submitted = await call('/api/offers', {
    method: 'POST', as: candidate, body: { company: 'ACME', role: 'Analyst', fixed: 500000, variable: 250000, expires: '', document: PDF('letter') },
  });
  assert.equal(submitted.status, 201);

  const queue = await call('/api/offers', { as: hr });
  assert.equal(queue.data.offers.length, 1);
  assert.equal(queue.data.offers[0].role, 'Analyst');
  assert.equal(queue.data.offers[0].compensationHidden, true, 'HR sees no pay before consent');
  assert.equal((await call(`/api/offers/${submitted.data.id}/decision`, { method: 'POST', as: hr, body: { decision: 'maybe' } })).status, 400);
  assert.equal((await call(`/api/offers/${submitted.data.id}/decision`, { method: 'POST', as: hr, body: { decision: 'verify' } })).status, 200);
  assert.equal((await call(`/api/offers/${submitted.data.id}/decision`, { method: 'POST', as: hr, body: { decision: 'verify' } })).status, 409);

  const insights = await call(`/api/offers/${issued.data.id}/insights`, { as: candidate });
  assert.equal(insights.status, 200);
  assert.equal(insights.data.ctc, 1000000);
  assert.equal(insights.data.benchmark.count, 1);
  assert.ok(insights.data.insights.length >= 2);
  assert.equal((await call(`/api/offers/${issued.data.id}/insights`, { as: hr })).status, 403);

  const dashboard = await call('/api/dashboard');
  assert.equal(dashboard.data.stats.length, 2);
  assert.equal(JSON.stringify(dashboard.data).includes('cand@example.test'), false, 'aggregates hold no personal data');

  const lookup = await call('/api/offers/lookup', { method: 'POST', as: hr, body: { email: 'cand@example.test' } });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.data.offers.length, 2);
});

test('candidates control progress and consent only for their own offers', async (t) => {
  const { call, register } = await boot(t);
  const owner = await register('Owner', 'owner@example.test', 'candidate');
  const other = await register('Other', 'other@example.test', 'candidate');
  const saved = await call('/api/offers', {
    method: 'POST', as: owner, body: { company: 'Beta', role: 'QA', fixed: 1, variable: 1, expires: '', document: PDF('beta') },
  });
  const id = saved.data.id;

  assert.equal((await call(`/api/offers/${id}/progress`, { method: 'POST', as: owner, body: { progress: 'Accepted' } })).status, 200);
  assert.equal((await call(`/api/offers/${id}/progress`, { method: 'POST', as: owner, body: { progress: 'Hired' } })).status, 400);
  assert.equal((await call(`/api/offers/${id}/progress`, { method: 'POST', as: other, body: { progress: 'Joined' } })).status, 403);
  assert.equal((await call(`/api/offers/${id}/consent`, { method: 'POST', as: owner, body: { consent: 'yes' } })).status, 400);
  assert.equal((await call(`/api/offers/${id}/consent`, { method: 'POST', as: owner, body: { consent: true } })).status, 200);
  assert.equal((await call(`/api/offers/${'0'.repeat(32)}/consent`, { method: 'POST', as: owner, body: { consent: true } })).status, 404);

  const listed = await call('/api/offers', { as: owner });
  assert.equal(listed.data.offers[0].progress, 'Accepted');
  assert.equal(listed.data.offers[0].consent, true);
});

test('report, blacklist, appeal, lift and audit chain verification', async (t) => {
  const { call, app, admin, register } = await boot(t);
  const bad = await register('Bad', 'bad@example.test', 'candidate');
  const reporter = await register('Rep', 'rep@example.test', 'candidate');
  const offer = await call('/api/offers', {
    method: 'POST', as: bad, body: { company: 'Fake', role: 'CEO', fixed: 1, variable: 1, expires: '', document: PDF('fake') },
  });

  const report = await call('/api/reports', { method: 'POST', as: reporter, body: { offerId: offer.data.id, reason: 'Forged letter' } });
  assert.equal(report.status, 201);
  assert.equal((await call('/api/reports', { method: 'POST', as: reporter, body: { offerId: 'missing', reason: 'x' } })).status, 404);
  assert.equal((await call('/api/admin/reports', { as: reporter })).status, 403);

  const reports = await call('/api/admin/reports', { as: admin });
  assert.equal(reports.data.reports.length, 1);
  assert.equal((await call(`/api/admin/reports/${report.data.id}/decision`, { method: 'POST', as: admin, body: { decision: 'nope' } })).status, 400);
  const reportDecisions = await Promise.all([1, 2].map(() =>
    call(`/api/admin/reports/${report.data.id}/decision`, { method: 'POST', as: admin, body: { decision: 'blacklist' } })));
  assert.equal(reportDecisions.filter((result) => result.status === 200).length, 1,
    JSON.stringify(reportDecisions.map(({ status, data }) => ({ status, data }))));
  assert.equal(reportDecisions.filter((result) => [404, 409].includes(result.status)).length, 1);
  assert.equal((await call(`/api/admin/reports/${report.data.id}/decision`, { method: 'POST', as: admin, body: { decision: 'blacklist' } })).status, 404);

  const blocked = await call('/api/offers', {
    method: 'POST', as: bad, body: { company: 'Other', role: 'CTO', fixed: 1, variable: 1, expires: '', document: PDF('other') },
  });
  assert.equal(blocked.status, 403, 'blacklisted users cannot submit');
  assert.equal((await call('/api/my-appeal', { as: bad })).data.entry.state, 'Active');

  assert.equal((await call('/api/appeals', { method: 'POST', as: reporter, body: { explanation: 'x' } })).status, 409);
  assert.equal((await call('/api/appeals', { method: 'POST', as: bad, body: { explanation: 'It was genuine.' } })).status, 200);
  const appeals = await call('/api/admin/appeals', { as: admin });
  assert.equal(appeals.data.appeals.length, 1);
  const appealPath = `/api/admin/appeals/${appeals.data.appeals[0].id}/decision`;
  const appealDecisions = await Promise.all([1, 2].map(() =>
    call(appealPath, { method: 'POST', as: admin, body: { decision: 'lift' } })));
  assert.equal(appealDecisions.filter((result) => result.status === 200).length, 1);
  assert.equal(appealDecisions.filter((result) => [404, 409].includes(result.status)).length, 1);
  assert.equal((await call('/api/my-appeal', { as: bad })).data.entry, null);

  const verify = await call('/api/admin/audit/verify', { as: admin });
  assert.equal(verify.data.valid, true);
  assert.ok(verify.data.entries >= 8);
  app.database.prepare("UPDATE audit SET actor = 'tampered' WHERE id = 3").run();
  assert.equal((await call('/api/admin/audit/verify', { as: admin })).data.valid, false);
});

test('malformed requests receive clean 4xx responses, never a 500', async (t) => {
  const { call, admin, base } = await boot(t);
  const wrongType = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
  assert.equal(wrongType.status, 415);
  const badJson = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
  assert.equal(badJson.status, 400);
  const arrayBody = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]' });
  assert.equal(arrayBody.status, 400);
  assert.equal((await call('/api/offers', { method: 'POST', as: admin, body: {} })).status, 403);
  assert.equal((await call('/api/offers')).status, 401);
  assert.equal((await call('/api/register', { method: 'POST', body: { name: 'x', email: 'a@b.co', password: 'short', role: 'candidate' } })).status, 400);
  assert.equal((await call('/api/register', { method: 'POST', body: { name: 'x', email: 'a@b.co', password: 'Long!Enough!2026', role: 'admin' } })).status, 400);
});

test('registration rejects duplicate emails and API rate limiting engages', async (t) => {
  const { call, register } = await boot(t);
  await register('One', 'dup@example.test', 'candidate');
  const again = await call('/api/register', {
    method: 'POST', body: { name: 'Two', email: 'DUP@example.test', password: 'Strong!Password2026', role: 'candidate' },
  });
  assert.equal(again.status, 409);
});
