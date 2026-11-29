'use strict';

const { HttpError } = require('../errors');
const { readJson, sendJson } = require('../http');
const { validateText, validateChoice } = require('../validators');

const ID = '([a-f0-9]{32})';
const MAX_REASON = 500;

function registerModerationRoutes(router, ctx) {
  const adminOnly = (req, res, mutates = false) => ctx.authorize(req, res, { roles: ['admin'], mutates });

  router.get('/api/my-appeal', async (req, res) => {
    const session = await ctx.authorize(req, res);
    sendJson(res, 200, { entry: await ctx.sql.blacklistEntryFor.get(session.user.email) || null });
  });

  router.post('/api/reports', async (req, res) => {
    const session = await ctx.authorize(req, res, { mutates: true });
    const body = await readJson(req);
    const offerId = validateText(body.offerId, 'Offer ID', 64);
    const reason = validateText(body.reason, 'Reason', MAX_REASON);
    const offer = await ctx.readOffer(offerId);
    if (!offer) throw new HttpError(404, 'Offer ID not found.');
    const id = ctx.newId();
    await ctx.transaction(async (tx) => {
      await tx.sql.insertReport.run(id, offer.id, offer.issued_by_email || offer.candidate_email, reason, session.user.email, ctx.clock());
      await tx.audit('REPORT', session.user.email, offer.id);
    });
    sendJson(res, 201, { id });
  });

  router.post('/api/appeals', async (req, res) => {
    const session = await ctx.authorize(req, res, { mutates: true });
    const explanation = validateText((await readJson(req)).explanation, 'Explanation', MAX_REASON);
    const entry = await ctx.sql.activeBlacklistId.get(session.user.email);
    if (!entry) throw new HttpError(409, 'There is no active blacklist to appeal.');
    await ctx.transaction(async (tx) => {
      const result = await tx.sql.markAppealed.run(explanation, entry.id);
      if (!result.changes) throw new HttpError(409, 'This blacklist entry is no longer available to appeal.');
      await tx.audit('APPEAL', session.user.email, session.user.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/organizations', async (req, res) => {
    await adminOnly(req, res);
    sendJson(res, 200, { organizations: await ctx.sql.unverifiedOrganizations.all() });
  });

  router.post(new RegExp(`^/api/admin/organizations/${ID}/verify$`), async (req, res, [id]) => {
    const session = await adminOnly(req, res, true);
    const organization = await ctx.sql.userById.get(id);
    if (!organization || organization.role !== 'hr') throw new HttpError(404, 'Organization not found.');
    await ctx.transaction(async (tx) => {
      const result = await tx.sql.verifyUser.run(organization.id);
      if (result.changes) await tx.audit('ORG_VERIFIED', session.user.email, organization.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/reports', async (req, res) => {
    await adminOnly(req, res);
    sendJson(res, 200, { reports: await ctx.sql.openReports.all() });
  });

  router.post(new RegExp(`^/api/admin/reports/${ID}/decision$`), async (req, res, [id]) => {
    const session = await adminOnly(req, res, true);
    const decision = validateChoice((await readJson(req)).decision, ['blacklist', 'dismiss'], 'Choose blacklist or dismiss.');
    const report = await ctx.sql.openReportById.get(id);
    if (!report) throw new HttpError(404, 'Open report not found.');
    const blacklisting = decision === 'blacklist';
    await ctx.transaction(async (tx) => {
      const result = await tx.sql.setReportState.run(blacklisting ? 'Blacklisted' : 'Dismissed', report.id);
      if (!result.changes) throw new HttpError(409, 'This report has already been reviewed.');
      if (blacklisting) await tx.sql.upsertBlacklist.run(ctx.newId(), report.subject_email, report.reason, ctx.clock());
      await tx.audit(blacklisting ? 'BLACKLIST' : 'REPORT_DISMISSED', session.user.email, report.subject_email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/appeals', async (req, res) => {
    await adminOnly(req, res);
    sendJson(res, 200, { appeals: await ctx.sql.openAppeals.all() });
  });

  router.post(new RegExp(`^/api/admin/appeals/${ID}/decision$`), async (req, res, [id]) => {
    const session = await adminOnly(req, res, true);
    const decision = validateChoice((await readJson(req)).decision, ['lift', 'uphold'], 'Choose lift or uphold.');
    const appeal = await ctx.sql.appealById.get(id);
    if (!appeal) throw new HttpError(404, 'Appeal not found.');
    const lifting = decision === 'lift';
    await ctx.transaction(async (tx) => {
      const result = await tx.sql.setBlacklistState.run(lifting ? 'Lifted' : 'Active', appeal.id);
      if (!result.changes) throw new HttpError(409, 'This appeal has already been reviewed.');
      await tx.audit(lifting ? 'APPEAL_ACCEPTED' : 'APPEAL_REJECTED', session.user.email, appeal.email);
    });
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/admin/audit/verify', async (req, res) => {
    await adminOnly(req, res);
    const entries = await ctx.sql.allAudit.all();
    sendJson(res, 200, { valid: ctx.auditChainIsValid(entries), entries: entries.length });
  });
}

module.exports = { registerModerationRoutes };
