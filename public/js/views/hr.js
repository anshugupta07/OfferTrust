import { request, post } from '../api.js';
import { act, field, form, h } from '../dom.js';
import { state } from '../state.js';
import { hrIssueForm } from './offer-form.js';
import { offerTable, section } from './shared.js';

const decide = (id, decision) => post(`/api/offers/${id}/decision`, { decision });

export async function hrQueueView() {
  const { offers } = await request('/api/offers');
  if (!state.me.verified) {
    return [section('Organization verification', h('p', {}, 'Your organization is awaiting administrator verification.'))];
  }
  const withActions = offers.map((offer) => ({
    ...offer,
    actions: h('div', { class: 'row-actions' },
      act('Verify', () => decide(offer.id, 'verify'), false, `${offer.role}, ${offer.candidateEmail}`),
      act('Reject', () => decide(offer.id, 'reject'), true, `${offer.role}, ${offer.candidateEmail}`)),
  }));
  return [section('Verification queue', offerTable('Offers awaiting verification', withActions)), hrIssueForm()];
}

export async function hrLookupView() {
  const results = h('div', { id: 'lookup-results', 'aria-live': 'polite' },
    h('p', { class: 'help-text' }, 'Search verified offers by candidate email.'));
  return [
    form('Check a candidate for other offers', [field('Candidate email', 'candidateEmail', { type: 'email', required: true })],
      async (fields) => {
        const { offers } = await post('/api/offers/lookup', { email: fields.candidateEmail });
        results.replaceChildren(offers.length ? offerTable('Verified offers for this candidate', offers) : h('p', {}, 'No verified offers found.'));
      }, 'Check'),
    h('section', { 'aria-label': 'Lookup results' }, results),
  ];
}
