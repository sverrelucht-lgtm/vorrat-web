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
const CATALOG_FILE = path.resolve(process.env.VORRAT_CATALOG_DATA || `${DATA_FILE}.catalog.json`);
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
    return Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : []);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function readCatalog() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function writeJSONAtomic(file, value) {
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}

function cleanItems(input, previous = []) {
  if (!Array.isArray(input) || input.length > 300) throw new Error('Expected a list with at most 300 items.');
  const previousById = new Map(previous.map(item => [String(item.id), item]));
  return input.map(item => {
    if (!item || typeof item !== 'object') throw new Error('Invalid item.');
    const name = String(item.name || '').trim().slice(0, 120);
    const barcode = String(item.barcode || '').replace(/[^0-9]/g, '').slice(0, 32);
    const category = String(item.category || 'Sonstiges').slice(0, 60);
    if (!name) throw new Error('Every item needs a name.');
    const id = typeof item.id === 'string' && item.id.length < 80 ? item.id : crypto.randomUUID();
    const prior = previousById.get(id) || previous.find(saved => barcode && saved.barcode === barcode) || {};
    const minimumQuantity = Math.max(0, Math.min(99, Number.parseInt(item.minimumQuantity ?? prior.minimumQuantity, 10) || 0));
    const parsedQuantity = Number.parseInt(item.qty ?? item.quantity, 10);
    const quantity = Math.max(minimumQuantity > 0 ? 0 : 1, Math.min(99, Number.isFinite(parsedQuantity) ? parsedQuantity : 1));
    const autoAddToShoppingList = item.autoAddToShoppingList === undefined ? Boolean(prior.autoAddToShoppingList) : item.autoAddToShoppingList === true;
    const restockFromShoppingList = item.restockFromShoppingList === undefined ? Boolean(prior.restockFromShoppingList) : item.restockFromShoppingList === true;
    const restockQuantity = Math.max(1, Math.min(99, Number.parseInt(item.restockQuantity ?? prior.restockQuantity, 10) || 1));
    let expiresAt = item.expiresAt === undefined ? prior.expiresAt : (item.expiresAt === null ? null : Number(item.expiresAt));
    if (Number.isFinite(expiresAt) && expiresAt > 1e12) expiresAt /= 1000;
    if (!Number.isFinite(expiresAt)) expiresAt = null;
    const packageAmount = Math.max(0, Math.min(100000, Number(item.packageAmount ?? prior.packageAmount) || 0));
    const units = new Set(['g', 'kg', 'ml', 'l', 'Stück']);
    const packageUnitCandidate = String(item.packageUnit ?? prior.packageUnit ?? 'g');
    const packageUnit = units.has(packageUnitCandidate) ? packageUnitCandidate : 'g';
    const location = String(item.location ?? prior.location ?? 'Speisekammer').trim().slice(0, 60) || 'Speisekammer';
    const changedByOlderClient = prior.id && (prior.name !== name || prior.category !== category || Number(prior.qty ?? prior.quantity) !== quantity);
    let updatedAt = Number(item.updatedAt);
    if (!updatedAt) updatedAt = changedByOlderClient ? Date.now() / 1000 : (Number(prior.updatedAt) || Date.now() / 1000);
    if (updatedAt > 1e12) updatedAt /= 1000;
    return { id, name, barcode, category, qty: quantity, quantity, minimumQuantity, autoAddToShoppingList, restockFromShoppingList, restockQuantity, expiresAt, packageAmount, packageUnit, location, updatedAt, addedAt: Number(item.addedAt) || prior.addedAt || Date.now() };
  });
}

function cleanCatalog(input) {
  const products = input && typeof input === 'object' && !Array.isArray(input) ? input.products : null;
  if (!products || typeof products !== 'object' || Array.isArray(products) || Object.keys(products).length > 5000) throw new Error('Invalid product catalog.');
  const result = {};
  for (const [code, value] of Object.entries(products)) {
    if (!/^\d{8,14}$/.test(code) || !value || typeof value !== 'object') continue;
    const name = String(value.name || '').trim().slice(0, 120);
    if (!name) continue;
    result[code] = { name, category: String(value.category || 'Sonstiges').slice(0, 60) };
  }
  return result;
}

function saveJSON(file, value) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); writeJSONAtomic(file, value); return true; }
  catch { return false; }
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
  if (pathname === '/api/catalog') {
    if (!authorized(req)) return send(res, 401, JSON.stringify({ error: 'Unauthorized.' }));
    if (req.method === 'GET') {
      try { return send(res, 200, JSON.stringify({ products: readCatalog() })); }
      catch { return send(res, 500, JSON.stringify({ error: 'Could not read catalog.' })); }
    }
    if (req.method === 'PUT') {
      const chunks = [];
      let bytes = 0;
      let tooLarge = false;
      req.on('data', chunk => {
        if (tooLarge) return;
        bytes += chunk.length;
        if (bytes > MAX_BODY) { tooLarge = true; send(res, 413, JSON.stringify({ error: 'Payload too large.' })); req.resume(); return; }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (tooLarge) return;
        try {
          const catalog = cleanCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (!saveJSON(CATALOG_FILE, catalog)) return send(res, 500, JSON.stringify({ error: 'Could not save catalog.' }));
          return send(res, 200, JSON.stringify({ ok: true, count: Object.keys(catalog).length }));
        } catch (error) { return send(res, 400, JSON.stringify({ error: error.message || 'Invalid data.' })); }
      });
      return;
    }
    res.setHeader('Allow', 'GET, PUT');
    return send(res, 405, JSON.stringify({ error: 'Method not allowed.' }));
  }
  if (pathname === '/api/pantry/receive') {
    if (!authorized(req)) return send(res, 401, JSON.stringify({ error: 'Unauthorized.' }));
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, JSON.stringify({ error: 'Method not allowed.' })); }
    const chunks = [];
    let bytes = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      bytes += chunk.length;
      if (bytes > MAX_BODY) { tooLarge = true; send(res, 413, JSON.stringify({ error: 'Payload too large.' })); req.resume(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const id = String(payload.id || '');
        const quantity = Math.max(1, Math.min(99, Number.parseInt(payload.quantity, 10) || 1));
        const items = readPantry();
        const item = items.find(entry => String(entry.id) === id);
        if (!item) return send(res, 404, JSON.stringify({ error: 'Product not found.' }));
        const parsedCurrentQuantity = Number.parseInt(item.qty ?? item.quantity, 10);
        const currentQuantity = Number.isFinite(parsedCurrentQuantity) ? parsedCurrentQuantity : 1;
        item.qty = Math.min(99, currentQuantity + quantity);
        item.quantity = item.qty;
        item.updatedAt = Date.now() / 1000;
        if (!saveJSON(DATA_FILE, items)) return send(res, 500, JSON.stringify({ error: 'Could not save pantry.' }));
        return send(res, 200, JSON.stringify({ ok: true, item }));
      } catch (error) { return send(res, 400, JSON.stringify({ error: error.message || 'Invalid data.' })); }
    });
    return;
  }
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
          const items = cleanItems(JSON.parse(Buffer.concat(chunks).toString('utf8')), readPantry());
          if (!saveJSON(DATA_FILE, items)) return send(res, 500, JSON.stringify({ error: 'Could not save pantry.' }));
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
