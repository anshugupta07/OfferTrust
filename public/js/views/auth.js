import { post } from '../api.js';
import { field, form, h } from '../dom.js';
import { say, state } from '../state.js';

const PASSWORD_HELP = 'Use at least 12 characters.';
const HOME_TAB = { candidate: 'offers', hr: 'queue', admin: 'review' };
let activeAuthView = 'login';

async function signedIn(result, message) {
  state.me = result.user;
  state.csrfToken = result.csrfToken;
  state.setupRequired = false;
  state.tab = HOME_TAB[result.user.role];
  say(message);
  await state.render({ moveFocus: true });
}

const setupAdmin = async (fields) => signedIn(
  await post('/api/setup', { setupToken: fields.setupToken, name: fields.name, email: fields.email, password: fields.password }),
  'Administrator account created.');

const register = async (fields) => signedIn(
  await post('/api/register', { name: fields.name, email: fields.rEmail, password: fields.rPassword, role: fields.role, company: fields.company }),
  'Welcome to OfferTrust.');

const login = async (fields) => {
  const result = await post('/api/login', { email: fields.email, password: fields.password });
  await signedIn(result, `Signed in as ${result.user.name}.`);
};

function setupCard() {
  return form('Set up your administrator account', [
    h('p', { class: 'help-text' }, 'This one-time step is for the site administrator. Enter the setup code shown when the site was started. Candidates and company representatives can register after setup.'),
    field('Setup token', 'setupToken', { required: true, autocomplete: 'off', spellcheck: 'false' }),
    field('Full name', 'name', { required: true, maxlength: 80, autocomplete: 'name' }),
    field('Email', 'email', { type: 'email', required: true, autocomplete: 'email' }),
    field('Password', 'password', { type: 'password', required: true, minlength: 12, maxlength: 128, autocomplete: 'new-password' }, 'input', PASSWORD_HELP),
  ], setupAdmin, 'Create administrator', 'setup-card');
}

function registrationCard() {
  const role = h('select', { id: 'role', name: 'role' },
    h('option', { value: 'candidate' }, 'Candidate'),
    h('option', { value: 'hr' }, 'Company representative'));
  const company = field('Company', 'company', { maxlength: 80, autocomplete: 'organization' });
  const companyInput = company.querySelector('input');
  const syncCompany = () => {
    const isHr = role.value === 'hr';
    company.hidden = !isHr;
    companyInput.required = isHr;
    if (!isHr) companyInput.value = '';
  };
  role.addEventListener('change', syncCompany);
  syncCompany();

  return form('Create an account', [
    h('p', { class: 'help-text' }, 'Join as a candidate or company representative. Company accounts need administrator verification before reviewing offers.'),
    field('Full name', 'name', { required: true, maxlength: 80, autocomplete: 'name' }),
    field('Email', 'rEmail', { type: 'email', required: true, autocomplete: 'email' }),
    field('Password', 'rPassword', { type: 'password', required: true, minlength: 12, maxlength: 128, autocomplete: 'new-password' }, 'input', PASSWORD_HELP),
    h('div', { class: 'form-field' }, h('label', { for: 'role' }, 'Account type'), role),
    company,
  ], register, 'Create account');
}

const loginCard = () => form('Welcome back', [
  h('p', { class: 'help-text' }, 'Sign in to manage your offers or review them as a company representative. For your security, you will be signed out after 30 minutes of inactivity.'),
  field('Email', 'email', { type: 'email', required: true, autocomplete: 'username' }),
  field('Password', 'password', { type: 'password', required: true, maxlength: 128, autocomplete: 'current-password' }),
], login, 'Sign in');

function authIntro(isSetup) {
  return h('aside', { class: 'auth-aside', 'aria-label': 'OfferTrust overview' },
    h('p', { class: 'eyebrow' }, isSetup ? 'First-time setup' : 'A clearer way to verify offers'),
    h('h1', {}, isSetup ? 'Start with a trusted administrator.' : 'Make your next career move with confidence.'),
    h('p', { class: 'auth-description' }, isSetup
      ? 'Create the administrator account that will review company representatives and keep the workspace trustworthy.'
      : 'Keep recruitment offers transparent, track each decision, and share compensation details only when you choose.'),
    h('ul', { class: 'auth-benefits' },
      h('li', {}, 'Consent-first compensation sharing'),
      h('li', {}, 'Offer review and duplicate detection'),
      h('li', {}, 'Clear status from offer to joining')));
}

function authSwitcher() {
  const selectView = async (view) => {
    if (activeAuthView === view) return;
    activeAuthView = view;
    await state.render();
    const selected = document.querySelector('.auth-switch button[aria-pressed="true"]');
    if (selected) selected.focus();
  };

  return h('div', { class: 'auth-switch', role: 'group', 'aria-label': 'Account access' },
    h('button', {
      type: 'button',
      class: activeAuthView === 'login' ? '' : 'alt',
      'aria-pressed': activeAuthView === 'login',
      onclick: () => selectView('login'),
    }, 'Sign in'),
    h('button', {
      type: 'button',
      class: activeAuthView === 'register' ? '' : 'alt',
      'aria-pressed': activeAuthView === 'register',
      onclick: () => selectView('register'),
    }, 'Create account'));
}

/** Show administrator setup only before bootstrap; otherwise expose regular account access. */
export const authView = () => {
  if (state.setupRequired) {
    return [h('div', { class: 'auth-layout auth-setup' },
      authIntro(true),
      h('div', { class: 'auth-panel' }, setupCard()))];
  }

  return [h('div', { class: 'auth-layout' },
    authIntro(false),
    h('div', { class: 'auth-panel' },
      h('p', { class: 'auth-panel-title' }, 'Your OfferTrust account'),
      authSwitcher(),
      activeAuthView === 'login' ? loginCard() : registrationCard()))];
};
