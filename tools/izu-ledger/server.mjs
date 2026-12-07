// Izu trip ledger: smartphone registration form + print queue.
// Runs as its own systemd service on CT100 next to discord-barcode-bot,
// reusing src/janLookup.js for JAN lookup and slipEscpos.mjs for slips.
// Data (ledger.json + photos) lives outside the repo in IZU_LEDGER_DATA_DIR.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  SHEET_FULL_HEADERS,
  formatSheetCompactRow,
  formatSheetFullRow,
  formatSheetHeaderRow,
  resolveBarcodeSummary,
  sanitizeCsvCell,
  formatCsvNumber
} from '../../src/barcodeSummary.js';
import { ensureDrugPriceIndex } from '../../src/drugPrice.js';
import { loadJanCache, saveJanCache } from '../../src/janLookup.js';
import { SlipEscPosBuilder } from './slipEscpos.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.IZU_LEDGER_DATA_DIR || '/opt/izu-ledger-data';
const PORT = Number(process.env.IZU_LEDGER_PORT || 8790);
const HOST = process.env.IZU_LEDGER_HOST || '0.0.0.0';
const PATH_SECRET = process.env.IZU_LEDGER_PATH_SECRET || '';
const SHEET_TOKEN = process.env.IZU_LEDGER_SHEET_TOKEN || '';
const POLLER_TOKEN = process.env.IZU_LEDGER_POLLER_TOKEN || '';
// AI receipt recognition relay (VM102): the Gemini key stays on VM102 in
// its existing env; CT100 only holds a relay token. Photo is forwarded
// for recognition and never stored here.
const AI_RELAY_URL = process.env.IZU_AI_RELAY_URL || '';
const AI_RELAY_TOKEN = process.env.IZU_AI_RELAY_TOKEN || '';
const BOT_ENV_PATH = process.env.IZU_LEDGER_BOT_ENV || '/opt/discord-barcode-bot/.env';
export const DEFAULT_NAMES = ['よるみゃ','エフギア','てぬて','せい','うすいえんさん','subarunyan','紫曽','りーふ','つみき','ひなた','椅子','nodacchi','IYA','ぴまん！','ふぁぼにゃん'];
const NAMES = (process.env.IZU_LEDGER_NAMES || '').split(',').map(s => s.trim()).filter(Boolean);
const TYPES = ['立替', '入金', '返金', '出金'];
const POOLS = ['食事', '酒', '共通', '交通'];
const LEASE_MS = 60_000;

