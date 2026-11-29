'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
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

/** Static files rarely change: keep their bytes in memory and revalidate by mtime + size. */
const staticCache = new Map();

async function loadStatic(file) {
  let stats;
  try {
    stats = await fs.promises.stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new HttpError(404, 'Page not found.');
    throw error;
  }
  if (!stats.isFile()) throw new HttpError(404, 'Page not found.');
  const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
  const cached = staticCache.get(file);
  if (cached && cached.etag === etag) return cached;
  const content = await fs.promises.readFile(file);
  const entry = { etag, content, gzip: zlib.gzipSync(content) };
  staticCache.set(file, entry);
  return entry;
}

const acceptsGzip = (req) => /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));

async function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Method not allowed.');
  const file = resolveStaticPath(pathname);
  if (!file) throw new HttpError(404, 'Page not found.');
  const { etag, content, gzip } = await loadStatic(file);
  const headers = { ETag: etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const body = acceptsGzip(req) ? gzip : content;
  res.writeHead(200, {
    ...headers,
    'Content-Type': MIME_TYPES[path.extname(file)],
    'Content-Length': body.length,
    ...(body === gzip ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

module.exports = { setSecurityHeaders, sendJson, sendError, readJson, serveStatic, resolveStaticPath };
