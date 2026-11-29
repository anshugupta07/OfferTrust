'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('API errors preserve structured messages without displaying object coercion', async () => {
  const { request } = await import('./public/js/api.js');
  const originalFetch = globalThis.fetch;
  const responses = [
    new Response(JSON.stringify({ error: { message: 'Database is unavailable.' } }), { status: 503 }),
    new Response(JSON.stringify({ error: { code: 'DATABASE_UNAVAILABLE' } }), { status: 503 }),
  ];
  globalThis.fetch = async () => responses.shift();

  try {
    await assert.rejects(request('/api/session'), { message: 'Database is unavailable.' });
    await assert.rejects(request('/api/session'), { message: 'The request could not be completed.' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function stubBrowser(t, responder) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const regions = { status: { textContent: '' }, alert: { textContent: '' } };
  globalThis.document = { getElementById: (id) => regions[id] };
  globalThis.fetch = responder;
  t.after(() => Object.assign(globalThis, original));
  return regions;
}

test('request sends JSON, adds the CSRF header to mutations and skips it for login', async (t) => {
  const seen = [];
  stubBrowser(t, async (url, init) => {
    seen.push({ url, init });
    return new Response('{"ok":true}', { status: 200 });
  });
  const { request, post } = await import('./public/js/api.js');
  const { state } = await import('./public/js/state.js');
  state.csrfToken = 'csrf-123';

  assert.deepEqual(await post('/api/offers', { role: 'SDE' }), { ok: true });
  await post('/api/login', { email: 'a@b.co' });
  await request('/api/offers');

  assert.equal(seen[0].init.headers['X-CSRF-Token'], 'csrf-123');
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json');
  assert.equal(seen[0].init.body, '{"role":"SDE"}');
  assert.equal(seen[1].init.headers['X-CSRF-Token'], undefined, 'login is CSRF exempt');
  assert.equal(seen[2].init.headers['X-CSRF-Token'], undefined, 'reads need no token');
  state.csrfToken = null;
});

test('request rejects invalid JSON and signs the user out on 401', async (t) => {
  const regions = stubBrowser(t, async () => new Response('<html>', { status: 200 }));
  const { request } = await import('./public/js/api.js');
  const { state } = await import('./public/js/state.js');
  await assert.rejects(request('/api/offers'), { message: 'The server returned an invalid response.' });

  let rendered = 0;
  state.render = async () => { rendered += 1; };
  state.me = { name: 'A' };
  globalThis.fetch = async () => new Response('{"error":"Your session has expired. Sign in again."}', { status: 401 });
  await assert.rejects(request('/api/offers'), { message: 'Your session has expired. Sign in again.' });
  assert.equal(state.me, null);
  assert.equal(rendered, 1);
  assert.match(regions.alert.textContent || regions.status.textContent, /session expired/i);
});

test('startup reports session-load failures in the assertive live region', async (t) => {
  const original = {
    fetch: globalThis.fetch,
    document: globalThis.document,
  };
  const regions = { status: { textContent: '' }, alert: { textContent: '' } };
  const element = () => ({
    attributes: {},
    children: [],
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    addEventListener() {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const appTitle = { hidden: false };
  const elements = { ...regions, nav: element(), view: element(), 'app-title': appTitle };
  globalThis.document = {
    title: '',
    getElementById: (id) => elements[id],
    createElement: element,
  };
  globalThis.fetch = async () => { throw new Error('Server unavailable.'); };

  const { state } = await import('./public/js/state.js');
  const previous = { me: state.me, csrfToken: state.csrfToken, setupRequired: state.setupRequired, render: state.render };
  state.me = null;
  state.csrfToken = null;
  state.setupRequired = false;
  t.after(() => {
    Object.assign(globalThis, original);
    Object.assign(state, previous);
  });

  await import(`./public/js/main.js?startup-test=${Date.now()}`);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(regions.alert.textContent, 'Server unavailable.');
});
