'use strict';

const { createApplication } = require('../server');

let application;

module.exports = async function handler(req, res) {
  if (!application) {
    const app = createApplication();
    application = app.ready.then(() => app, (error) => {
      application = null;
      throw error;
    });
  }
  const app = await application;
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const routePath = requestUrl.searchParams.get('__route');
  if (routePath) {
    requestUrl.searchParams.delete('__route');
    req.url = `${routePath}${requestUrl.search}`;
  }
  await app.handle(req, res);
};
