'use strict';

const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const config = require('./config');
const { HttpError } = require('./errors');
const { openDatabase } = require('./schema');
const { createContext } = require('./context');
const { createRouter } = require('./router');
const { createRateLimiter } = require('./rate-limiter');
const { makeDummyHash } = require('./passwords');
const { setSecurityHeaders, sendError, serveStatic } = require('./http');
const { registerAuthRoutes } = require('./routes/auth');
const { registerOfferRoutes } = require('./routes/offers');
const { registerModerationRoutes } = require('./routes/moderation');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'offertrust.sqlite');

function resolveDatabasePath(options) {
  return options.dbPath || process.env.OFFERTRUST_DB ||
    (process.env.VERCEL || process.env.TURSO_DATABASE_URL ? undefined : DEFAULT_DB_PATH);
}

/**
 * Build the application: database, services, routes and HTTP server (not yet listening).
 * @param {object} [options] Overrides used by tests (clock, dbPath, bootstrapToken, session lifetimes, ...).
 */
function createApplication(options = {}) {
  const clock = options.clock || Date.now;
  const secureCookies = options.secureCookies === undefined ? process.env.NODE_ENV === 'production' : options.secureCookies;
  const database = openDatabase(resolveDatabasePath(options));

  const ctx = createContext({
    database,
    clock,
    idleSessionMs: options.idleSessionMs || config.IDLE_SESSION_MS,
    absoluteSessionMs: options.absoluteSessionMs || config.ABSOLUTE_SESSION_MS,
    secureCookies,
    appOrigin: options.appOrigin || process.env.APP_ORIGIN || '',
  });

  const bootstrap = { token: options.bootstrapToken || process.env.ADMIN_SETUP_TOKEN || randomBytes(32).toString('hex') };
  if (!database.ready && database.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count > 0) {
    bootstrap.token = null;
  }
  const demoMode = Boolean(process.env.VERCEL) && !process.env.TURSO_DATABASE_URL &&
    !options.dbPath && !process.env.OFFERTRUST_DB;
  if (demoMode && bootstrap.token && !process.env.ADMIN_SETUP_TOKEN && !options.bootstrapToken) {
    // No way to show the console on Vercel, so surface the one-time token in the function logs.
    console.warn(`OfferTrust demo-mode administrator setup token: ${bootstrap.token}`);
  }
  const ready = database.ready
    ? database.ready.then(async () => {
      if (await ctx.adminExists()) bootstrap.token = null;
      else if (process.env.VERCEL && !process.env.ADMIN_SETUP_TOKEN && !options.bootstrapToken) {
        const error = new Error('Set ADMIN_SETUP_TOKEN in the Vercel project environment before the first deployment.');
        error.code = 'OFFERTRUST_DEPLOYMENT_CONFIG';
        throw error;
      }
    })
    : Promise.resolve();
  const services = {
    bootstrap,
    dummyHash: makeDummyHash(),
    loginLimiter: createRateLimiter({ clock, max: config.LOGIN_FAILURE_LIMIT, windowMs: config.LOGIN_WINDOW_MS }),
    registrationLimiter: createRateLimiter({ clock, max: config.REGISTRATION_LIMIT, windowMs: config.LOGIN_WINDOW_MS }),
    lookupLimiter: createRateLimiter({ clock, max: config.LOOKUP_LIMIT, windowMs: config.LOGIN_WINDOW_MS }),
    apiLimiter: createRateLimiter({ clock, max: config.API_REQUEST_LIMIT, windowMs: config.API_WINDOW_MS }),
  };

  const router = createRouter();
  registerAuthRoutes(router, ctx, services);
  registerOfferRoutes(router, ctx);
  registerModerationRoutes(router, ctx);

  async function routeApi(req, res, pathname) {
    if (!services.apiLimiter.take(req.socket.remoteAddress || 'unknown')) {
      throw new HttpError(429, 'Too many requests. Slow down and try again shortly.');
    }
    const match = router.match(req.method, pathname);
    if (!match) throw new HttpError(404, 'API endpoint not found.');
    await match.handler(req, res, match.params, services);
  }

  async function handle(req, res) {
    setSecurityHeaders(res, { secure: secureCookies });
    try {
      await ready;
      const { pathname } = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (pathname.startsWith('/api/')) await routeApi(req, res, pathname);
      else await serveStatic(req, res, pathname);
    } catch (error) {
      if (res.headersSent) res.destroy();
      else sendError(res, error);
    }
  }

  const server = createServer(handle);

  return {
    server,
    database,
    ready,
    handle,
    getBootstrapToken: () => bootstrap.token,
    close: () => new Promise((resolve, reject) => {
      const finish = (error) => {
        Promise.resolve(database.close()).then(() => {
          if (error) reject(error);
          else resolve();
        }, reject);
      };
      if (server.listening) server.close(finish);
      else finish();
    }),
  };
}

async function startServer() {
  const app = createApplication();
  await app.ready;
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  app.server.listen(port, host, () => {
    console.log(`OfferTrust is running at http://${host}:${port}`);
    if (app.getBootstrapToken()) {
      console.log(`First-run administrator setup token: ${app.getBootstrapToken()}`);
      console.log('Enter this token once in the administrator setup form.');
    }
  });
  const shutdown = () => app.close().finally(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return app;
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  createApplication,
  IDLE_SESSION_MS: config.IDLE_SESSION_MS,
  ABSOLUTE_SESSION_MS: config.ABSOLUTE_SESSION_MS,
  MAX_FILE_BYTES: config.MAX_FILE_BYTES,
};
