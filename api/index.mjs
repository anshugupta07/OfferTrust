import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';
import { URL } from 'node:url';
import serverModule from '../server.js';

const { createApplication } = serverModule;
const WebResponse = globalThis.Response;
let application;

function createResponseSink() {
  const headers = {};
  const chunks = [];
  return {
    headersSent: false,
    statusCode: 200,
    setHeader(name, value) {
      headers[name] = value;
    },
    writeHead(status, values = {}) {
      this.statusCode = status;
      Object.assign(headers, values);
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.body = Buffer.concat(chunks);
    },
    destroy() {
      this.body = Buffer.alloc(0);
    },
    toResponse() {
      return new WebResponse(this.body || Buffer.alloc(0), {
        status: this.statusCode,
        headers,
      });
    },
  };
}

export default {
  async fetch(request) {
    try {
      if (!application) {
        const app = createApplication();
        application = app.ready.then(() => app, (error) => {
          application = null;
          throw error;
        });
      }

      const app = await application;
      const url = new URL(request.url);
      const routePath = url.searchParams.get('__route');
      if (routePath) {
        url.searchParams.delete('__route');
        url.pathname = routePath;
      }

      const headers = Object.fromEntries(request.headers.entries());
      const req = Readable.from(request.body ? request.body : []);
      req.method = request.method;
      req.url = `${url.pathname}${url.search}`;
      req.headers = headers;
      req.socket = {
        remoteAddress: headers['x-forwarded-for']?.split(',')[0]?.trim() || 'unknown',
        encrypted: url.protocol === 'https:',
      };

      const res = createResponseSink();
      await app.handle(req, res);
      return res.toResponse();
    } catch (error) {
      globalThis.console.error(error);
      return WebResponse.json({
        error: error.code === 'OFFERTRUST_DEPLOYMENT_CONFIG'
          ? error.message
          : 'The service could not connect to its database. Check the Vercel Turso environment variables.',
      }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
  },
};
