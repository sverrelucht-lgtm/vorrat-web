'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HOST = process.env.VORRAT_HOST || '127.0.0.1';
const PORT = Number(process.env.VORRAT_PORT || 3000);
const TOKEN = process.env.VORRAT_API_TOKEN || '';
const SITE = path.resolve(process.env.VORRAT_SITE || '/opt/vorrat/site');
const DATA_FILE = path.resolve(process.env.VORRAT_DATA || '/var/lib/vorrat/pantry.json');
const MAX_BODY = 1024 * 1024;

if (TOKEN.length < 40) {
  console.error('VORRAT_API_TOKEN must be a random secret of at least 40 characters.');
  process.exit(1);
}

function authorized(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer (.+)$/.exec(header);
  if (!match) return false;
  const got = Buffer.from(match[1]);
  const expected = Buffer.from(TOKEN);
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self'; connect-src 'self' https://world.openfoodfacts.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  });
  res.end(body);
}

function readPantry() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function cleanItems(input) {
  if (!Array.isArray(input) || input.length > 300) throw new Error('Expected a list with at most 300 items.');
  return input.map(item => {
    if (!item || typeof item !== 'object') throw new Error('Invalid item.');
    const name = String(item.name || '').trim().slice(0, 120);
    const barcode = String(item.barcode || '').replace(/[^0-9]/g, '').slice(0, 32);
    const category = String(item.category || 'Sonstiges').slice(0, 60);
    const quantity = Math.max(1, Math.min(99, Number.parseInt(item.qty ?? item.quantity, 10) || 1));
    if (!name) throw new Error('Every item needs a name.');
    const id = typeof item.id === 'string' && item.id.length < 80 ? item.id : crypto.randomUUID();
    return { id, name, barcode, category, qty: quantity, quantity, addedAt: Number(item.addedAt) || Date.now() };
  });
}

function serveFile(req, res, pathname) {
  const route = pathname === '/' ? '/index.html' : pathname;
  let decodedRoute;
  try { decodedRoute = decodeURIComponent(route); }
  catch { return send(res, 400, JSON.stringify({ error: 'Bad path.' })); }
  const file = path.resolve(SITE, `.${decodedRoute}`);
  if (!file.startsWith(`${SITE}${path.sep}`)) return send(res, 400, JSON.stringify({ error: 'Bad path.' }));
  fs.readFile(file, (error, data) => {
    if (error) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const ext = path.extname(file);
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
    send(res, 200, data, types[ext] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try { pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname; }
  catch { return send(res, 400, JSON.stringify({ error: 'Bad URL.' })); }

  if (pathname === '/api/health' && req.method === 'GET') return send(res, 200, JSON.stringify({ ok: true }));
  if (pathname === '/api/pantry') {
    if (!authorized(req)) return send(res, 401, JSON.stringify({ error: 'Unauthorized.' }));
    if (req.method === 'GET') {
      try { return send(res, 200, JSON.stringify({ items: readPantry() })); }
      catch { return send(res, 500, JSON.stringify({ error: 'Could not read pantry.' })); }
    }
    if (req.method === 'PUT') {
    const chunks = [];
    let bytes = 0;
    let tooLarge = false;
      req.on('data', chunk => {
        if (tooLarge) return;
        bytes += chunk.length;
        if (bytes > MAX_BODY) {
          tooLarge = true;
          send(res, 413, JSON.stringify({ error: 'Payload too large.' }));
          req.resume();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          if (tooLarge) return;
          const items = cleanItems(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          const temp = `${DATA_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
          fs.writeFileSync(temp, JSON.stringify(items, null, 2), { mode: 0o600 });
          fs.renameSync(temp, DATA_FILE);
          return send(res, 200, JSON.stringify({ ok: true, count: items.length }));
        } catch (error) {
          return send(res, 400, JSON.stringify({ error: error.message || 'Invalid data.' }));
        }
      });
      return;
    }
    res.setHeader('Allow', 'GET, PUT');
    return send(res, 405, JSON.stringify({ error: 'Method not allowed.' }));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
  return serveFile(req, res, pathname);
});

server.listen(PORT, HOST, () => console.log(`Vorrat listening on ${HOST}:${PORT}`));
