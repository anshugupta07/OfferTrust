'use strict';

const Core = require('../core.js');
const { HttpError } = require('./errors');
const { MAX_FILE_BYTES, MAX_PAY, PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } = require('./config');

const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 80;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BASE64 = /^[a-zA-Z0-9+/]+={0,2}$/;

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const normalizeEmail = (value) => String(value || '').trim().toLowerCase();

function validateEmail(value) {
  const email = normalizeEmail(value);
  if (email.length > MAX_EMAIL_LENGTH || !Core.isValidEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
  return email;
}

function validateText(value, label, maxLength) {
  if (typeof value !== 'string') throw new HttpError(400, `${label} is required.`);
  const text = value.trim();
  if (!text || text.length > maxLength) throw new HttpError(400, `${label} must be between 1 and ${maxLength} characters.`);
  return text;
}

const validateName = (value) => validateText(value, 'Name', MAX_NAME_LENGTH);

function validatePassword(value) {
  if (typeof value !== 'string' || value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new HttpError(400, `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`);
  }
  return value;
}

/** Accepts '' / null / undefined (no expiry) or a real calendar date as YYYY-MM-DD. */
function validateExpiry(value) {
  if (value === '' || value == null) return '';
  const expires = String(value);
  const date = ISO_DATE.test(expires) ? new Date(`${expires}T00:00:00.000Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== expires) {
    throw new HttpError(400, 'Expiry date is invalid.');
  }
  return expires;
}

function validatePay(body, field) {
  const amount = body[field];
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > MAX_PAY) {
    throw new HttpError(400, `${field} pay must be a number between 0 and 1,000,000,000.`);
  }
  return amount;
}

/**
 * Validate an offer submission for the signed-in user.
 * Candidates always submit for themselves; HR always issues for their own company.
 */
function validateOfferInput(body, user, fileHash) {
  const candidate = user.role === 'candidate' ? user.email : validateEmail(body.candidateEmail);
  const company = user.role === 'hr'
    ? user.company
    : validateText(body.company, 'Company', MAX_NAME_LENGTH).replace(/\s+/g, ' ').toLowerCase();
  const offer = {
    candidate,
    company,
    role: validateText(body.role, 'Role', MAX_NAME_LENGTH),
    fixed: validatePay(body, 'fixed'),
    variable: validatePay(body, 'variable'),
    expires: validateExpiry(body.expires),
    fileHash,
  };
  const errors = Core.validateOffer(offer);
  if (errors.length) throw new HttpError(400, errors.join(' '));
  return offer;
}

/** Decode and verify an uploaded offer letter. Returns `{ bytes }` or null when optional and absent. */
function parseDocument(body, required) {
  if (!body.document) {
    if (required) throw new HttpError(400, 'Attach the offer letter (PDF/PNG/JPG).');
    return null;
  }
  const { document } = body;
  if (!isRecord(document) || typeof document.base64 !== 'string' || typeof document.mimeType !== 'string') {
    throw new HttpError(400, 'Offer letter data is invalid.');
  }
  const encoded = document.base64;
  const maxEncodedLength = Math.ceil(MAX_FILE_BYTES * 4 / 3) + 8;
  if (!encoded || encoded.length > maxEncodedLength || !BASE64.test(encoded)) {
    throw new HttpError(400, 'Offer letter must be PDF/PNG/JPG up to 2 MB.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  const roundTrips = bytes.toString('base64') === encoded;
  if (bytes.length > MAX_FILE_BYTES || !roundTrips || !Core.isValidOfferDocument(document.mimeType, bytes)) {
    throw new HttpError(400, 'The selected file is not a valid PDF, PNG, or JPG up to 2 MB.');
  }
  return { bytes };
}

/** Return `value` if it is one of `allowed`, otherwise throw a 400 with `message`. */
function validateChoice(value, allowed, message) {
  if (!allowed.includes(value)) throw new HttpError(400, message);
  return value;
}

module.exports = {
  isRecord, normalizeEmail, validateEmail, validateName, validatePassword, validateText,
  validateExpiry, validateOfferInput, parseDocument, validateChoice,
};