function readBotEnv() {
  const out = {};
  try {
    for (const line of fs.readFileSync(BOT_ENV_PATH, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
  } catch { /* JAN lookup degrades to keyless sources */ }
  return out;
}
const botEnv = readBotEnv();
function envVal(key, fallback = '') {
  return process.env[key] ?? botEnv[key] ?? fallback;
}
const REPO_ROOT = path.resolve(HERE, '../..');
function resolveBotPath(rawPath, fallbackRel) {
  const value = String(rawPath || fallbackRel).trim();
  return path.isAbsolute(value) ? value : path.resolve(REPO_ROOT, value);
}
const JAN_CACHE_PATH = resolveBotPath(envVal('JAN_CACHE_PATH'), 'data/jan-cache.json');
const DRUG_PRICE_INDEX_PATH = resolveBotPath(envVal('DRUG_PRICE_INDEX_PATH'), 'data/drug-price-index.json');
let janCache = null;
let drugPriceIndexPromise = null;
let janSaveChain = Promise.resolve();
async function ensureJanCache() {
  if (!janCache) janCache = await loadJanCache(JAN_CACHE_PATH);
  return janCache;
}
function saveJanCacheQueued(cache) {
  janSaveChain = janSaveChain.then(() => saveJanCache(JAN_CACHE_PATH, cache)).catch(() => {});
  return janSaveChain;
}
function ensureDrugPriceIndexCached() {
  if (!drugPriceIndexPromise) {
    drugPriceIndexPromise = ensureDrugPriceIndex(DRUG_PRICE_INDEX_PATH).catch(() => null);
  }
  return drugPriceIndexPromise;
}

// ---- ledger storage (single JSON, atomic replace, serialized writes) ----
const LEDGER_PATH = path.join(DATA_DIR, 'ledger.json');
let ledger = { seq: 0, entries: [], jobs: [] };
let writeChain = Promise.resolve();
function loadLedger() {
  fs.mkdirSync(path.join(DATA_DIR, 'photos'), { recursive: true });
  try { ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8')); } catch { /* fresh */ }
  if (!Array.isArray(ledger.entries)) ledger = { seq: 0, entries: [], jobs: [] };
}
function saveLedger() {
  const snapshot = JSON.stringify(ledger, null, 1);
  writeChain = writeChain.then(async () => {
    const tmp = LEDGER_PATH + '.tmp';
    await fs.promises.writeFile(tmp, snapshot);
    await fs.promises.rename(tmp, LEDGER_PATH);
  });
  return writeChain;
}

export function summarize(entries) {
  const people = {};
  const pools = {};
  for (const p of POOLS) pools[p] = { 入金: 0, 出金: 0, 返金: 0, 立替: 0, 残高: 0 };
  for (const e of entries) {
    const person = people[e.name] ??= { 立替: 0, 入金: 0, 返金: 0, 出金: 0, 未精算: 0 };
    person[e.type] += e.amount;
    if (pools[e.pool]) pools[e.pool][e.type] += e.amount;
  }
  for (const person of Object.values(people)) person.未精算 = person.立替 - person.返金;
  for (const pool of Object.values(pools)) pool.残高 = pool.入金 - pool.出金 - pool.返金;
  return { people, pools };
}

export function buildSlipBytes(entry) {
  const b = new SlipEscPosBuilder({ rotate180: true });
  const when = new Date(entry.createdAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  b.align('center').bold(true).size(2, 2).line(`${entry.type}登録済み`).size(1, 1).bold(false);
  b.align('left');
  b.line(`No.${String(entry.id).padStart(3, '0')}  ${when}`);
  b.line(`${entry.type}者：${entry.name}`);
  b.bold(true).size(1, 2).line(`金額：${entry.amount.toLocaleString('ja-JP')}円`).size(1, 1).bold(false);
  b.line(`プール：${entry.pool}`);
  if (entry.content) b.line(`内容：${entry.content}`);
  for (const item of entry.items || []) {
    b.line(`・${item.name || item.jan} ${Number(item.unitPrice ?? item.amount ?? 0).toLocaleString('ja-JP')}円x${item.qty}=${(Number(item.unitPrice ?? item.amount ?? 0) * item.qty).toLocaleString('ja-JP')}円`);
  }
  if (entry.note) b.line(`備考：${entry.note}`);
  b.align('center');
  b.qrCode(`IZU-LEDGER-${entry.id}`, { moduleSize: 5 });
  b.line('小売店レシートにホチキス止めしてください');
  b.feed(2).cut('partial');
  return b.build();
}

// ---- auth: long secret in URL path (no passcode screen) ----
// The form and its API live under /<PATH_SECRET>/...; everything else 404s.
// The spreadsheet endpoint uses a separate token so sharing the sheet does
// not expose the app URL. Secrets live only in the CT100 env file.
function secretEquals(given, expected) {
  if (!expected || !given || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
export function matchSecretPath(pathname, secret) {
  const m = pathname.match(/^\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  let given;
  try { given = decodeURIComponent(m[1]); } catch { return null; }
  if (!secretEquals(given, secret)) return null;
  return m[2] || '/';
}
export function sheetCsvRow(name, price) {
  // One CSV row for Sheets IMPORTDATA; guard against formula injection.
  return `${sanitizeCsvCell(name)},${formatCsvNumber(price)}\n`;
}
export { SHEET_FULL_HEADERS, formatSheetCompactRow, formatSheetFullRow, formatSheetHeaderRow };
// Burst-tolerant global rate limit for the sheet endpoint (upstream APIs).
const sheetHits = [];
function sheetRateOk(now = Date.now()) {
  while (sheetHits.length && sheetHits[0] < now - 60_000) sheetHits.shift();
  if (sheetHits.length >= 120) return false;
  sheetHits.push(now);
  return true;
}
// ---- AI receipt extraction: validate/sanitize model output ----
// Printed payment total and item-derived sum are kept separate; a
// mismatch is reported, never silently "fixed".
function cleanMoney(v, { allowNegative = false } = {}) {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  if (allowNegative ? (n < -1_000_000 || n > 1_000_000) : (n < 0 || n > 1_000_000)) return null;
  return n;
}
export function sanitizeReceiptAi(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const store = typeof raw.store === 'string' ? raw.store.trim().slice(0, 40) : '';
  const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(raw.date.trim())
    ? raw.date.trim() : null;
  const total = cleanMoney(raw.total);
  const items = [];
  for (const i of Array.isArray(raw.items) ? raw.items.slice(0, 50) : []) {
    if (!i || typeof i !== 'object') continue;
    const name = String(i.name ?? '').trim().slice(0, 100);
    if (!name) continue;
    const qtyRaw = Math.round(Number(i.qty));
    const qty = Number.isFinite(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 999 ? qtyRaw : 1;
    let unitPrice = cleanMoney(i.unitPrice, { allowNegative: true });
    const subtotal = cleanMoney(i.subtotal, { allowNegative: true });
    if (unitPrice === null && subtotal !== null && qty > 0 && subtotal % qty === 0) {
      unitPrice = subtotal / qty;
    }
    items.push({ name, unitPrice, qty, subtotal });
  }
  const itemsSum = items.length && items.every(i => i.subtotal !== null || i.unitPrice !== null)
    ? items.reduce((s, i) => s + (i.subtotal ?? i.unitPrice * i.qty), 0) : null;
  const discrepancy = (total !== null && itemsSum !== null && total !== itemsSum)
    ? total - itemsSum : null;
  return { store, date, total, items, itemsSum, discrepancy };
}
// Receipt AI calls share the VM102 Gemini quota with subtitle work:
// keep them slow and few.
const aiHits = [];
let aiInFlight = 0;
function aiRateOk(now = Date.now()) {
  while (aiHits.length && aiHits[0] < now - 60_000) aiHits.shift();
  if (aiHits.length >= 10 || aiInFlight >= 2) return false;
  aiHits.push(now);
  return true;
}
async function receiptAiResponse(body) {
  if (!AI_RELAY_URL || !AI_RELAY_TOKEN) return { status: 503, value: { error: 'AI認識は未設定です' } };
  const m = typeof body?.image === 'string'
    && body.image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || m[2].length > 6_000_000) return { status: 400, value: { error: '画像を確認してください' } };
  if (!aiRateOk()) return { status: 429, value: { error: 'AI認識が混み合っています。少し待ってください' } };
  aiInFlight++;
  try {
    const res = await fetch(AI_RELAY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${AI_RELAY_TOKEN}` },
      body: JSON.stringify({ mimeType: `image/${m[1]}`, imageBase64: m[2] }),
      signal: AbortSignal.timeout(50_000),
    });
    if (!res.ok) return { status: 502, value: { error: `AI認識に失敗しました（中継 HTTP ${res.status}）` } };
    const clean = sanitizeReceiptAi(await res.json().catch(() => null));
    if (!clean || (!clean.store && clean.total === null && !clean.items.length)) {
      return { status: 502, value: { error: 'AI認識で読み取れませんでした' } };
    }
    return { status: 200, value: { ...clean, source: 'ai' } };
  } catch {
    return { status: 502, value: { error: 'AI認識に接続できませんでした' } };
  } finally {
    aiInFlight--;
  }
}
function pollerOk(req) {
  return POLLER_TOKEN && req.headers.authorization === `Bearer ${POLLER_TOKEN}`;
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  res.end(JSON.stringify(value));
}
function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { req.destroy(); reject(new Error('too large')); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function janLookupResponse(code, overrides = {}) {
  const useSharedCache = overrides.cache === undefined;
  const cache = useSharedCache ? await ensureJanCache() : overrides.cache;
  const drugPriceIndex = overrides.drugPriceIndex !== undefined
    ? overrides.drugPriceIndex
    : await ensureDrugPriceIndexCached();
  const upcEnabled = String(envVal('UPCITEMDB_ENABLED', '1')).trim() !== '0';
  return resolveBarcodeSummary(code, {
    lookupOptions: {
      yahooAppId: envVal('YAHOO_APP_ID'),
      rakutenAppId: envVal('RAKUTEN_APP_ID'),
      braveToken: envVal('BRAVE_SEARCH_API_KEY'),
      geminiApiKey: envVal('GEMINI_API_KEY'),
      geminiModel: envVal('GEMINI_MODEL', 'gemini-3.5-flash-lite'),
      upcItemDbEnabled: upcEnabled,
      aeonEnabled: true,
      retailEnabled: true,
      pmdaEnabled: true,
      drugPriceIndex,
      cache,
      ...(overrides.lookupOptions ?? {})
    },
    braveToken: envVal('BRAVE_SEARCH_API_KEY'),
    cache,
    lookupJanFn: overrides.lookupJanFn,
    fetchMakerOwnerFn: overrides.fetchMakerOwnerFn,
    onCacheUpdate: useSharedCache ? saveJanCacheQueued : overrides.onCacheUpdate
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let p = url.pathname;
    if (req.method === 'GET' && p === '/health') return sendJson(res, 200, { ok: true });

    // Spreadsheet lookup for Google Sheets IMPORTDATA:
    // - /sheet/<SHEET_TOKEN>/jan.csv?code=...           -> compact 2-column CSV (name, amount)
    // - /sheet/<SHEET_TOKEN>/jan.csv?code=...&full=1    -> full 15-column Discord-equivalent CSV
    // - /sheet/<SHEET_TOKEN>/barcode.csv?code=...       -> full 15-column Discord-equivalent CSV
    //   (add ?header=1 to include or fetch the header row)
    const sheetMatch = p.match(/^\/sheet\/([^/]+)\/(jan|barcode)\.csv$/);
    if (sheetMatch) {
      let given = '';
      try { given = decodeURIComponent(sheetMatch[1]); } catch { /* 404 below */ }
      if (req.method !== 'GET' || !secretEquals(given, SHEET_TOKEN)) {
        return sendJson(res, 404, { error: 'not found' });
      }
      if (!sheetRateOk()) return sendJson(res, 429, { error: 'too many requests' });
      const isFull = sheetMatch[2] === 'barcode' || url.searchParams.get('full') === '1';
      const wantHeader = url.searchParams.get('header') === '1';
      const rawCode = (url.searchParams.get('code') || '').trim();
      let csv = '';
      if (wantHeader) {
        csv += isFull ? formatSheetHeaderRow() : `${sanitizeCsvCell('商品名')},${sanitizeCsvCell('金額')}\n`;
      }
      if (rawCode) {
        const d = await janLookupResponse(rawCode);
        csv += isFull ? formatSheetFullRow(d) : formatSheetCompactRow(d);
      } else if (!wantHeader) {
        csv = isFull ? formatSheetFullRow(null) : formatSheetCompactRow(null);
      }
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end(csv);
      return;
    }

    // print queue (poller token)
    if (p.startsWith('/api/print/')) {
      if (!pollerOk(req)) return sendJson(res, 401, { error: 'unauthorized' });
      if (req.method === 'POST' && p === '/api/print/claim') {
        const now = Date.now();
        // A claimed job whose lease expired is "unknown", never re-dispatched.
        for (const job of ledger.jobs) {
          if (job.status === 'claimed' && job.leaseUntil < now) job.status = 'unknown';
        }
        const job = ledger.jobs.find(j => j.status === 'pending');
        if (!job) { await saveLedger(); return sendJson(res, 200, { job: null }); }
        job.status = 'claimed';
        job.claimToken = crypto.randomUUID();
        job.leaseUntil = now + LEASE_MS;
        await saveLedger();
        return sendJson(res, 200, { job: { id: job.id, entryId: job.entryId, claimToken: job.claimToken, data: job.data } });
      }
      if (req.method === 'POST' && p === '/api/print/ack') {
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        const job = ledger.jobs.find(j => j.id === body.jobId && j.claimToken === body.claimToken);
        if (!job) return sendJson(res, 404, { error: 'job not found' });
        job.status = body.ok ? 'done' : 'unknown';
        job.finishedAt = new Date().toISOString();
        await saveLedger();
        return sendJson(res, 200, { ok: true, status: job.status });
      }
      return sendJson(res, 404, { error: 'not found' });
    }

    const rest = matchSecretPath(p, PATH_SECRET);
    if (rest === null) return sendJson(res, 404, { error: 'not found' });
    p = rest;
    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end(FORM_HTML);
      return;
    }

    if (req.method === 'GET' && p === '/api/meta') {
      return sendJson(res, 200, { names: NAMES.length ? NAMES : DEFAULT_NAMES, types: TYPES, pools: POOLS });
    }
    if (req.method === 'GET' && p === '/api/jan') {
      return sendJson(res, 200, await janLookupResponse(url.searchParams.get('code') || ''));
    }
    if (req.method === 'POST' && p === '/api/receipt-ai') {
      const body = JSON.parse((await readBody(req, 7 * 1024 * 1024)).toString('utf8'));
      const r = await receiptAiResponse(body);
      return sendJson(res, r.status, r.value);
    }
    if (req.method === 'POST' && p === '/api/entries') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const existing = body.idempotencyKey && ledger.entries.find(e => e.idempotencyKey === body.idempotencyKey);
      if (existing) return sendJson(res, 200, { entry: existing, duplicate: true });
      const name = String(body.name || '').trim().slice(0, 40);
      const amount = Math.round(Number(body.amount));
      if (!name || !TYPES.includes(body.type) || !POOLS.includes(body.pool) || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
        return sendJson(res, 400, { error: '入力を確認してください' });
      }
      const entry = {
        id: ++ledger.seq, createdAt: new Date().toISOString(), name, type: body.type,
        pool: body.pool, amount, content: String(body.content || '').slice(0, 200),
        note: String(body.note || '').slice(0, 200),
        items: Array.isArray(body.items) ? body.items.slice(0, 50).map(i => ({
          jan: String(i.jan || '').slice(0, 20), name: String(i.name || '').slice(0, 100),
          qty: Math.max(1, Math.min(999, Math.round(Number(i.qty) || 1))),
          unitPrice: Math.round(Number(i.unitPrice ?? i.amount) || 0),
        })) : [],
        idempotencyKey: String(body.idempotencyKey || '').slice(0, 64),
        photo: null,
      };
      if (typeof body.photo === 'string' && body.photo.startsWith('data:image/')) {
        const m = body.photo.match(/^data:image\/(jpeg|png);base64,(.+)$/);
        if (m && m[2].length < 6_000_000) {
          entry.photo = `entry-${entry.id}.${m[1] === 'png' ? 'png' : 'jpg'}`;
          await fs.promises.writeFile(path.join(DATA_DIR, 'photos', entry.photo), Buffer.from(m[2], 'base64'));
        }
      }
      ledger.entries.push(entry);
      const job = { id: crypto.randomUUID(), entryId: entry.id, status: 'pending',
        data: buildSlipBytes(entry).toString('base64'), createdAt: entry.createdAt };
      ledger.jobs.push(job);
      await saveLedger();
      return sendJson(res, 201, { entry, printJobId: job.id });
    }
    if (req.method === 'GET' && p === '/api/entries') {
      return sendJson(res, 200, { entries: [...ledger.entries].reverse().slice(0, 200),
        summary: summarize(ledger.entries),
        jobs: ledger.jobs.map(j => ({ id: j.id, entryId: j.entryId, status: j.status })) });
    }
    if (req.method === 'POST' && p === '/api/reprint') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const entry = ledger.entries.find(e => e.id === Number(body.entryId));
      if (!entry) return sendJson(res, 404, { error: 'entry not found' });
      const job = { id: crypto.randomUUID(), entryId: entry.id, status: 'pending',
        data: buildSlipBytes(entry).toString('base64'), createdAt: new Date().toISOString(), reprint: true };
      ledger.jobs.push(job);
      await saveLedger();
      return sendJson(res, 201, { printJobId: job.id });
    }
    if (req.method === 'GET' && p === '/api/export.csv') {
      const rows = [['No', '日時', '名前', '種別', 'プール', '金額', '内容', '備考']];
      for (const e of ledger.entries) rows.push([e.id, e.createdAt, e.name, e.type, e.pool, e.amount, e.content, e.note]);
      const csv = rows.map(r => r.map(v => `"${String(v ?? '').replaceAll('"', '""')}"`).join(',')).join('\n');
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="izu-ledger.csv"',
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end('\ufeff' + csv);
      return;
    }
    if (req.method === 'GET' && p.startsWith('/api/photos/')) {
      const file = path.basename(p);
      const full = path.join(DATA_DIR, 'photos', file);
      if (!fs.existsSync(full)) return sendJson(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': file.endsWith('.png') ? 'image/png' : 'image/jpeg', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      fs.createReadStream(full).pipe(res);
      return;
    }
    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    console.error(error);
    return sendJson(res, 500, { error: 'サーバーエラー' });
  }
});

const FORM_HTML = fs.readFileSync(path.join(HERE, 'form.html'), 'utf8');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!PATH_SECRET || !SHEET_TOKEN || !POLLER_TOKEN) {
    console.error('IZU_LEDGER_PATH_SECRET, IZU_LEDGER_SHEET_TOKEN and IZU_LEDGER_POLLER_TOKEN are required');
    process.exit(1);
  }
  loadLedger();
  server.listen(PORT, HOST, () => console.log(`izu-ledger listening on http://${HOST}:${PORT}`));
}
export { server, loadLedger };
