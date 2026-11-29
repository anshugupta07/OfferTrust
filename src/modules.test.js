'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { HttpError } = require('./errors');
const { createRateLimiter } = require('./rate-limiter');
const { createRouter } = require('./router');
const { hashPassword, verifyPassword } = require('./passwords');
const { resolveStaticPath } = require('./http');
const V = require('./validators');
const { MAX_TRACKED_CLIENTS } = require('./config');

test('password hashes are salted, verifiable and reject malformed input', async () => {
  const first = await hashPassword('correct horse battery staple');
  const second = await hashPassword('correct horse battery staple');
  assert.match(first, /^pbkdf2-sha256\$600000\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('correct horse battery staple', first), true);
  assert.equal(await verifyPassword('incorrect password', first), false);
  assert.equal(await verifyPassword('anything', 'pbkdf2-sha256$999999999$00$00'), false);
  assert.equal(await verifyPassword('anything', null), false);
});

test('rate limiter enforces the window and resets after it', () => {
  let now = 0;
  const limiter = createRateLimiter({ clock: () => now, max: 2, windowMs: 1000 });
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), true);
  assert.equal(limiter.take('a'), false);
  assert.equal(limiter.take('b'), true, 'keys are independent');
  now += 1000;
  assert.equal(limiter.take('a'), true, 'window expired');
  limiter.fail('c');
  limiter.fail('c');
  assert.equal(limiter.isAllowed('c'), false);
  limiter.reset('c');
  assert.equal(limiter.isAllowed('c'), true);
});

test('rate limiter caps tracked clients without evicting live windows', () => {
  let now = 0;
  const limiter = createRateLimiter({ clock: () => now, max: 1, windowMs: 1000 });
  for (let i = 0; i < MAX_TRACKED_CLIENTS; i += 1) {
    assert.equal(limiter.take(`client-${i}`), true);
  }
  assert.equal(limiter.isAllowed('overflow'), false);
  assert.equal(limiter.take('overflow'), false);
  now += 1000;
  assert.equal(limiter.take('overflow'), true);
});

test('router matches exact paths and captures regexp groups by method', () => {
  const router = createRouter();
  const exact = () => 'exact';
  const dynamic = () => 'dynamic';
  router.get('/api/ping', exact);
  router.post(/^\/api\/items\/([a-f0-9]{4})$/, dynamic);
  assert.equal(router.match('GET', '/api/ping').handler, exact);
  assert.equal(router.match('POST', '/api/ping'), null);
  assert.deepEqual(router.match('POST', '/api/items/abcd').params, ['abcd']);
  assert.equal(router.match('POST', '/api/items/xyz'), null);
});

test('validators normalise good input and reject bad input with HttpError', () => {
  assert.equal(V.validateEmail('  Person@Example.COM '), 'person@example.com');
  assert.throws(() => V.validateEmail('nope'), HttpError);
  assert.throws(() => V.validatePassword('short'), /between 12 and 128/);
  assert.equal(V.validateExpiry(''), '');
  assert.equal(V.validateExpiry('2030-02-28'), '2030-02-28');
  assert.throws(() => V.validateExpiry('2030-02-31'), /invalid/);
  assert.throws(() => V.validateExpiry('tomorrow'), /invalid/);
  assert.equal(V.validateChoice('a', ['a', 'b'], 'x'), 'a');
  assert.throws(() => V.validateChoice('c', ['a', 'b'], 'bad choice'), /bad choice/);
  assert.equal(V.isRecord([]), false);
  assert.equal(V.isRecord({}), true);
});

test('offer input is bound to the signed-in user and validates pay', () => {
  const candidate = { role: 'candidate', email: 'me@x.com', company: '' };
  const body = { company: '  Acme   Corp ', role: ' SDE ', fixed: 10, variable: 5, expires: '' };
  const offer = V.validateOfferInput({ ...body, candidateEmail: 'someone-else@x.com' }, candidate, 'hash');
  assert.equal(offer.candidate, 'me@x.com', 'candidates cannot submit for someone else');
  assert.equal(offer.company, 'acme corp');
  const hr = { role: 'hr', email: 'hr@acme.com', company: 'acme corp' };
  assert.equal(V.validateOfferInput({ ...body, company: 'Other', candidateEmail: 'c@x.com' }, hr, '').company, 'acme corp');
  assert.throws(() => V.validateOfferInput({ ...body, fixed: '10' }, candidate, ''), /fixed pay/);
  assert.throws(() => V.validateOfferInput({ ...body, variable: -1 }, candidate, ''), /variable pay/);
});

test('documents must be valid base64 with a matching signature', () => {
  const pdf = Buffer.from('%PDF-1.7 test').toString('base64');
  assert.equal(V.parseDocument({ document: { base64: pdf, mimeType: 'application/pdf' } }, true).bytes.length, 13);
  assert.equal(V.parseDocument({}, false), null);
  assert.throws(() => V.parseDocument({}, true), /Attach/);
  assert.throws(() => V.parseDocument({ document: { base64: pdf, mimeType: 'image/png' } }, true), /not a valid/);
  assert.throws(() => V.parseDocument({ document: { base64: '***', mimeType: 'application/pdf' } }, true), /up to 2 MB/);
});

test('static paths cannot escape public/ or reach dotfiles', () => {
  assert.match(resolveStaticPath('/'), /public[\\/]index\.html$/);
  assert.match(resolveStaticPath('/js/main.js'), /public[\\/]js[\\/]main\.js$/);
  for (const bad of ['/../server.js', '/..%2fserver.js', '/%2e%2e/package.json', '/.env', '/js/../../core.js', '/index.html%00.png', '/%zz']) {
    assert.equal(resolveStaticPath(bad), null, bad);
  }
  assert.equal(resolveStaticPath('/data/offertrust.sqlite'), null);
});
