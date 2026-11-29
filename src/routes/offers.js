'use strict';

const Core = require('../../core.js');
const { HttpError } = require('../errors');
const { readJson, sendJson } = require('../http');
const { validateEmail, validateOfferInput, parseDocument, validateChoice } = require('../validators');

const OFFER_ID = '([a-f0-9]{32})';

/** Candidates see their own offers; verified HR sees their company's pending queue. */
function listOffers(ctx, user) {
  if (user.role === 'candidate') {
    return ctx.sql.offersByCandidate.all(user.email);
  }
  if (user.role === 'hr' && user.verified) {
    return ctx.sql.pendingOffersByCompany.all(user.company);
  }
  return [];
}

function findDuplicate(ctx, offer) {
  return ctx.sql.findDuplicate.get(
    offer.fileHash, offer.fileHash, offer.candidate, offer.company.toLowerCase(), offer.role.toLowerCase());
}

function registerOfferRoutes(router, ctx) {
  router.get('/api/dashboard', (req, res) => {
    ctx.getSession(req, res); // public aggregate; refreshes a live session if one exists
    sendJson(res, 200, { stats: ctx.verifiedStats() });
  });

  router.get(new RegExp(`^/api/offers/${OFFER_ID}/insights$`), (req, res, [id]) => {
    const session = ctx.authorize(req, res, { roles: ['candidate'] });
    const offer = ctx.readOffer(id);
    if (!offer) throw new HttpError(404, 'Offer not found.');
    if (offer.candidate_email !== session.user.email) throw new HttpError(403, 'You do not own this offer.');
    const subject = { ...offer, status: ctx.offerStatus(offer) };
    sendJson(res, 200, Core.offerInsights(subject, ctx.verifiedStats(), ctx.clock()));
  });

  router.get('/api/offers', (req, res) => {
    const session = ctx.authorize(req, res);
    sendJson(res, 200, { offers: listOffers(ctx, session.user).map((row) => ctx.safeOffer(row, session.user)) });
  });

  router.post('/api/offers/lookup', async (req, res, _params, services) => {
    const session = ctx.authorize(req, res, { roles: ['hr'], mutates: true, verifiedHr: true });
    if (!services.lookupLimiter.take(session.user.id)) throw new HttpError(429, 'Too many lookups. Try again later.');
    const email = validateEmail((await readJson(req)).email);
    const rows = ctx.sql.verifiedOffersByCandidate.all(email).filter((row) => ctx.offerStatus(row) === Core.STATUS.VERIFIED);
    ctx.transaction(() => ctx.audit('LOOKUP', session.user.email, email));
    sendJson(res, 200, { offers: rows.map((row) => ctx.safeOffer(row, session.user)) });
  });

  router.post('/api/offers', async (req, res) => {
    const session = ctx.authorize(req, res, { roles: ['candidate', 'hr'], mutates: true, verifiedHr: true });
    const { user } = session;
    const body = await readJson(req);
    const issuing = user.role === 'hr';
    if (ctx.hasActiveBlacklist(user.email)) throw new HttpError(403, 'Your account is blacklisted. Submit an appeal.');

    const document = parseDocument(body, !issuing);
    const fileHash = document ? ctx.digest(document.bytes) : '';
    const offer = validateOfferInput(body, user, fileHash);
    const existing = findDuplicate(ctx, offer);
    if (existing) {
      ctx.transaction(() => ctx.audit('DUPLICATE_BLOCKED', user.email, existing.id));
      throw new HttpError(409, `Duplicate detected (matches offer ${existing.id}).`);
    }

    const id = ctx.newId();
    const status = issuing ? Core.STATUS.VERIFIED : Core.STATUS.PENDING;
    ctx.transaction(() => {
      ctx.sql.insertOffer.run(id, offer.candidate, offer.company, offer.role, offer.fixed, offer.variable,
        offer.expires, offer.fileHash, status, issuing ? user.email : '', ctx.clock());
      ctx.audit(issuing ? 'ISSUE' : 'UPLOAD', user.email, id);
    });
    sendJson(res, 201, { id });
  });

  router.post(new RegExp(`^/api/offers/${OFFER_ID}/decision$`), async (req, res, [id]) => {
    const session = ctx.authorize(req, res, { roles: ['hr'], mutates: true });
    const { user } = session;
    const body = await readJson(req);
    const offer = ctx.readOffer(id);
    if (!offer) throw new HttpError(404, 'Offer not found.');
    if (!user.verified || offer.company.toLowerCase() !== user.company.toLowerCase()) {
      throw new HttpError(403, 'You do not have permission to review this offer.');
    }
    if (offer.status !== Core.STATUS.PENDING) throw new HttpError(409, 'This offer has already been reviewed.');
    const decision = validateChoice(body.decision, ['verify', 'reject'], 'Choose verify or reject.');
    const status = decision === 'verify' ? Core.STATUS.VERIFIED : Core.STATUS.REJECTED;
    ctx.transaction(() => {
      ctx.sql.setOfferStatus.run(status, offer.id);
      ctx.audit(`OFFER_${status.toUpperCase().replace(/ /g, '_')}`, user.email, offer.id);
    });
    sendJson(res, 200, { ok: true });
  });

  /** Shared guard for candidate-owned offer mutations. */
  async function ownedOffer(req, res, id) {
    const session = ctx.authorize(req, res, { roles: ['candidate'], mutates: true });
    const body = await readJson(req);
    const offer = ctx.readOffer(id);
    if (!offer) throw new HttpError(404, 'Offer not found.');
    if (offer.candidate_email !== session.user.email) throw new HttpError(403, 'You do not own this offer.');
    return { session, body, offer };
  }

  router.post(new RegExp(`^/api/offers/${OFFER_ID}/progress$`), async (req, res, [id]) => {
    const { session, body, offer } = await ownedOffer(req, res, id);
    const progress = validateChoice(body.progress, Core.PROGRESS, 'Choose a valid offer progress status.');
    ctx.transaction(() => {
      ctx.sql.setOfferProgress.run(progress, offer.id);
      ctx.audit('PROGRESS', session.user.email, offer.id);
    });
    sendJson(res, 200, { ok: true });
  });

  router.post(new RegExp(`^/api/offers/${OFFER_ID}/consent$`), async (req, res, [id]) => {
    const { session, body, offer } = await ownedOffer(req, res, id);
    if (typeof body.consent !== 'boolean') throw new HttpError(400, 'Consent must be true or false.');
    ctx.transaction(() => {
      ctx.sql.setOfferConsent.run(body.consent ? 1 : 0, offer.id);
      ctx.audit(body.consent ? 'CONSENT_GRANTED' : 'CONSENT_REVOKED', session.user.email, offer.id);
    });
    sendJson(res, 200, { ok: true });
  });
}

module.exports = { registerOfferRoutes };
