import { request, post } from './api.js';
import { h } from './dom.js';
import { state, say, errorMessage } from './state.js';
import { authView } from './views/auth.js';
import { dashboardView } from './views/dashboard.js';
import { candidateOffersView } from './views/candidate.js';
import { hrQueueView, hrLookupView } from './views/hr.js';
import { adminReviewView } from './views/admin.js';
import { reportView } from './views/report.js';

const TITLE = 'OfferTrust | Clear, verified offers';

function tabsFor(role) {
  const tabs = [['dashboard', 'Dashboard', dashboardView]];
  if (role === 'candidate') tabs.unshift(['offers', 'My offers', candidateOffersView]);
  if (role === 'hr') tabs.unshift(['queue', 'Verification', hrQueueView], ['lookup', 'Offer check', hrLookupView]);
  if (role === 'admin') tabs.unshift(['review', 'Admin review', adminReviewView]);
  tabs.push(['report', 'Report / Appeal', reportView]);
  return tabs;
}

async function signOut() {
  try {
    await post('/api/logout');
    state.me = null;
    state.csrfToken = null;
    state.tab = 'dashboard';
    say('Signed out.');
    await render();
  } catch (error) {
    say(errorMessage(error), true);
  }
}

function renderNav(nav, tabs) {
  nav.append(h('span', { class: 'user-badge' }, `${state.me.name} · ${state.me.role}`));
  for (const [id, label] of tabs) {
    nav.append(h('button', {
      type: 'button',
      class: 'alt',
      'aria-current': id === state.tab ? 'page' : null,
      onclick: () => { state.tab = id; render({ moveFocus: true }); },
    }, label));
  }
  nav.append(h('button', { type: 'button', class: 'sign-out', onclick: signOut }, 'Sign out'));
}

/** Give screen-reader and keyboard users a landmark to land on after the view changes. */
function focusHeading(view) {
  const heading = view.querySelector('h2');
  if (!heading) return;
  heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: false });
}

async function render({ moveFocus = false } = {}) {
  const nav = document.getElementById('nav');
  const view = document.getElementById('view');
  const appTitle = document.getElementById('app-title');
  appTitle.hidden = !state.me;
  nav.replaceChildren();
  view.replaceChildren();
  view.setAttribute('aria-busy', 'true');

  try {
    if (state.startupError) {
      view.append(h('section', { class: 'error-panel', 'aria-label': 'Server unavailable' },
        h('h2', {}, 'Account service unavailable'), h('p', {}, state.startupError)),
      ...authView());
      return;
    }
    if (!state.me) {
      document.title = TITLE;
      view.append(...authView());
      return;
    }
    const tabs = tabsFor(state.me.role);
    if (!tabs.some(([id]) => id === state.tab)) state.tab = tabs[0][0];
    renderNav(nav, tabs);
    document.title = `${tabs.find(([id]) => id === state.tab)[1]} | OfferTrust`;
    try {
      view.append(...await tabs.find(([id]) => id === state.tab)[2]());
    } catch (error) {
      say(errorMessage(error), true);
      if (!state.me) return render();
      view.append(h('section', { class: 'error-panel', 'aria-label': 'Could not load this page' },
        h('h2', {}, 'Could not load this page'),
        h('p', {}, 'Try again. If the problem continues, check the server logs.'),
        h('button', { type: 'button', class: 'alt', onclick: () => render() }, 'Reload this view')));
    }
    if (moveFocus) focusHeading(view);
  } finally {
    view.removeAttribute('aria-busy');
  }
}

async function init() {
  state.render = render;
  try {
    const session = await request('/api/session');
    state.me = session.user;
    state.csrfToken = session.csrfToken;
    state.setupRequired = session.setupRequired;
  } catch (error) {
    state.startupError = errorMessage(error, 'The account service is unavailable. Check the database configuration and reload.');
    state.setupRequired = false;
  }
  await render();
}

init();
