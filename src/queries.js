'use strict';

/** Every SQL statement the server runs, in one reviewable place. Keys become `ctx.sql.<key>`. */
const QUERIES = Object.freeze({
  userById: 'SELECT * FROM users WHERE id = ?',
  userByEmail: 'SELECT * FROM users WHERE email = ? COLLATE NOCASE',
  adminCount: "SELECT COUNT(*) AS count FROM users WHERE role = 'admin'",
  insertUser: `INSERT INTO users (id, email, name, role, company, password_hash, verified, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  verifyUser: "UPDATE users SET verified = 1 WHERE id = ? AND role = 'hr' AND verified = 0",
  unverifiedOrganizations: "SELECT id, name, email, company FROM users WHERE role = 'hr' AND verified = 0 ORDER BY created_at",

  sessionWithUser: `SELECT s.token_hash, s.csrf_token, s.user_id, s.last_seen_at, s.expires_at, s.absolute_expires_at,
      u.email, u.name, u.role, u.company, u.verified
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
  deleteSession: 'DELETE FROM sessions WHERE token_hash = ?',
  deleteExpiredSessions: 'DELETE FROM sessions WHERE expires_at <= ? OR absolute_expires_at <= ?',
  insertSession: `INSERT INTO sessions
    (token_hash, csrf_token, user_id, created_at, last_seen_at, expires_at, absolute_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  touchSession: 'UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?',

  lastAuditHash: 'SELECT hash FROM audit ORDER BY id DESC LIMIT 1',
  insertAudit: 'INSERT INTO audit (action, actor, ref, at, prev, hash) VALUES (?, ?, ?, ?, ?, ?)',
  allAudit: 'SELECT action, actor, ref, at, prev, hash FROM audit ORDER BY id',

  offerById: 'SELECT * FROM offers WHERE id = ?',
  offersByCandidate: 'SELECT * FROM offers WHERE candidate_email = ? ORDER BY created_at DESC',
  pendingOffersByCompany: "SELECT * FROM offers WHERE company = ? COLLATE NOCASE AND status = 'Pending Verification' ORDER BY created_at DESC",
  verifiedOffersByCandidate: "SELECT * FROM offers WHERE candidate_email = ? COLLATE NOCASE AND status = 'Verified' ORDER BY created_at DESC",
  verifiedOfferStats: `SELECT company, role, COUNT(*) AS count, SUM(fixed + variable) AS total,
      MIN(fixed + variable) AS min, MAX(fixed + variable) AS max, MIN(rowid) AS first_row
    FROM offers
    WHERE status = 'Verified' AND (expires = '' OR julianday(expires) >= julianday(?))
    GROUP BY company, role
    ORDER BY first_row`,
  findDuplicate: `SELECT id FROM offers WHERE status != 'Rejected' AND
    ((? != '' AND file_hash = ?) OR (lower(candidate_email) = ? AND lower(company) = ? AND lower(role) = ?)) LIMIT 1`,
  insertOffer: `INSERT INTO offers
    (id, candidate_email, company, role, fixed, variable, expires, file_hash, status, progress, consent, issued_by_email, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Offered', 0, ?, ?)`,
  setOfferStatus: "UPDATE offers SET status = ? WHERE id = ? AND status = 'Pending Verification'",
  setOfferProgress: 'UPDATE offers SET progress = ? WHERE id = ?',
  setOfferConsent: 'UPDATE offers SET consent = ? WHERE id = ?',

  activeBlacklist: "SELECT 1 AS found FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'",
  blacklistEntryFor: "SELECT state, reason, appeal FROM blacklists WHERE email = ? COLLATE NOCASE AND state != 'Lifted'",
  activeBlacklistId: "SELECT id FROM blacklists WHERE email = ? COLLATE NOCASE AND state = 'Active'",
  upsertBlacklist: `INSERT INTO blacklists (id, email, reason, state, created_at) VALUES (?, ?, ?, 'Active', ?)
    ON CONFLICT(email) DO UPDATE SET reason = excluded.reason, state = 'Active', appeal = ''`,
  markAppealed: "UPDATE blacklists SET appeal = ?, state = 'Appealed' WHERE id = ? AND state = 'Active'",
  openAppeals: "SELECT id, email, appeal, reason FROM blacklists WHERE state = 'Appealed' ORDER BY created_at",
  appealById: "SELECT * FROM blacklists WHERE id = ? AND state = 'Appealed'",
  setBlacklistState: "UPDATE blacklists SET state = ? WHERE id = ? AND state = 'Appealed'",

  insertReport: `INSERT INTO reports (id, offer_id, subject_email, reason, reporter_email, state, created_at)
    VALUES (?, ?, ?, ?, ?, 'Open', ?)`,
  openReports: "SELECT id, offer_id AS offerId, subject_email AS subject, reason FROM reports WHERE state = 'Open' ORDER BY created_at",
  openReportById: "SELECT * FROM reports WHERE id = ? AND state = 'Open'",
  setReportState: "UPDATE reports SET state = ? WHERE id = ? AND state = 'Open'",
});

/** Build `{ name: statement }` by passing each SQL string through `prepare`. */
const prepareAll = (prepare) =>
  Object.fromEntries(Object.entries(QUERIES).map(([name, sql]) => [name, prepare(sql)]));

module.exports = { QUERIES, prepareAll };
