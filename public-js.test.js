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
