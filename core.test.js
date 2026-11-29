'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./core.js');

const offer = (o = {}) => ({ id: 'a', candidate: 'c@x.com', company: 'Acme', role: 'SDE', fixed: 1000, variable: 200,
  status: 'Verified', consent: true, fileHash: 'h1', ...o });
const hr = { role: 'hr', verified: true, email: 'h@acme.com' };

test('sha256 matches known vector', async () => {
  assert.equal(await C.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('ctc sums fixed and variable', () => assert.equal(C.ctc(offer()), 1200));
test('email validation trims and normalizes input', () => {
  assert.equal(C.isValidEmail('  Person@Example.com '), true);
  assert.equal(C.isValidEmail('not-an-email'), false);
});
test('validateOffer accepts valid and rejects bad input', () => {
  assert.deepEqual(C.validateOffer(offer()), []);
  assert.equal(C.validateOffer(offer({ company: ' ', fixed: -1, expires: 'nope' })).length, 3);
  assert.ok(C.validateOffer(offer({ candidate: 'bad email' })).includes('Candidate email is invalid.'));
});
test('offer file MIME types must match their file signatures', () => {
  assert.equal(C.isValidOfferDocument('application/pdf', new TextEncoder().encode('%PDF-1.7')), true);
  assert.equal(C.isValidOfferDocument('image/png', new TextEncoder().encode('%PDF-1.7')), false);
  assert.equal(C.isValidOfferDocument('application/pdf', new TextEncoder().encode('not a PDF')), false);
  assert.equal(C.isValidOfferDocument('image/png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(C.isValidOfferDocument('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0x00])), true);
  assert.equal(C.isValidOfferDocument('image/jpeg', Uint8Array.from([0x89, 0x50, 0x4e])), false);
});
test('duplicate detected by hash and by fingerprint, ignores rejected', () => {
  const list = [offer()];
  assert.ok(C.findDuplicate(list, offer({ id: 'b', company: 'Other', fileHash: 'h1' })));
  assert.ok(C.findDuplicate(list, offer({ id: 'b', company: ' ACME ', fileHash: 'zz' })));
  assert.equal(C.findDuplicate(list, offer({ id: 'b', company: 'Other', fileHash: 'zz' })), null);
  assert.equal(C.findDuplicate([offer({ status: 'Rejected' })], offer({ id: 'b' })), null);
});
test('expiry changes effective status', () => {
  const o = offer({ expires: '2020-01-01' });
  assert.equal(C.effectiveStatus(o, Date.parse('2026-01-01')), 'Expired');
  assert.equal(C.effectiveStatus(offer(), Date.now()), 'Verified');
});
test('compensation visibility is consent-gated', () => {
  assert.equal(C.canViewComp(hr, offer()), true);
  assert.equal(C.canViewComp(hr, offer({ consent: false })), false);
  assert.equal(C.canViewComp(hr, offer({ status: 'Pending Verification' })), false);
  assert.equal(C.canViewComp({ ...hr, verified: false }, offer()), false);
  assert.equal(C.canViewComp({ role: 'candidate', email: 'c@x.com' }, offer({ consent: false })), true);
  assert.equal(C.canViewComp({ role: 'candidate', email: 'z@x.com' }, offer()), false);
  assert.equal(C.canViewComp(null, offer()), false);
});
test('audit chain verifies and detects tampering', async () => {
  const log = [];
  log.push(await C.appendAudit(log, 'UPLOAD', 'c', 'o1'));
  log.push(await C.appendAudit(log, 'VERIFY', 'h', 'o1'));
  assert.equal(await C.verifyChain(log), true);
  log[0].actor = 'evil';
  assert.equal(await C.verifyChain(log), false);
});
test('stats aggregates verified offers only', () => {
  const rows = C.stats([offer(), offer({ id: 'b', fixed: 2000, variable: 0 }), offer({ id: 'c', status: 'Rejected' })]);
  assert.deepEqual(rows, [{ company: 'Acme', role: 'SDE', count: 2, min: 1200, max: 2000, avg: 1600 }]);
});
test('mergeStats combines database groups with normalized company and role names', () => {
  assert.deepEqual(C.mergeStats([
    { company: 'Acme', role: 'SDE', count: 2, total: 3200, min: 1200, max: 2000 },
    { company: ' acme ', role: 'sde', count: 1, total: 800, min: 800, max: 800 },
  ]), [{ company: 'Acme', role: 'SDE', count: 3, min: 800, max: 2000, avg: 1333 }]);
});
test('offer insights compare ctc and flag high variable pay', () => {
  const result = C.offerInsights(
    offer({ fixed: 800, variable: 400, expires: '2026-12-10' }),
    [{ company: 'Acme', role: 'SDE', count: 2, min: 1200, max: 2000, avg: 1600 }],
    Date.parse('2026-12-01'));
  assert.equal(result.ctc, 1200);
  assert.equal(result.benchmark.avg, 1600);
  assert.match(result.insights[0], /25% below/);
  assert.match(result.insights[1], /33%.*variable pay/);
  assert.match(result.insights[2], /expires in 9 days/);
});
test('blacklist honours lifted state', () => {
  assert.equal(C.isBlacklisted([{ email: 'a', state: 'Active' }], 'a'), true);
  assert.equal(C.isBlacklisted([{ email: 'a', state: 'Lifted' }], 'a'), false);
});

test('isChainValid accepts an intact chain and detects tampering with any injected hasher', () => {
  const { createHash } = require('node:crypto');
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const entries = [];
  let prev = C.AUDIT_GENESIS;
  for (const [action, ref] of [['A', '1'], ['B', '2']]) {
    const at = '2026-01-01T00:00:00.000Z';
    const entry = { action, actor: 'x', ref, at, prev, hash: hash(C.auditPayload(prev, action, 'x', ref, at)) };
    entries.push(entry);
    prev = entry.hash;
  }
  assert.equal(C.isChainValid(entries, hash), true);
  assert.equal(C.isChainValid([entries[0], { ...entries[1], ref: 'tampered' }], hash), false);
  assert.equal(C.isChainValid([], hash), true);
});
