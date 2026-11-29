'use strict';
/** OfferTrust core: pure, DOM-free business rules shared by the server and the tests. */
const STATUS = Object.freeze({ VERIFIED: 'Verified', PENDING: 'Pending Verification', REJECTED: 'Rejected', EXPIRED: 'Expired' });
const PROGRESS = Object.freeze(['Offered', 'Accepted', 'Declined', 'Withdrawn', 'Joined']);
const encoder = new TextEncoder();

/** SHA-256 hex digest of a string or ArrayBuffer. */
async function sha256(data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const isValidEmail = (email) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(norm(email));
const ctc = (o) => (Number(o.fixed) || 0) + (Number(o.variable) || 0);

/** Returns a list of human-readable validation errors (empty when valid). */
function validateOffer(o) {
  const errors = [];
  if (!isValidEmail(o.candidate)) errors.push('Candidate email is invalid.');
  if (!norm(o.company)) errors.push('Company is required.');
  if (!norm(o.role)) errors.push('Role is required.');
  for (const k of ['fixed', 'variable']) {
    const v = Number(o[k]);
    if (!Number.isFinite(v) || v < 0 || v > 1e9) errors.push(`${k} pay must be a number between 0 and 1,000,000,000.`);
  }
  if (o.expires && Number.isNaN(Date.parse(o.expires))) errors.push('Expiry date is invalid.');
  return errors;
}

const FILE_SIGNATURES = Object.freeze({
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
});

/** True when the bytes start with the magic number for the declared MIME type. */
function isValidOfferDocument(mime, data) {
  const signature = FILE_SIGNATURES[mime];
  if (!signature) return false;
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);
}

const fingerprint = (o) => [norm(o.candidate), norm(o.company), norm(o.role)].join('|');

/** Duplicate = identical document hash OR same candidate+company+role. */
function findDuplicate(offers, o) {
  return offers.find((x) => x.id !== o.id && x.status !== STATUS.REJECTED &&
    ((o.fileHash && x.fileHash === o.fileHash) || fingerprint(x) === fingerprint(o))) || null;
}

function isExpired(o, now = Date.now()) {
  return Boolean(o.expires) && Date.parse(o.expires) < now;
}
const effectiveStatus = (o, now) => (o.status === STATUS.VERIFIED && isExpired(o, now) ? STATUS.EXPIRED : o.status);

/** Compensation visibility: owner and admin always; HR only if verified, consented, not expired. */
function canViewComp(viewer, o, now) {
  if (!viewer) return false;
  if (viewer.role === 'admin' || viewer.email === o.candidate) return true;
  return viewer.role === 'hr' && viewer.verified === true && o.consent === true &&
    effectiveStatus(o, now) === STATUS.VERIFIED;
}

const AUDIT_GENESIS = 'GENESIS';

/** The exact string that is hashed for an audit entry (shared by server and tests). */
const auditPayload = (prev, action, actor, ref, at) => [prev, action, actor, ref, at].join('|');

/** Append-only audit entry linked to the previous one by hash (tamper evident). */
async function appendAudit(log, action, actor, ref, at = new Date().toISOString()) {
  const prev = log.length ? log[log.length - 1].hash : AUDIT_GENESIS;
  const hash = await sha256(auditPayload(prev, action, actor, ref, at));
  return { action, actor, ref, at, prev, hash };
}

/** Synchronous chain check with an injected hash function (used where a sync hasher is available). */
function isChainValid(log, hash) {
  let prev = AUDIT_GENESIS;
  for (const e of log) {
    if (e.prev !== prev || e.hash !== hash(auditPayload(prev, e.action, e.actor, e.ref, e.at))) return false;
    prev = e.hash;
  }
  return true;
}

async function verifyChain(log) {
  let prev = AUDIT_GENESIS;
  for (const e of log) {
    if (e.prev !== prev || e.hash !== await sha256(auditPayload(prev, e.action, e.actor, e.ref, e.at))) return false;
    prev = e.hash;
  }
  return true;
}

