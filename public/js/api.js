import { state, say } from './state.js';

const CSRF_EXEMPT = new Set(['/api/login', '/api/register', '/api/setup']);
const FALLBACK_ERROR = 'The request could not be completed.';

function responseErrorMessage(data) {
  if (typeof data.error === 'string' && data.error.trim()) return data.error;
  if (data.error && typeof data.error.message === 'string' && data.error.message.trim()) {
    return data.error.message;
  }
  return FALLBACK_ERROR;
}

/** JSON request helper. Adds the CSRF header, parses errors and handles expired sessions. */
export async function request(url, options = {}) {
  const method = options.method || 'GET';
  const headers = { Accept: 'application/json' };
  const init = { method, credentials: 'same-origin', headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  if (!['GET', 'HEAD'].includes(method) && state.csrfToken && !CSRF_EXEMPT.has(url)) {
    headers['X-CSRF-Token'] = state.csrfToken;
  }

  const response = await fetch(url, init);
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error('The server returned an invalid response.');
  }
  if (response.status === 401 && url !== '/api/session') {
    state.me = null;
    state.csrfToken = null;
    state.setupRequired = false;
    say('Your session expired. Sign in again to continue.', true);
    await state.render({ moveFocus: true });
  }
  if (!response.ok) throw new Error(responseErrorMessage(data));
  return data;
}

export const post = (url, body = {}) => request(url, { method: 'POST', body });
