import { request, post } from '../api.js';
import { h, table } from '../dom.js';
import { say, state, money, errorMessage } from '../state.js';
import { candidateOfferForm } from './offer-form.js';
import { progressView, section, PROGRESS_OPTIONS } from './shared.js';

const IDLE_INSIGHT = 'Select “AI smart review” on an offer to see a private, explainable summary.';

function insightCard(offer, result) {
  const benchmark = result.benchmark
    ? `Verified benchmark: ${money.format(result.benchmark.min)}–${money.format(result.benchmark.max)} CTC across ${result.benchmark.count} offer${result.benchmark.count === 1 ? '' : 's'}.`
    : 'This is local decision support, not a guaranteed market valuation.';
  return h('article', { class: 'insight-card' },
    h('h3', {}, `AI smart review · ${offer.company} · ${offer.role}`),
    h('p', { class: 'insight-summary' }, result.summary),
    h('ul', {}, result.insights.map((text) => h('li', {}, text))),
    h('p', { class: 'help-text' }, benchmark));
}

function reviewButton(offer) {
  return h('button', {
    type: 'button',
    class: 'smart-review-button',
    'aria-label': `AI smart review for ${offer.company}, ${offer.role}`,
    onclick: async () => {
      try {
        const result = await request(`/api/offers/${offer.id}/insights`);
        document.getElementById('offer-insights').replaceChildren(insightCard(offer, result));
      } catch (error) {
        say(errorMessage(error, 'The smart review could not be loaded.'), true);
      }
    },
  }, 'AI smart review');
}

function progressSelect(offer) {
  return h('select', {
    'aria-label': `Progress for ${offer.company}, ${offer.role}`,
    onchange: async (event) => {
      try {
        await post(`/api/offers/${offer.id}/progress`, { progress: event.target.value });
        say('Offer progress updated.');
        await state.render({ moveFocus: true });
      } catch (error) {
        event.target.value = offer.progress;
        say(errorMessage(error), true);
      }
    },
  }, PROGRESS_OPTIONS.map((value) => h('option', { value, selected: value === offer.progress }, value)));
}

function consentToggle(offer) {
  return h('label', {}, h('input', {
    type: 'checkbox',
    checked: offer.consent,
    onchange: async (event) => {
      try {
        await post(`/api/offers/${offer.id}/consent`, { consent: event.target.checked });
        say(event.target.checked ? 'HR can now see this compensation.' : 'Compensation hidden from HR.');
      } catch (error) {
        event.target.checked = offer.consent;
        say(errorMessage(error), true);
      }
    },
  }), ` Share ${offer.company} offer with HR`);
}

export async function candidateOffersView() {
  const { offers } = await request('/api/offers');
  const rows = offers.map((offer) => [
    offer.id, offer.company, offer.role, offer.compensationHidden ? 'Hidden' : money.format(offer.ctc),
    offer.status, progressView(offer.progress),
    h('div', { class: 'row-actions' }, reviewButton(offer), progressSelect(offer), consentToggle(offer)),
  ]);
  return [
    section('AI offer insights',
      h('div', { id: 'offer-insights', 'aria-live': 'polite' }, h('p', { class: 'help-text' }, IDLE_INSIGHT)),
      h('p', { class: 'help-text' }, 'Generated on this server from aggregated verified offers. It does not replace financial or employment advice.')),
    candidateOfferForm(),
    section('My offers', table('Your submitted offers',
      ['ID', 'Company', 'Role', 'Compensation', 'Verification', 'Progress', 'Actions'], rows)),
  ];
}
