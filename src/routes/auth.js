'use strict';

const { timingSafeEqual } = require('node:crypto');
const { HttpError } = require('../errors');
const { readJson, sendJson } = require('../http');
const { hashPassword, verifyPassword } = require('../passwords');
const { validateEmail, validateName, validatePassword, validateText, validateChoice } = require('../validators');

const MAX_PASSWORD_INPUT = 128;
const clientIp = (req) => req.socket.remoteAddress || 'unknown';

function tokensMatch(supplied, expected) {
  return typeof supplied === 'string' && supplied.length === expected.length &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

/** Insert a user and its audit entry atomically; maps duplicate emails to a 409. */
async function insertUser(ctx, { email, name, role, company, passwordHash, verified, auditAction }) {
  try {
    return await ctx.transaction(async (tx) => {
      if (auditAction === 'ADMIN_SETUP' && (await tx.sql.adminCount.get()).count > 0) {
        throw new HttpError(409, 'An administrator account already exists.');
      }
      const id = ctx.newId();
      await tx.sql.insertUser.run(id, email, name, role, company, passwordHash, verified ? 1 : 0, ctx.clock());
      await tx.audit(auditAction, email, email);
      return tx.sql.userById.get(id);
    });
  } catch (error) {
    if (String(error.message).includes('UNIQUE constraint failed: users.email')) {
      throw new HttpError(409, 'Email already registered.');
    }
    throw error;
  }
}

/**
 * @param {object} router
 * @param {object} ctx shared server context
 * @param {{ bootstrap: { token: string|null }, loginLimiter: object, registrationLimiter: object, dummyHash: string }} services
 */
function registerAuthRoutes(router, ctx, { bootstrap, loginLimiter, registrationLimiter, dummyHash }) {
  router.get('/api/session', async (req, res) => {
    const session = await ctx.getSession(req, res);
    sendJson(res, 200, {
      user: session ? session.safeUser : null,
      csrfToken: session ? session.csrf_token : null,
      setupRequired: !await ctx.adminExists(),
    });
  });

  router.post('/api/setup', async (req, res) => {
    ctx.checkOrigin(req);
    const body = await readJson(req);
    if (!bootstrap.token || !tokensMatch(body.setupToken, bootstrap.token)) {
      throw new HttpError(403, 'Administrator setup is not available or the setup token is invalid.');
    }
    if (await ctx.adminExists()) {
      bootstrap.token = null;
      throw new HttpError(409, 'An administrator account already exists.');
    }
    const email = validateEmail(body.email);
    const name = validateName(body.name);
    const passwordHash = await hashPassword(validatePassword(body.password));
    const user = await insertUser(ctx, { email, name, role: 'admin', company: '', passwordHash, verified: true, auditAction: 'ADMIN_SETUP' });
    bootstrap.token = null;
    sendJson(res, 201, await ctx.createSession(user, res));
  });

  router.post('/api/register', async (req, res) => {
    ctx.checkOrigin(req);
    if (!registrationLimiter.take(clientIp(req))) {
      throw new HttpError(429, 'Too many registration attempts. Try again later.');
    }
    const body = await readJson(req);
    if (!await ctx.adminExists()) throw new HttpError(403, 'Set up the administrator account before registering.');
    const email = validateEmail(body.email);
    const name = validateName(body.name);
    const password = validatePassword(body.password);
    const role = validateChoice(body.role, ['candidate', 'hr'], 'Choose a valid account type.');
    const company = role === 'hr' ? validateText(body.company, 'Company', 80).toLowerCase() : '';
    const passwordHash = await hashPassword(password);
    const user = await insertUser(ctx, { email, name, role, company, passwordHash, verified: role === 'candidate', auditAction: 'REGISTER' });
    sendJson(res, 201, await ctx.createSession(user, res));
  });

  router.post('/api/login', async (req, res) => {
    ctx.checkOrigin(req);
    const ip = clientIp(req);
    if (!loginLimiter.isAllowed(ip)) throw new HttpError(429, 'Too many sign-in attempts. Try again later.');
    const body = await readJson(req);
    const email = validateEmail(body.email);
    const password = typeof body.password === 'string' && body.password.length <= MAX_PASSWORD_INPUT ? body.password : '';
    const user = await ctx.sql.userByEmail.get(email);
    if (!await verifyPassword(password, user ? user.password_hash : dummyHash)) {
      loginLimiter.fail(ip);
      throw new HttpError(401, 'Invalid email or password.');
    }
    loginLimiter.reset(ip);
    const session = await ctx.transaction(async (tx) => {
      await tx.audit('LOGIN', email, email);
      return tx.createSession(user, res);
    });
    sendJson(res, 200, session);
  });

  router.post('/api/logout', async (req, res) => {
    const session = await ctx.authorize(req, res, { mutates: true });
    await ctx.transaction(async (tx) => {
      await tx.destroySession(session);
      await tx.audit('LOGOUT', session.user.email, session.user.email);
    });
    ctx.clearCookie(res);
    sendJson(res, 200, { ok: true });
  });
}

module.exports = { registerAuthRoutes };
