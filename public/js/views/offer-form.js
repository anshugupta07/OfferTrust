import { post } from '../api.js';
import { field, form } from '../dom.js';
import { say, state } from '../state.js';

const MAX_FILE = 2 * 1024 * 1024;
const MAX_PAY = 1000000000;
const CHUNK = 0x8000;

async function encodeFile(file) {
  if (!file) return null;
  if (file.size > MAX_FILE) throw new Error('File must be PDF/PNG/JPG up to 2 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return { fileName: file.name.slice(0, 80), mimeType: file.type, base64: btoa(binary) };
}

async function submitOffer(fields, formElement, issuing) {
  const file = formElement.elements.file.files[0];
  if (!issuing && !file) throw new Error('Attach the offer letter (PDF/PNG/JPG).');
  await post('/api/offers', {
    company: fields.company,
    candidateEmail: fields.candidateEmail,
    role: fields.role,
    fixed: Number(fields.fixed),
    variable: Number(fields.variable),
    expires: fields.expires || '',
    document: await encodeFile(file),
  });
  formElement.reset();
  say(issuing ? 'Offer issued.' : 'Offer submitted for verification.');
  await state.render({ moveFocus: true });
}

const payFields = (suffix) => [
  field(`Fixed pay${suffix}`, 'fixed', { type: 'number', min: 0, max: MAX_PAY, required: true, inputmode: 'numeric' }),
  field(`Variable pay${suffix}`, 'variable', { type: 'number', min: 0, max: MAX_PAY, required: true, inputmode: 'numeric' }),
];

export const candidateOfferForm = () => form('Submit an offer for verification', [
  field('Company', 'company', { required: true, maxlength: 80, autocomplete: 'organization' }),
  field('Role', 'role', { required: true, maxlength: 80 }),
  ...payFields(' (annual)'),
  field('Expiry date (optional)', 'expires', { type: 'date' }),
  field('Offer letter file (PDF/PNG/JPG, max 2 MB)', 'file', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg', required: true },
    'input', 'The server validates the file and keeps only its fingerprint; the original is discarded.'),
], (fields, element) => submitOffer(fields, element, false), 'Submit for verification');

export const hrIssueForm = () => form('Issue an official offer', [
  field('Candidate email', 'candidateEmail', { type: 'email', required: true, autocomplete: 'off' }),
  field('Role', 'role', { required: true, maxlength: 80 }),
  ...payFields(''),
  field('Expiry date (optional)', 'expires', { type: 'date' }),
  field('Letter (optional, PDF/PNG/JPG, max 2 MB)', 'file', { type: 'file', accept: '.pdf,.png,.jpg,.jpeg' }),
], (fields, element) => submitOffer(fields, element, true), 'Issue offer');
