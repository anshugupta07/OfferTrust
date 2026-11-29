'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const Core = require('../core.js');
const { HttpError } = require('./errors');
const config = require('./config');

const digest = (value) => createHash('sha256').update(value).digest('hex');
const newId = () => randomBytes(16).toString('hex');
const SESSION_TOKEN = /^[a-f0-9]{64}$/i;

const safeUser = (user) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  role: user.role,
  company: user.company,
  verified: Boolean(user.verified),
});

/** Map a database row to the shape used by the shared business rules in core.js. */
const toCoreOffer = (row) => ({
  id: row.id,
  candidate: row.candidate_email,
  company: row.company,
  role: row.role,
  fixed: row.fixed,
  variable: row.variable,
  expires: row.expires,
  status: row.status,
  consent: Boolean(row.consent),
});

/**
 * Shared server services: database access, sessions, audit log and request guards.
 * Route modules receive this object and never touch cookies or SQL plumbing directly.
 */
function createContext({ database, clock, idleSessionMs, absoluteSessionMs, secureCookies, appOrigin }) {
  const sql = {
    userById: database.prepare('SELECT * FROM users WHERE id = ?'),
    userByEmail: database.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE'),
    adminCount: database.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'"),
    offerById: database.prepare('SELECT * FROM offers WHERE id = ?'),
    lastAuditHash: database.prepare('SELECT hash FROM audit ORDER BY id DESC LIMIT 1'),
    insertAudit: database.prepare('INSERT INTO audit (action, actor, ref, at, prev, hash) VALUES (?, ?, ?, ?, ?, ?)'),
    sessionByHash: database.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    deleteSession: database.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteExpiredSessions: database.prepare('DELETE FROM sessions WHERE expires_at <= ? OR absolute_expires_at <= ?'),
    insertSession: database.prepare(`INSERT INTO sessions
      (token_hash, csrf_token, user_id, created_at, last_seen_at, expires_at, absolute_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    touchSession: database.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?'),
    activeBlacklist: database.prepare("SELECT 1 AS found FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'"),
    insertUser: database.prepare(`INSERT INTO users (id, email, name, role, company, password_hash, verified, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    verifyUser: database.prepare('UPDATE users SET verified = 1 WHERE id = ?'),
    unverifiedOrganizations: database.prepare("SELECT id, name, email, company FROM users WHERE role = 'hr' AND verified = 0 ORDER BY created_at"),
    offersByCandidate: database.prepare('SELECT * FROM offers WHERE candidate_email = ? ORDER BY created_at DESC'),
    pendingOffersByCompany: database.prepare("SELECT * FROM offers WHERE company = ? COLLATE NOCASE AND status = 'Pending Verification' ORDER BY created_at DESC"),
    verifiedOffersByCandidate: database.prepare("SELECT * FROM offers WHERE candidate_email = ? COLLATE NOCASE AND status = 'Verified' ORDER BY created_at DESC"),
    findDuplicate: database.prepare(`SELECT id FROM offers WHERE status != 'Rejected' AND
      ((? != '' AND file_hash = ?) OR (lower(candidate_email) = ? AND lower(company) = ? AND lower(role) = ?)) LIMIT 1`),
    insertOffer: database.prepare(`INSERT INTO offers
      (id, candidate_email, company, role, fixed, variable, expires, file_hash, status, progress, consent, issued_by_email, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Offered', 0, ?, ?)`),
    setOfferStatus: database.prepare('UPDATE offers SET status = ? WHERE id = ?'),
    setOfferProgress: database.prepare('UPDATE offers SET progress = ? WHERE id = ?'),
    setOfferConsent: database.prepare('UPDATE offers SET consent = ? WHERE id = ?'),
    insertReport: database.prepare(`INSERT INTO reports (id, offer_id, subject_email, reason, reporter_email, state, created_at)
      VALUES (?, ?, ?, ?, ?, 'Open', ?)`),
    openReports: database.prepare("SELECT id, offer_id AS offerId, subject_email AS subject, reason FROM reports WHERE state = 'Open' ORDER BY created_at"),
    openReportById: database.prepare("SELECT * FROM reports WHERE id = ? AND state = 'Open'"),
    setReportState: database.prepare('UPDATE reports SET state = ? WHERE id = ?'),
    upsertBlacklist: database.prepare(`INSERT INTO blacklists (id, email, reason, state, created_at) VALUES (?, ?, ?, 'Active', ?)
      ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, state = 'Active', appeal = ''`),
    blacklistEntryFor: database.prepare("SELECT state, reason, appeal FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'"),
    activeBlacklistId: database.prepare("SELECT id FROM blacklists WHERE email = ? COLLATE NOCASE AND state = 'Active'"),
    markAppealed: database.prepare("UPDATE blacklists SET appeal = ?, state = 'Appealed' WHERE id = ?"),
    openAppeals: database.prepare("SELECT id, email, appeal, reason FROM blacklists WHERE state = 'Appealed' ORDER BY created_at"),
    appealById: database.prepare("SELECT * FROM blacklists WHERE id = ? AND state = 'Appealed'"),
    setBlacklistState: database.prepare('UPDATE blacklists SET state = ? WHERE id = ?'),
    allAudit: database.prepare('SELECT action, actor, ref, at, prev, hash FROM audit ORDER BY id'),
    verifiedOffers: database.prepare("SELECT company, role, fixed, variable, expires, status FROM offers WHERE status = 'Verified'"),
  };

  function transaction(operation) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  /** Append a hash-chained audit entry. Call inside a transaction with the change it records. */
  function audit(action, actor, ref) {
    const previous = sql.lastAuditHash.get();
    const prev = previous ? previous.hash : Core.AUDIT_GENESIS;
    const at = new Date(clock()).toISOString();
    const hash = digest(Core.auditPayload(prev, action, actor, String(ref), at));
    sql.insertAudit.run(action, actor, String(ref), at, prev, hash);
  }

  /** True when every audit entry links to the previous hash and hashes to its own payload. */
  function auditChainIsValid(entries) {
    let previous = Core.AUDIT_GENESIS;
    for (const entry of entries) {
      const expected = digest(Core.auditPayload(previous, entry.action, entry.actor, entry.ref, entry.at));
      if (entry.prev !== previous || entry.hash !== expected) return false;
      previous = entry.hash;
    }
    return true;
  }

  // ---- cookies and sessions -------------------------------------------------

  function cookieHeader(token, maxAge) {
    const parts = [`${config.COOKIE_NAME}=${token}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAge}`];
    if (secureCookies) parts.push('Secure');
    return parts.join('; ');
  }

  const clearCookie = (res) => res.setHeader('Set-Cookie', cookieHeader('', 0));

  function readSessionToken(req) {
    const prefix = `${config.COOKIE_NAME}=`;
    const entry = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
    const token = entry ? entry.slice(prefix.length) : '';
    return SESSION_TOKEN.test(token) ? token : '';
  }

  function createSession(user, res) {
    const now = clock();
    const absoluteExpiresAt = now + absoluteSessionMs;
    sql.deleteExpiredSessions.run(now, now);
    const token = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('hex');
    sql.insertSession.run(digest(token), csrfToken, user.id, now, now,
      Math.min(now + idleSessionMs, absoluteExpiresAt), absoluteExpiresAt);
    res.setHeader('Set-Cookie', cookieHeader(token, Math.floor(absoluteSessionMs / 1000)));
    return { user: safeUser(user), csrfToken };
  }

  /** Returns the live session (renewing its idle expiry) or null, clearing stale cookies. */
  function getSession(req, res) {
    const token = readSessionToken(req);
    if (!token) return null;
    const session = sql.sessionByHash.get(digest(token));
    const now = clock();
    const user = session && sql.userById.get(session.user_id);
    const live = session && user && session.expires_at > now && session.absolute_expires_at > now;
    if (!live) {
      if (session) sql.deleteSession.run(session.token_hash);
      clearCookie(res);
      return null;
    }
    sql.touchSession.run(now, Math.min(now + idleSessionMs, session.absolute_expires_at), session.token_hash);
    return { ...session, user, safeUser: safeUser(user) };
  }

  const destroySession = (session) => sql.deleteSession.run(session.token_hash);

  // ---- request guards -------------------------------------------------------

  function checkOrigin(req) {
    const { origin } = req.headers;
    if (!origin) {
      if (req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Request origin is not allowed.');
      return;
    }
    const scheme = secureCookies || req.socket.encrypted ? 'https' : 'http';
    const expected = appOrigin || `${scheme}://${req.headers.host || 'localhost'}`;
    if (origin !== expected) throw new HttpError(403, 'Request origin is not allowed.');
  }

  function checkCsrf(req, session) {
    const supplied = req.headers['x-csrf-token'];
    const expected = session.csrf_token;
    if (typeof supplied !== 'string' || supplied.length !== expected.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      throw new HttpError(403, 'Request verification failed. Reload the page and try again.');
    }
  }

  /**
   * One guard for every authenticated route.
   * @param {{ roles?: string[], mutates?: boolean, verifiedHr?: boolean }} [options]
   */
  function authorize(req, res, { roles, mutates = false, verifiedHr = false } = {}) {
    const session = getSession(req, res);
    if (!session) throw new HttpError(401, 'Your session has expired. Sign in again.');
    if (mutates) {
      checkOrigin(req);
      checkCsrf(req, session);
    }
    if (roles && !roles.includes(session.user.role)) throw new HttpError(403, 'You do not have permission to do that.');
    if (verifiedHr && session.user.role === 'hr' && !session.user.verified) {
      throw new HttpError(403, 'Your organization is awaiting administrator verification.');
    }
    return session;
  }

  // ---- offers ---------------------------------------------------------------

  const hasActiveBlacklist = (email) => Boolean(sql.activeBlacklist.get(email));
  const readOffer = (id) => sql.offerById.get(id);
  const offerStatus = (row) => Core.effectiveStatus(toCoreOffer(row), clock());
  const verifiedStats = () => Core.stats(sql.verifiedOffers.all().map((row) => ({ ...row })), clock());

  /** Project an offer row for a viewer, hiding compensation unless the rules allow it. */
  function safeOffer(row, viewer) {
    const canSee = Core.canViewComp({ ...viewer, verified: Boolean(viewer.verified) }, toCoreOffer(row), clock());
    const canSeeCandidate = viewer.role === 'admin' || viewer.role === 'hr' || viewer.email === row.candidate_email;
    return {
      id: row.id,
      company: row.company,
      role: row.role,
      candidateEmail: canSeeCandidate ? row.candidate_email : '',
      fixed: canSee ? row.fixed : null,
      variable: canSee ? row.variable : null,
      ctc: canSee ? row.fixed + row.variable : null,
      compensationHidden: !canSee,
      status: offerStatus(row),
      progress: row.progress,
      consent: Boolean(row.consent),
      expires: row.expires,
    };
  }

  return {
    database, clock, sql, digest, newId, transaction, audit, auditChainIsValid, safeUser,
    createSession, getSession, destroySession, clearCookie,
    checkOrigin, authorize,
    hasActiveBlacklist, readOffer, offerStatus, verifiedStats, safeOffer,
    adminExists: () => sql.adminCount.get().count > 0,
  };
}

module.exports = { createContext, digest };
