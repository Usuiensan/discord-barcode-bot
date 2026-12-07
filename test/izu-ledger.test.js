import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarize, buildSlipBytes, matchSecretPath, sheetCsvRow, sanitizeReceiptAi } from '../tools/izu-ledger/server.mjs';

test('form is image-reading only, with photo decode fallback for iOS Chrome', () => {
  const html = readFileSync(new URL('../tools/izu-ledger/form.html', import.meta.url), 'utf8');
  for (const id of ['name', 'type', 'pool', 'amount', 'store', 'content', 'note']) {
    assert.ok(!html.includes(`id="${id}"`), `input #${id} must be removed`);
  }
  // No dead-end "unsupported browser" gate: ZXing loads with CDN fallback,
  // and a still-photo decode path exists when camera video is unavailable.
  assert.ok(!html.includes('このブラウザはバーコード読み取り未対応です'));
  assert.ok(html.includes('decodeFromImageUrl'));
  assert.ok(html.includes('cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js'));
  assert.ok(html.includes('バーコード写真から読み取る'));
});

test('summarize computes unsettled advances and pool balance', () => {
  const s = summarize([
    { name: 'A', type: '入金', pool: '食事', amount: 5500 },
    { name: 'B', type: '入金', pool: '食事', amount: 5500 },
    { name: 'A', type: '立替', pool: '食事', amount: 3000 },
    { name: 'A', type: '返金', pool: '食事', amount: 3000 },
    { name: 'B', type: '出金', pool: '食事', amount: 2000 },
  ]);
  assert.equal(s.people.A.未精算, 0);
  assert.equal(s.pools.食事.残高, 5500 * 2 - 2000 - 3000);
});

test('slip bytes contain entry id QR payload and cut', () => {
  const bytes = buildSlipBytes({ id: 12, createdAt: '2027-01-09T06:00:00Z', name: 'うすいえんさん',
    type: '立替', pool: '食事', amount: 1234, content: 'BBQ食材', items: [], note: '' });
  assert.ok(bytes.length > 100);
  assert.ok(bytes.includes(Buffer.from('IZU-LEDGER-12')));
});

test('form has no passcode gate and uses unit price x qty rows', () => {
  const html = readFileSync(new URL('../tools/izu-ledger/form.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('パスコード'));
  assert.ok(!html.includes('x-passcode'));
  assert.ok(html.includes('単価'));
  assert.ok(html.includes('data-inc'));
  assert.ok(html.includes('data-dec'));
  assert.ok(html.includes('小計'));
  assert.ok(html.includes('unitPrice'));
});

test('matchSecretPath only accepts the exact long secret segment', () => {
  const secret = 'a'.repeat(32);
  assert.equal(matchSecretPath(`/${secret}/`, secret), '/');
  assert.equal(matchSecretPath(`/${secret}/api/jan`, secret), '/api/jan');
  assert.equal(matchSecretPath('/', secret), null);
  assert.equal(matchSecretPath('/api/jan', secret), null);
  assert.equal(matchSecretPath(`/${'a'.repeat(31)}/`, secret), null);
  assert.equal(matchSecretPath(`/${secret}x/`, secret), null);
  assert.equal(matchSecretPath('/%E0%A4%A/', secret), null);
});

test('sheetCsvRow emits one IMPORTDATA row and blocks formula injection', () => {
  assert.equal(sheetCsvRow('明治 果汁グミ', 158), '"明治 果汁グミ",158\n');
  assert.equal(sheetCsvRow('=IMPORTDATA("x")', null), `"'=IMPORTDATA(""x"")",\n`);
  assert.equal(sheetCsvRow('', null), '"",\n');
});

test('sanitizeReceiptAi keeps printed total separate from item sum', () => {
  const r = sanitizeReceiptAi({ store: 'スーパーあおぞら 伊東店', date: '2027-01-09 16:42', total: 3307,
    items: [
      { name: '牛乳 1000ml', unitPrice: 198, qty: 1, subtotal: 198 },
      { name: '卵 10個入', unitPrice: 258, qty: 2, subtotal: 516 },
      { name: '鶏もも肉', unitPrice: 1280, qty: 1, subtotal: 1280 },
      { name: 'ビール 350ml', unitPrice: 178, qty: 6, subtotal: 1068 },
    ] });
  assert.equal(r.store, 'スーパーあおぞら 伊東店');
  assert.equal(r.total, 3307);
  assert.equal(r.itemsSum, 3062);
  assert.equal(r.discrepancy, 245);
});

test('sanitizeReceiptAi rejects junk and never invents values', () => {
  assert.equal(sanitizeReceiptAi(null), null);
  const r = sanitizeReceiptAi({ store: 42, date: 'yesterday', total: 'abc',
    items: [{ name: '', unitPrice: 100, qty: 1 }, { name: '値引き', unitPrice: -50, qty: 0, subtotal: -50 },
      { name: '謎', unitPrice: null, qty: 99999, subtotal: null }] });
  assert.equal(r.store, '');
  assert.equal(r.date, null);
  assert.equal(r.total, null);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].unitPrice, -50);
  assert.equal(r.items[1].unitPrice, null);
  assert.equal(r.itemsSum, null);
  assert.equal(r.discrepancy, null);
});

test('form tries AI recognition first and keeps Tesseract fallback', () => {
  const html = readFileSync(new URL('../tools/izu-ledger/form.html', import.meta.url), 'utf8');
  assert.ok(html.includes('/api/receipt-ai'));
  assert.ok(html.includes('AI明細で置き換え'));
  assert.ok(html.includes('AI明細を追加'));
  assert.ok(html.includes('Tesseract.recognize'));
  assert.ok(html.indexOf('receiptAi(canvas)') < html.indexOf('Tesseract.recognize'));
});
