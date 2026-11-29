import { h, table } from '../dom.js';
import { state, money } from '../state.js';

export const PROGRESS_STAGES = ['Offered', 'Accepted', 'Joined'];
export const PROGRESS_OPTIONS = ['Offered', 'Accepted', 'Declined', 'Withdrawn', 'Joined'];

/** Visual + accessible progress indicator for an offer. */
export function progressView(progress) {
  if (progress === 'Declined' || progress === 'Withdrawn') {
    return h('span', { class: `progress-outcome progress-${progress.toLowerCase()}` }, progress);
  }
  const current = PROGRESS_STAGES.indexOf(progress);
  if (current < 0) return h('span', { class: 'progress-outcome' }, progress || 'Status unavailable');
  return h('ol', { class: 'offer-progress', 'aria-label': `Offer progress: ${progress}` }, PROGRESS_STAGES.map((stage, index) =>
    h('li', {
      class: index < current ? 'is-complete' : index === current ? 'is-current' : '',
      'aria-current': index === current ? 'step' : null,
    }, stage)));
}

export const formatCompensation = (offer) => (offer.compensationHidden
  ? 'Hidden (no consent)'
  : `${money.format(offer.ctc)} (${money.format(offer.fixed)} + ${money.format(offer.variable)})`);

export function offerTable(caption, offers) {
  const isHr = state.me.role === 'hr';
  const heads = ['ID', ...(isHr ? ['Candidate'] : []), 'Company', 'Role', 'Compensation', 'Verification', 'Progress', 'Actions'];
  const rows = offers.map((offer) => [
    offer.id,
    ...(isHr ? [offer.candidateEmail] : []),
    offer.company, offer.role, formatCompensation(offer), offer.status, progressView(offer.progress), offer.actions || '',
  ]);
  return table(caption, heads, rows);
}

let nextSection = 0;
export const section = (title, ...children) => {
  nextSection += 1;
  const id = `section-title-${nextSection}`;
  return h('section', { 'aria-labelledby': id }, h('h2', { id }, title), ...children);
};