/** Aggregate-only analytics over verified, unexpired offers (no personal data). */
function addStatsAggregate(groups, company, role, count, total, min, max) {
  const key = `${norm(company)}|${norm(role)}`;
  const group = groups.get(key) || { company, role, count: 0, total: 0, min: Infinity, max: 0 };
  group.count += Number(count);
  group.total += Number(total);
  group.min = Math.min(group.min, Number(min));
  group.max = Math.max(group.max, Number(max));
  groups.set(key, group);
}

function formatStats(groups) {
  return [...groups.values()]
    .map(({ total, ...group }) => ({ ...group, avg: Math.round(total / group.count) }))
    .sort((a, b) => b.avg - a.avg);
}

function stats(offers, now) {
  const groups = new Map();
  for (const offer of offers) {
    if (effectiveStatus(offer, now) !== STATUS.VERIFIED) continue;
    const total = ctc(offer);
    addStatsAggregate(groups, offer.company, offer.role, 1, total, total, total);
  }
  return formatStats(groups);
}

/** Merge database aggregates that share the same normalized company and role. */
function mergeStats(aggregates) {
  const groups = new Map();
  for (const aggregate of aggregates) {
    addStatsAggregate(groups, aggregate.company, aggregate.role, aggregate.count,
      aggregate.total, aggregate.min, aggregate.max);
  }
  return formatStats(groups);
}

const DAY_MS = 86400000;
const HIGH_VARIABLE_PERCENT = 25;
const EXPIRY_WARNING_DAYS = 14;
const formatAmount = (n) => n.toLocaleString('en-IN');

function benchmarkInsight(offer, total, benchmark) {
  if (!benchmark) return 'No exact verified benchmark is available for this company and role yet.';
  const percent = benchmark.avg ? Math.round(((total - benchmark.avg) / benchmark.avg) * 100) : 0;
  const direction = total >= benchmark.avg ? 'above' : 'below';
  return `${Math.abs(percent)}% ${direction} the verified average CTC for ${offer.company} / ${offer.role} (${formatAmount(benchmark.avg)}).`;
}

function variableInsight(offer, total) {
  const percent = total ? Math.round(((Number(offer.variable) || 0) / total) * 100) : 0;
  return percent >= HIGH_VARIABLE_PERCENT
    ? `${percent}% of CTC is variable pay. Ask for the vesting and performance rules.`
    : `${percent}% of CTC is variable pay, a relatively smaller portion of the package.`;
}

function deadlineInsight(offer, now) {
  const days = offer.expires ? Math.ceil((Date.parse(offer.expires) - now) / DAY_MS) : null;
  if (days !== null && days >= 0 && days <= EXPIRY_WARNING_DAYS) {
    return `This offer expires in ${days} day${days === 1 ? '' : 's'}. Confirm your decision timeline early.`;
  }
  if (effectiveStatus(offer, now) === STATUS.EXPIRED) {
    return 'This offer has expired. Ask the employer whether they can renew or reissue it.';
  }
  return null;
}

/** Local explainable decision support: no external AI service or personal data sharing. */
function offerInsights(offer, benchmarkStats, now = Date.now()) {
  const total = ctc(offer);
  const match = benchmarkStats.find((group) =>
    norm(group.company) === norm(offer.company) && norm(group.role) === norm(offer.role));
  const benchmark = match ? { avg: match.avg, min: match.min, max: match.max, count: match.count } : null;
  return {
    ctc: total,
    benchmark,
    insights: [benchmarkInsight(offer, total, match), variableInsight(offer, total), deadlineInsight(offer, now)]
      .filter(Boolean),
    summary: benchmark
      ? 'Compare the CTC, variable-pay share, and deadline before accepting.'
      : 'The package can be reviewed, but a direct benchmark is not available yet.',
  };
}

const isBlacklisted = (list, email) => list.some((b) => b.email === email && b.state !== 'Lifted');

module.exports = {
  STATUS, PROGRESS, AUDIT_GENESIS,
  sha256, norm, isValidEmail, ctc,
  validateOffer, isValidOfferDocument,
  fingerprint, findDuplicate,
  isExpired, effectiveStatus, canViewComp,
  appendAudit, auditPayload, verifyChain, isChainValid,
  stats, mergeStats, offerInsights, isBlacklisted,
};
