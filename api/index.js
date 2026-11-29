'use strict';

const { URL } = require('node:url');
const { createApplication } = require('../src/app-server.js');
let application;

module.exports = async function handler(req, res) {
  try {
    if (!application) {
      const app = createApplication();
      application = app.ready.then(() => app, (error) => {
        application = null;
        throw error;
      });
    };

    const app = await application;
    const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
    const routePath = url.searchParams.get('__route');
    if (routePath) {
      url.searchParams.delete('__route');
      url.pathname = routePath;
    }

    req.url = `${url.pathname}${url.search}`;
    await app.handle(req, res);
  } catch (error) {
    globalThis.console.error(error);
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({
      error: error.code === 'OFFERTRUST_DEPLOYMENT_CONFIG'
        ? error.message
        : 'The service could not connect to its database. Check the Vercel Turso environment variables.',
    }));
  }
}
