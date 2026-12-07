import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';

// Drug price (薬価) lookup from free official masters:
// - MEDIS 医薬品HOTコードマスター (販売包装単位コード付版, monthly):
//   GTIN-14 (sales package) -> YJ code / receipt code / sales name.
// - 診療報酬情報提供サービス 医薬品マスター (y.csv): receipt code ->
//   price per unit. Joined on the receipt code, with YJ as fallback.
// The joined index is cached as JSON and refreshed when older than
// 35 days. 調剤包装単位 GTINs (indicator 0) are not in the HOT master,
// so PMDA sales names are also matched by normalized name.

export function normalizeDrugName(name) {
  return String(name ?? '')
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]/g, '')
    .toLowerCase();
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { fields.push(current); current = ''; }
    else current += ch;
  }
  fields.push(current);
  return fields;
}

// SSK 医薬品マスター: col2 receipt code, col4 name, col8 unit amount,
// col9 unit, col11 price, col29/30 validity, col31 YJ code.
export function parseSskDrugMaster(text, today = new Date()) {
  const ymd = today.getFullYear() * 10000 + (today.getMonth() + 1) * 100 + today.getDate();
  const byReceipt = {};
  const byYj = {};
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line) continue;
    const f = parseCsvLine(line);
    if (f.length < 32 || f[1] !== 'Y') continue;
    const from = Number(f[29]) || 0;
    const to = Number(f[30]) || 99999999;
    if (ymd < from || ymd > to) continue;
    const price = Number(f[11]);
    if (!Number.isFinite(price) || price <= 0) continue;
    const entry = { price, unitAmount: f[8] || '1', unit: (f[9] || '').replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)) };
    if (f[2]) byReceipt[f[2]] = entry;
    if (f[31] && !byYj[f[31]]) byYj[f[31]] = entry;
  }
  return { byReceipt, byYj };
}

// MEDIS HOT master (販売包装単位コード付): col6 YJ, col8 receipt code,
// col10 sales name, col13 spec, last col sales-package GTIN-14.
export function buildDrugPriceIndex(medisText, ssk, builtAt = new Date().toISOString()) {
  const byGtin = {};
  const byName = {};
  for (const line of String(medisText ?? '').split(/\r?\n/)) {
    if (!line) continue;
    const f = parseCsvLine(line);
    if (f.length < 25) continue;
    const yj = f[6];
    const receipt = f[8];
    const name = f[10];
    const gtin = f[f.length - 1];
    const priceEntry = (receipt && ssk.byReceipt[receipt]) || (yj && ssk.byYj[yj]) || null;
    if (!priceEntry || !name) continue;
    const entry = { name, yj, spec: f[13] || '', ...priceEntry };
    if (/^\d{14}$/.test(gtin)) byGtin[gtin] = entry;
    const key = normalizeDrugName(name);
    if (key && !byName[key]) byName[key] = entry;
  }
  return { builtAt, byGtin, byName };
}

export function findDrugPrice(index, { gtin = '', name = '' } = {}) {
  if (!index) return null;
  const candidates = [];
  if (/^\d{14}$/.test(gtin)) candidates.push(gtin);
  if (/^\d{13}$/.test(gtin)) candidates.push('0' + gtin, '1' + gtin.slice(1));
  for (const candidate of candidates) {
    if (index.byGtin?.[candidate]) return index.byGtin[candidate];
  }
  // PMDA titles can list several strengths: "A／B／C". Try each part.
  for (const part of String(name ?? '').split('／')) {
    const key = normalizeDrugName(part);
    if (key && index.byName?.[key]) return index.byName[key];
  }
  return null;
}

export function drugPriceText(entry) {
  if (!entry) return '';
  const amount = entry.unitAmount && entry.unitAmount !== '1' ? entry.unitAmount : '';
  return '薬価 ' + entry.price.toLocaleString('ja-JP', { maximumFractionDigits: 2 }) + '円／' + amount + (entry.unit || '単位');
}

// Minimal zip reader (stored + deflate) for the master downloads.
// Sizes come from the central directory: local headers may carry zero
// sizes with a data descriptor (MEDIS zip does this).
export function unzipTextEntries(buffer) {
  const entries = {};
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 22 - 65536; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return entries;
  let offset = buffer.readUInt32LE(eocd + 16);
  while (offset + 46 <= buffer.length && buffer.readUInt32LE(offset) === 0x02014b50) {
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    if (compressedSize > 0 && /\.(txt|csv)$/i.test(name)) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
      const raw = method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed);
      entries[name] = new TextDecoder('shift_jis').decode(raw);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function fetchBuffer(url, headers = {}) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'discord-printer-bot-jan/1.0 (personal use)', ...headers },
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return Buffer.from(await response.arrayBuffer());
}

export async function downloadDrugPriceIndex() {
  const medisPage = (await fetchBuffer('https://www2.medis.or.jp/hcode/')).toString('utf8');
  const medisZipPath = medisPage.match(/href="([^"]*_h\.zip)"/)?.[1];
  if (!medisZipPath) throw new Error('MEDIS HOT master link not found');
  const medisZip = await fetchBuffer(new URL(medisZipPath, 'https://www2.medis.or.jp/hcode/').toString());
  const medisEntries = unzipTextEntries(medisZip);
  const medisText = Object.entries(medisEntries).find(([name]) => /_h\.txt$/i.test(name))?.[1];
  if (!medisText) throw new Error('MEDIS HOT master text not found in zip');

  const sskZip = await fetchBuffer('https://shinryohoshu.mhlw.go.jp/shinryohoshu/downloadMenu/yFile');
  const sskEntries = unzipTextEntries(sskZip);
  const sskText = Object.values(sskEntries)[0];
  if (!sskText) throw new Error('SSK drug master csv not found in zip');

  return buildDrugPriceIndex(medisText, parseSskDrugMaster(sskText));
}

export async function loadDrugPriceIndex(indexPath) {
  try {
    return JSON.parse(await readFile(indexPath, 'utf8'));
  } catch {
    return null;
  }
}

export async function ensureDrugPriceIndex(indexPath, maxAgeMs = 35 * 24 * 60 * 60 * 1000) {
  let index = await loadDrugPriceIndex(indexPath);
  let fresh = false;
  try {
    const info = await stat(indexPath);
    fresh = Date.now() - info.mtimeMs < maxAgeMs;
  } catch { /* missing */ }
  if (!index || !fresh) {
    try {
      index = await downloadDrugPriceIndex();
      await mkdir(dirname(indexPath), { recursive: true });
      await writeFile(indexPath, JSON.stringify(index));
    } catch (error) {
      console.error('drug price index update failed:', error);
    }
  }
  return index;
}
