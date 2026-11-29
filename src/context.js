'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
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
  const localTransactionStorage = new AsyncLocalStorage();
  let localDatabaseQueue = Promise.resolve();

  async function withLocalDatabaseLock(operation) {
    if (localTransactionStorage.getStore() === database) return operation();
    const previous = localDatabaseQueue;
    let release;
    localDatabaseQueue = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  function prepareQueries(executor) {
    const prepare = executor.prepare ? (sql) => {
      const statement = executor.prepare(sql);
      if (executor !== database || typeof database.transaction === 'function') return statement;
      return {
        get: (...args) => withLocalDatabaseLock(() => statement.get(...args)),
        all: (...args) => withLocalDatabaseLock(() => statement.all(...args)),
        run: (...args) => withLocalDatabaseLock(() => statement.run(...args)),
      };
    } : (sql) => ({
      async get(...args) {
        const result = await executor.execute({ sql, args });
        return result.rows[0];
      },
      async all(...args) {
        const result = await executor.execute({ sql, args });
        return result.rows;
      },
      async run(...args) {
        const result = await executor.execute({ sql, args });
        return { changes: result.rowsAffected, lastInsertRowid: result.lastInsertRowid };
      },
    });
    return {
      userById: prepare('SELECT * FROM users WHERE id = ?'),
      userByEmail: prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE'),
      adminCount: prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'"),
      offerById: prepare('SELECT * FROM offers WHERE id = ?'),
      lastAuditHash: prepare('SELECT hash FROM audit ORDER BY id DESC LIMIT 1'),
      insertAudit: prepare('INSERT INTO audit (action, actor, ref, at, prev, hash) VALUES (?, ?, ?, ?, ?, ?)'),
      sessionByHash: prepare('SELECT * FROM sessions WHERE token_hash = ?'),
      deleteSession: prepare('DELETE FROM sessions WHERE token_hash = ?'),
      deleteExpiredSessions: prepare('DELETE FROM sessions WHERE expires_at <= ? OR absolute_expires_at <= ?'),
      insertSession: prepare(`INSERT INTO sessions
        (token_hash, csrf_token, user_id, created_at, last_seen_at, expires_at, absolute_expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`),
      touchSession: prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?'),
      activeBlacklist: prepare("SELECT 1 AS found FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'"),
      insertUser: prepare(`INSERT INTO users (id, email, name, role, company, password_hash, verified, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
      verifyUser: prepare('UPDATE users SET verified = 1 WHERE id = ?'),
      unverifiedOrganizations: prepare("SELECT id, name, email, company FROM users WHERE role = 'hr' AND verified = 0 ORDER BY created_at"),
      offersByCandidate: prepare('SELECT * FROM offers WHERE candidate_email = ? ORDER BY created_at DESC'),
      pendingOffersByCompany: prepare("SELECT * FROM offers WHERE company = ? COLLATE NOCASE AND status = 'Pending Verification' ORDER BY created_at DESC"),
      verifiedOffersByCandidate: prepare("SELECT * FROM offers WHERE candidate_email = ? COLLATE NOCASE AND status = 'Verified' ORDER BY created_at DESC"),
      findDuplicate: prepare(`SELECT id FROM offers WHERE status != 'Rejected' AND
        ((? != '' AND file_hash = ?) OR (lower(candidate_email) = ? AND lower(company) = ? AND lower(role) = ?)) LIMIT 1`),
      insertOffer: prepare(`INSERT INTO offers
        (id, candidate_email, company, role, fixed, variable, expires, file_hash, status, progress, consent, issued_by_email, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Offered', 0, ?, ?)`),
      setOfferStatus: prepare('UPDATE offers SET status = ? WHERE id = ?'),
      setOfferProgress: prepare('UPDATE offers SET progress = ? WHERE id = ?'),
      setOfferConsent: prepare('UPDATE offers SET consent = ? WHERE id = ?'),
      insertReport: prepare(`INSERT INTO reports (id, offer_id, subject_email, reason, reporter_email, state, created_at)
        VALUES (?, ?, ?, ?, ?, 'Open', ?)`),
      openReports: prepare("SELECT id, offer_id AS offerId, subject_email AS subject, reason FROM reports WHERE state = 'Open' ORDER BY created_at"),
      openReportById: prepare("SELECT * FROM reports WHERE id = ? AND state = 'Open'"),
      setReportState: prepare('UPDATE reports SET state = ? WHERE id = ?'),
      upsertBlacklist: prepare(`INSERT INTO blacklists (id, email, reason, state, created_at) VALUES (?, ?, ?, 'Active', ?)
        ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, state = 'Active', appeal = ''`),
      blacklistEntryFor: prepare("SELECT state, reason, appeal FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'"),
      activeBlacklistId: prepare("SELECT id FROM blacklists WHERE email = ? COLLATE NOCASE AND state = 'Active'"),
      markAppealed: prepare("UPDATE blacklists SET appeal = ?, state = 'Appealed' WHERE id = ?"),
      openAppeals: prepare("SELECT id, email, appeal, reason FROM blacklists WHERE state = 'Appealed' ORDER BY created_at"),
      appealById: prepare("SELECT * FROM blacklists WHERE id = ? AND state = 'Appealed'"),
      setBlacklistState: prepare('UPDATE blacklists SET state = ? WHERE id = ?'),
      allAudit: prepare('SELECT action, actor, ref, at, prev, hash FROM audit ORDER BY id'),
      verifiedOffers: prepare("SELECT company, role, fixed, variable, expires, status FROM offers WHERE status = 'Verified'"),
    };
  }

  const sql = prepareQueries(database);
  const context = {};

  /** Append a hash-chained audit entry. Call inside a transaction with the change it records. */
  async function auditWith(querySet, action, actor, ref) {
    const previous = await querySet.lastAuditHash.get();
    const prev = previous ? previous.hash : Core.AUDIT_GENESIS;
    const at = new Date(clock()).toISOString();
    const hash = digest(Core.auditPayload(prev, action, actor, String(ref), at));
    await querySet.insertAudit.run(action, actor, String(ref), at, prev, hash);
  }

  async function transaction(operation) {
    if (typeof database.transaction !== 'function') {
      return withLocalDatabaseLock(() => localTransactionStorage.run(database, async () => {
        database.exec('BEGIN IMMEDIATE');
        try {
          const result = await operation(context);
          database.exec('COMMIT');
          return result;
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
      }));
    }

    const dbTransaction = await database.transaction('write');
    const txSql = prepareQueries(dbTransaction);
    const txContext = {
      ...context,
      sql: txSql,
      audit: (action, actor, ref) => auditWith(txSql, action, actor, ref),
      createSession: (user, res) => createSession(user, res, txSql),
      destroySession: (session) => destroySession(session, txSql),
    };
    try {
      const result = await operation(txContext);
      await dbTransaction.commit();
      return result;
    } catch (error) {
      await dbTransaction.rollback();
      throw error;
    } finally {
      dbTransaction.close();
    }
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

  async function createSession(user, res, querySet = sql) {
    const now = clock();
    const absoluteExpiresAt = now + absoluteSessionMs;
    await querySet.deleteExpiredSessions.run(now, now);
    const token = randomBytes(32).toString('hex');
    const csrfToken = randomBytes(32).toString('hex');
    await querySet.insertSession.run(digest(token), csrfToken, user.id, now, now,
      Math.min(now + idleSessionMs, absoluteExpiresAt), absoluteExpiresAt);
    res.setHeader('Set-Cookie', cookieHeader(token, Math.floor(absoluteSessionMs / 1000)));
    return { user: safeUser(user), csrfToken };
  }

  /** Returns the live session (renewing its idle expiry) or null, clearing stale cookies. */
  async function getSession(req, res) {
    const token = readSessionToken(req);
    if (!token) return null;
    const session = await sql.sessionByHash.get(digest(token));
    const now = clock();
    const user = session && await sql.userById.get(session.user_id);
    const live = session && user && session.expires_at > now && session.absolute_expires_at > now;
    if (!live) {
      if (session) await sql.deleteSession.run(session.token_hash);
      clearCookie(res);
      return null;
    }
    await sql.touchSession.run(now, Math.min(now + idleSessionMs, session.absolute_expires_at), session.token_hash);
    return { ...session, user, safeUser: safeUser(user) };
  }

  const destroySession = (session, querySet = sql) => querySet.deleteSession.run(session.token_hash);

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
  async function authorize(req, res, { roles, mutates = false, verifiedHr = false } = {}) {
    const session = await getSession(req, res);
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

  const hasActiveBlacklist = async (email) => Boolean(await sql.activeBlacklist.get(email));
  const readOffer = (id) => sql.offerById.get(id);
  const offerStatus = (row) => Core.effectiveStatus(toCoreOffer(row), clock());
  const verifiedStats = async () => Core.stats((await sql.verifiedOffers.all()).map((row) => ({ ...row })), clock());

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

  Object.assign(context, {
    database, clock, sql, digest, newId, transaction, auditChainIsValid, safeUser,
    createSession, getSession, destroySession, clearCookie,
    checkOrigin, authorize,
    hasActiveBlacklist, readOffer, offerStatus, verifiedStats, safeOffer,
    adminExists: async () => (await sql.adminCount.get()).count > 0,
  });
  context.audit = (action, actor, ref) => auditWith(sql, action, actor, ref);
  return context;
}

module.exports = { createContext, digest };
