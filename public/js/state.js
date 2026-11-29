/** Shared client state and the two live regions used to announce results. */
export const money = new Intl.NumberFormat('en-IN');

export const state = {
  me: null,
  csrfToken: null,
  setupRequired: false,
  startupError: '',
  tab: 'dashboard',
  /** Replaced by main.js; lets any module request a re-render without circular imports. */
  render: async () => {},
};

const FALLBACK_ERROR = 'The request could not be completed.';
export const errorMessage = (error, fallback = FALLBACK_ERROR) => (error instanceof Error ? error.message : fallback);

/** Announce a success (polite) or failure (assertive) message to assistive technology. */
export function say(message, bad = false) {
  const status = document.getElementById('status');
  const alert = document.getElementById('alert');
  (bad ? status : alert).textContent = '';
  (bad ? alert : status).textContent = message;
}
