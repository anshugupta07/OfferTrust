# OfferTrust

OfferTrust provides a server-backed application on Vercel using a Turso database, and a local development version using SQLite. The Vercel site supports real accounts and stored offers.

## Run locally

Requirements: Node.js 24 or newer (uses the built-in `node:sqlite` module). Install dependencies with `npm install`.

1. Run `npm install`.
2. Run `npm start`.
3. Open `http://127.0.0.1:3000`.
4. On first startup, copy the one-time administrator setup token from the server terminal and enter it in the setup form. Create a unique administrator password.
5. Candidates and company representatives can register after administrator setup. HR accounts require administrator verification before they can issue or review offers.

SQLite is stored at `data/offertrust.sqlite`. Set `OFFERTRUST_DB` to choose another database path. The server binds to `127.0.0.1` by default. Keep it local unless you have configured HTTPS and deployment security.

## Sessions and security controls

- Session IDs are cryptographically random and only their SHA-256 digests are stored in SQLite. The browser receives the session in an `HttpOnly`, `SameSite=Lax` cookie.
- Sessions expire after 30 minutes without an authenticated request and have a 12-hour absolute lifetime. Activity renews the idle expiry (written at most once a minute, so a burst of requests is one read, not a read plus a write each) but cannot extend the absolute expiry.
- State-changing authenticated requests require a session-bound CSRF token. Passwords use salted PBKDF2-SHA-256 (600,000 iterations), with constant-time verification.
- Login failures are rate-limited per client IP; registration, candidate lookups and overall API traffic have their own limits. Cross-site requests are rejected via `Origin` and `Sec-Fetch-Site`. Requests have a size limit; roles, email, password, compensation, dates, and state transitions are validated by the server.
- Offer files are sent to the server for signature validation and SHA-256 fingerprinting, then discarded. Only the fingerprint is stored.
- The local server uses prepared SQLite statements, foreign keys, WAL, full synchronous writes, and security headers. Generated SQLite files are excluded from source control.

## Offer workflow

1. Candidates submit an offer and follow its status from offered to accepted/joined, or mark it declined/withdrawn.
2. Verified HR representatives review offers for their company or issue official offers.
3. Compensation is hidden from HR until the candidate grants consent.
4. Users can report offers and submit appeals; administrators review reports and appeals.
5. The public dashboard shows aggregates of verified, unexpired offers only.

## Project structure

```
src/app-server.js      Entry point: wires the database, services, routes and HTTP server
core.js                Pure business rules (validation, duplicates, visibility, analytics, audit payload)
src/
  config.js            Every limit and timeout in one place
  schema.js            SQLite schema and hardened pragmas
  queries.js           Every SQL statement, in one reviewable table
  db-adapter.js        Gives libSQL/Turso the same get/all/run interface as node:sqlite
  context.js           Sessions, audit log, request guards (authorize), prepared statements
  router.js            Small route table (exact paths and RegExp captures)
  validators.js        Input validation shared by all routes
  passwords.js         PBKDF2-SHA-256 hashing and constant-time verification
  rate-limiter.js      Fixed-window limiter used for login, registration, lookup and API traffic
  http.js              Security headers, JSON body reader, safe static file server
  routes/              auth.js, offers.js, moderation.js
public/                index.html, styles.css and ES modules in js/ (views/ per role)
*.test.js              Unit, HTTP, Turso and end-to-end workflow tests (support.js holds shared helpers)
```

## Quality checks

- `npm test` runs the unit, HTTP and workflow tests (Node's built-in runner).
- `npm run test:coverage` prints coverage per file.
- `npm run lint` runs ESLint (install dev tools first with `npm install`); `npm run check` runs both.
- GitHub Actions runs `npm run check` on every push (`.github/workflows/ci.yml`).

## Performance

- Each authenticated request loads the session and its user in a single joined query.
- Static files are cached in memory, pre-compressed with gzip, and revalidated with `ETag` / `304 Not Modified`.
- Public dashboard aggregates are cached until a write commits or 30 seconds pass (`STATS_CACHE_TTL_MS`), which also bounds staleness across serverless instances.
- Verified-offer dashboard statistics are aggregated in SQL and use a partial covering index to avoid scanning pending and rejected offers.
- All SQL lives in `src/queries.js` and is prepared once per connection.

## Accessibility

Skip link, one `h1` per state, landmark regions, labelled controls with `aria-describedby` help text, real table captions, separate polite (`#status`) and assertive (`#alert`) live regions, focus moved to the view heading after navigation, busy/disabled buttons while a request runs, visible focus rings, `prefers-color-scheme`, `prefers-reduced-motion` and `forced-colors` support.

## Deployment limits

The Vercel site uses a serverless API and Turso database. Local development uses a single-process SQLite database. Neither version is a fully hardened multi-tenant production service. Do not store real candidate records or confidential documents without an appropriate security and privacy review.

Before exposing it publicly, use HTTPS, set `NODE_ENV=production` so cookies are `Secure`, set `APP_ORIGIN` to the exact HTTPS origin, protect and back up the database, and add operational monitoring, recovery, and deployment-specific controls. For multiple application instances or larger deployments, use a managed database and a shared session store.

The previous browser-only `localStorage` data is not automatically migrated. It remains separate from the server-backed SQLite database.

## Deploy on Vercel

Vercel serves the UI from `public/` and routes `/api/*` to a Node.js function. The function uses Turso for persistent SQLite-compatible storage; it does not rely on Vercel's temporary filesystem.

1. Create a Turso database and generate a database auth token. The local SQLite database is not migrated automatically.
2. Import this repository into Vercel. The included `vercel.json` selects Vercel's "Other" framework preset and configures the static UI and API function.
3. In the Vercel project's Production environment variables, set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and a strong, one-time `ADMIN_SETUP_TOKEN`. Redeploy after setting them. Do not put secrets in source control.
4. Open the Vercel URL and complete administrator setup using `ADMIN_SETUP_TOKEN`. Remove that variable after setup and redeploy; the Turso URL and token must remain configured.

If `TURSO_DATABASE_URL` is not set, the Vercel deployment starts in **demo mode** using temporary `/tmp` SQLite storage instead of showing an error. Demo-mode data is not persistent: it is lost on cold starts and redeploys, and separate serverless instances do not share it. If you do not set `ADMIN_SETUP_TOKEN`, a one-time setup token is written to the Vercel function logs. Configure Turso before storing anything you need to keep.

If the site shows a database connection error, verify the Turso URL and token in Vercel's Production environment.
