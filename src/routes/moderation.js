'use strict';

const { HttpError } = require('../errors');
const { readJson, sendJson } = require('../http');
const { validateText, validateChoice } = require('../validators');

const ID = '([a-f0-9]{32})';
const MAX_REASON = 500;

function registerModerationRoutes(router, ctx) {
  const adminOnly = (req, res, mutates = false) => ctx.authorize(req, res, { roles: ['admin'], mutates });

  router.get('/api/my-appeal', (req, res) => {
    const session = ctx.authorize(req, res);
    sendJson(res, 200, { entry: ctx.sql.blacklistEntryFor.get(session.user.email) || null });
  });

  router.post('/api/reports', async (req, res) => {
    const session = ctx.authorize(req, res, { mutates: true });
    const body = await readJson(req);
    const offerId = validateText(body.offerId, 'Offer ID', 64);
    const reason = validateText(body.reason, 'Reason', MAX_REASON);
    const offer = ctx.readOffer(offerId);
    if (!offer) throw new HttpError(404, 'Offer ID not found.');
    const id = ctx.newId();
    ctx.transaction(() => {
      ctx.sql.insertReport.run(id, offer.id, offer.issued_by_email || offer.candidate_email, reason, session.user.email, ctx.clock());
      ctx.audit('REPORT', session.user.email, offer.id);
    });
    sendJson(res, 201, { id });
  });

  router.post('/api/appeals', async (req, res) => {
    const session = ctx.authorize(req, res, { mutates: true });
    const explanation = validateText((await readJson(req)).explanation, 'Explanation', MAX_REASON);
    const entry = ctx.sql.activeBlacklistId.get(session.user.email);
    if (!entry) throw new HttpError(409, 'There is no active blacklist to appeal.');
    ctx.transaction(() => {
      ctx.sql.markAppealed.run(explanation, entry.id);
      ctx.audit('APPEAL', session.user.email, session.user.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/organizations', (req, res) => {
    adminOnly(req, res);
    sendJson(res, 200, { organizations: ctx.sql.unverifiedOrganizations.all() });
  });

  router.post(new RegExp(`^/api/admin/organizations/${ID}/verify$`), (req, res, [id]) => {
    const session = adminOnly(req, res, true);
    const organization = ctx.sql.userById.get(id);
    if (!organization || organization.role !== 'hr') throw new HttpError(404, 'Organization not found.');
    ctx.transaction(() => {
      ctx.sql.verifyUser.run(organization.id);
      ctx.audit('ORG_VERIFIED', session.user.email, organization.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/reports', (req, res) => {
    adminOnly(req, res);
    sendJson(res, 200, { reports: ctx.sql.openReports.all() });
  });

  router.post(new RegExp(`^/api/admin/reports/${ID}/decision$`), async (req, res, [id]) => {
    const session = adminOnly(req, res, true);
    const decision = validateChoice((await readJson(req)).decision, ['blacklist', 'dismiss'], 'Choose blacklist or dismiss.');
    const report = ctx.sql.openReportById.get(id);
    if (!report) throw new HttpError(404, 'Open report not found.');
    const blacklisting = decision === 'blacklist';
    ctx.transaction(() => {
      ctx.sql.setReportState.run(blacklisting ? 'Blacklisted' : 'Dismissed', report.id);
      if (blacklisting) ctx.sql.upsertBlacklist.run(ctx.newId(), report.subject_email, report.reason, ctx.clock());
      ctx.audit(blacklisting ? 'BLACKLIST' : 'REPORT_DISMISSED', session.user.email, report.subject_email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/appeals', (req, res) => {
    adminOnly(req, res);
    sendJson(res, 200, { appeals: ctx.sql.openAppeals.all() });
  });

  router.post(new RegExp(`^/api/admin/appeals/${ID}/decision$`), async (req, res, [id]) => {
    const session = adminOnly(req, res, true);
    const decision = validateChoice((await readJson(req)).decision, ['lift', 'uphold'], 'Choose lift or uphold.');
    const appeal = ctx.sql.appealById.get(id);
    if (!appeal) throw new HttpError(404, 'Appeal not found.');
    const lifting = decision === 'lift';
    ctx.transaction(() => {
      ctx.sql.setBlacklistState.run(lifting ? 'Lifted' : 'Active', appeal.id);
      ctx.audit(lifting ? 'APPEAL_ACCEPTED' : 'APPEAL_REJECTED', session.user.email, appeal.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/audit/verify', (req, res) => {
    adminOnly(req, res);
    const entries = ctx.sql.allAudit.all();
    sendJson(res, 200, { valid: ctx.auditChainIsValid(entries), entries: entries.length });
  });
}

module.exports = { registerModerationRoutes };
