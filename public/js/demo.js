import { h, table } from './dom.js';
import { section } from './views/shared.js';

const sampleStats = [
  ['Northstar Analytics', 'Software Engineer', '18', '₹28,40,000', '₹18,00,000', '₹42,00,000'],
  ['Cedar Labs', 'Product Designer', '11', '₹21,60,000', '₹15,00,000', '₹31,00,000'],
  ['Harbor Systems', 'Data Analyst', '9', '₹17,20,000', '₹12,00,000', '₹24,00,000'],
];

const sampleOffers = [
  ['Northstar Analytics', 'Software Engineer', '₹28,40,000', 'Verified', 'Accepted'],
  ['Cedar Labs', 'Product Designer', 'Hidden until consent', 'Pending verification', 'Offered'],
];

const views = [
  ['dashboard', 'Transparency'],
  ['candidate', 'Candidate preview'],
  ['hr', 'HR preview'],
];

const nav = document.getElementById('nav');
const view = document.getElementById('view');
const title = document.getElementById('app-title');
let selectedView = 'dashboard';

title.textContent = 'OfferTrust static demo';
title.hidden = false;

function renderDashboard() {
  return section('Transparency dashboard',
    h('p', {}, 'Sample aggregates of verified offers. Candidate details are not shown.'),
    table('Sample verified offer statistics by company and role',
      ['Company', 'Role', 'Offers', 'Average CTC', 'Min', 'Max'], sampleStats));
}

function renderCandidate() {
  return section('Candidate experience preview',
    h('p', {}, 'A sample of how candidates can follow offer progress and control compensation sharing.'),
    table('Sample candidate offers',
      ['Company', 'Role', 'Compensation', 'Verification', 'Progress'], sampleOffers));
}

function renderHr() {
  return section('HR review preview',
    h('p', {}, 'Sample review queue. Compensation stays hidden unless a candidate grants consent.'),
    table('Sample HR verification queue',
      ['Company', 'Role', 'Compensation', 'Review status'], [
        ['Cedar Labs', 'Product Designer', 'Hidden until consent', 'Pending verification'],
        ['Harbor Systems', 'Data Analyst', 'Hidden until consent', 'Pending verification'],
      ]));
}

function render() {
  nav.replaceChildren(...views.map(([id, label]) => h('button', {
    type: 'button',
    class: 'alt',
    'aria-current': id === selectedView ? 'page' : null,
    onclick: () => {
      selectedView = id;
      render();
    },
  }, label)));

  view.replaceChildren(
    section('Static demo',
      h('p', { class: 'help-text' },
        'This Vercel site is a frontend-only preview. It uses fictional sample data; no accounts or offers are stored or sent to a database.')),
    selectedView === 'dashboard' ? renderDashboard()
      : selectedView === 'candidate' ? renderCandidate()
        : renderHr(),
  );
}

render();
