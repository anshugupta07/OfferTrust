'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const Core = require('../core.js');
const { HttpError } = require('./errors');
const config = require('./config');
const { prepareAll } = require('./queries');
const { asyncStatement } = require('./db-adapter');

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
  const touchIntervalMs = Math.min(config.SESSION_TOUCH_INTERVAL_MS, Math.floor(idleSessionMs / 10));
  let dataVersion = 0; // bumped after every committed write; invalidates the stats cache
  let statsCache = null;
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
    } : (sql) => asyncStatement(executor, sql);
    return prepareAll(prepare);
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
          dataVersion += 1;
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
      dataVersion += 1;
      return result;
    } catch (error) {
      await dbTransaction.rollback();
      throw error;
    } finally {
      dbTransaction.close();
    }
  }

  const auditChainIsValid = (entries) => Core.isChainValid(entries, digest);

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

  /**
   * Returns the live session or null, clearing stale cookies. One joined query loads session and
   * user together; the idle expiry is only rewritten when it is meaningfully stale, so a burst of
   * requests costs one read instead of a read plus a write each.
   */
  async function getSession(req, res) {
    const token = readSessionToken(req);
    if (!token) return null;
    const row = await sql.sessionWithUser.get(digest(token));
    const now = clock();
    if (!row || row.expires_at <= now || row.absolute_expires_at <= now) {
      if (row) await sql.deleteSession.run(row.token_hash);
      clearCookie(res);
      return null;
    }
    if (now - row.last_seen_at >= touchIntervalMs) {
      await sql.touchSession.run(now, Math.min(now + idleSessionMs, row.absolute_expires_at), row.token_hash);
    }
    const user = { id: row.user_id, email: row.email, name: row.name, role: row.role, company: row.company, verified: row.verified };
    return { token_hash: row.token_hash, csrf_token: row.csrf_token, user, safeUser: safeUser(user) };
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
  /**
   * Aggregates over verified offers. Cached until a write commits here or the TTL passes
   * (the TTL bounds staleness when several serverless instances share one database).
   */
  async function verifiedStats() {
    const now = clock();
    if (statsCache && statsCache.version === dataVersion && now - statsCache.at < config.STATS_CACHE_TTL_MS) {
      return statsCache.value;
    }
    const version = dataVersion;
    const aggregates = await sql.verifiedOfferStats.all(new Date(now).toISOString());
    const value = Core.mergeStats(aggregates);
    statsCache = { version, at: now, value };
    return value;
  }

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
