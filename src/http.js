'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { HttpError } = require('./errors');
const { MAX_REQUEST_BYTES } = require('./config');
const { isRecord } = require('./validators');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
});

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
  "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'", "form-action 'self'",
].join('; ');

function setSecurityHeaders(res, { secure }) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function sendJson(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (status === 500) console.error(error);
  sendJson(res, status, { error: status === 500 ? 'The server could not complete this request.' : error.message });
}

/** Read and parse a size-limited JSON object request body. */
async function readJson(req) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) throw new HttpError(415, 'Send this request as JSON.');
  if (Number(req.headers['content-length'] || 0) > MAX_REQUEST_BYTES) throw new HttpError(413, 'Request body is too large.');

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!isRecord(parsed)) throw new Error('Expected a JSON object.');
    return parsed;
  } catch {
    throw new HttpError(400, 'Request body must be a valid JSON object.');
  }
}

/** Resolve a URL path to a file inside public/, or null. Blocks traversal and dotfiles. */
function resolveStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (relative.includes('\0') || relative.split('/').some((part) => part.startsWith('.'))) return null;
  const absolute = path.resolve(PUBLIC_DIR, relative);
  if (!absolute.startsWith(PUBLIC_DIR + path.sep) || !MIME_TYPES[path.extname(absolute)]) return null;
  return absolute;
}

async function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Method not allowed.');
  const file = resolveStaticPath(pathname);
  if (!file) throw new HttpError(404, 'Page not found.');
  let content;
  try {
    content = await fs.promises.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new HttpError(404, 'Page not found.');
    throw error;
  }
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[path.extname(file)],
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

module.exports = { setSecurityHeaders, sendJson, sendError, readJson, serveStatic, resolveStaticPath };
