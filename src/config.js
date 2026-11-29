'use strict';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Central place for every tunable limit so no magic numbers live in the logic. */
module.exports = Object.freeze({
  IDLE_SESSION_MS: 30 * MINUTE_MS,
  ABSOLUTE_SESSION_MS: 12 * HOUR_MS,
  /** Idle expiry is rewritten at most this often (capped at a tenth of the idle timeout). */
  SESSION_TOUCH_INTERVAL_MS: MINUTE_MS,
  LOGIN_WINDOW_MS: 15 * MINUTE_MS,
  LOGIN_FAILURE_LIMIT: 5,
  REGISTRATION_LIMIT: 10,
  LOOKUP_LIMIT: 30,
  /** Longest the public dashboard aggregates may be served from memory. */
  STATS_CACHE_TTL_MS: 30 * 1000,
  API_WINDOW_MS: MINUTE_MS,
  API_REQUEST_LIMIT: 600,
  MAX_FILE_BYTES: 2 * 1024 * 1024,
  MAX_REQUEST_BYTES: 4 * 1024 * 1024,
  MAX_TRACKED_CLIENTS: 10000,
  COOKIE_NAME: 'offertrust_session',
  PBKDF2_ITERATIONS: 600000,
  PASSWORD_MIN_LENGTH: 12,
  PASSWORD_MAX_LENGTH: 128,
  MAX_PAY: 1e9,
});
