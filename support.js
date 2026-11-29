'use strict';
const { createApplication } = require('./src/app-server.js');


async function listen(app) {
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${app.server.address().port}`;
}

function sessionCookie(response) {
  const cookie = response.headers.get('set-cookie') || '';
  const match = /offertrust_session=([a-f0-9]{64})/i.exec(cookie);
  return match ? match[1] : '';
}

async function send(base, route, { method = 'GET', body, cookie, csrf, origin } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = `offertrust_session=${cookie}`;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  if (origin) headers.Origin = origin;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : {} };
}

async function createAdmin(base, token = 'setup-token-123') {
  const result = await send(base, '/api/setup', {
    method: 'POST',
    body: { setupToken: token, name: 'Test Admin', email: 'admin@example.test', password: 'TestAdmin!Password2026' },
  });
  return { ...result, cookie: sessionCookie(result.response) };
}

module.exports = { createApplication, listen, sessionCookie, send, createAdmin };
