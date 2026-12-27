import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SHEET_FULL_HEADERS,
  buildSlipBytes,
  formatSheetCompactRow,
  formatSheetFullRow,
  formatSheetHeaderRow,
  janLookupResponse,
  matchSecretPath,
  sanitizeReceiptAi,
  sheetCsvRow,
  summarize
} from '../tools/izu-ledger/server.mjs';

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

test('spreadsheet IMPORTDATA resolves NON-PLU, instore, discounts, 2-row EAN-13, book/magazine, and special codes', async () => {
  const noNet = {
    cache: {},
    drugPriceIndex: null,
    lookupJanFn: async () => null,
    fetchMakerOwnerFn: async () => ''
  };

  // NON-PLU Type A (valid 4-digit price CD)
  const nonPluA = await janLookupResponse('0283125701780', noNet);
  assert.equal(nonPluA.ok, true);
  assert.equal(nonPluA.amount, 178);
  assert.equal(nonPluA.embeddedPrice, 178);
  assert.equal(nonPluA.priceCdValid, true);
  assert.match(nonPluA.priceNote, /プライスCD一致/);
  assert.equal(formatSheetCompactRow(nonPluA), '"インストア（NON-PLU）",178\n');

  // NON-PLU Type C (no price CD) and JAN-8 NON-PLU
  const nonPluC = await janLookupResponse('0400657302708', noNet);
  assert.equal(nonPluC.amount, 270);
  assert.equal(nonPluC.priceCdValid, false);
  assert.equal(formatSheetCompactRow(nonPluC), '"インストア（NON-PLU・推定）",270\n');
  const jan8NonPlu = await janLookupResponse('27101056', noNet);
  assert.equal(jan8NonPlu.amount, 105);

  // 24-digit Aeon 92-form over NON-PLU
  const aeon92 = await janLookupResponse('922800002027069021029863', noNet);
  assert.equal(aeon92.baseJan, '2706902102986');
  assert.equal(aeon92.basePrice, 298);
  assert.equal(aeon92.amount, 238);
  assert.match(aeon92.discountText, /20%引き/);
  assert.equal(aeon92.checkDigitText, '✓ 一致');
  assert.equal(formatSheetCompactRow(aeon92), '"通常価格298円を20%割引",238\n');

  // 20-digit yen-off over NON-PLU
  const yenOff20 = await janLookupResponse('02300555084152001003', noNet);
  assert.equal(formatSheetCompactRow(yenOff20), '"通常価格841円を100円値引",741\n');

  // 2-row EAN-13 discount passed in one cell (space-separated)
  const twoRow = await janLookupResponse('2802441140028 2998100002780', noNet);
  assert.equal(twoRow.baseJan, '0244114002981');
  assert.equal(twoRow.amount, 278);
  assert.match(twoRow.kind, /2段値引き/);
  assert.equal(formatSheetCompactRow(twoRow), '"通常価格298円から売価変更",278\n');

  // 8-digit standalone discount must not emit a maker code
  const disc8 = await janLookupResponse('99200040', noNet);
  assert.equal(disc8.makerCode, '');
  assert.equal(formatSheetCompactRow(disc8), '"40%割引（推定）",\n');

  // Book 2nd code, magazine add-on, S-company, Famima Eco, Seiyu CVP, Korean time barcode
  const book = await janLookupResponse('1920282012807', noNet);
  assert.equal(book.amount, 1280);
  assert.match(book.detailNote, /C0282/);

  const mag = await janLookupResponse('491029931055000600', noNet);
  assert.equal(mag.amount, 600);
  assert.match(mag.detailNote, /29931/);

  const sComp = await janLookupResponse('2041234151418', noNet);
  assert.match(sComp.detailNote, /米飯/);

  const eco = await janLookupResponse('0512408400301', noNet);
  assert.equal(eco.amount, -30);
  assert.match(eco.discountText, /30円引き/);

  const cvp = await janLookupResponse('0499007367290', noNet);
  assert.match(cvp.name, /西友\/サニー CVP/);

  const kr = await janLookupResponse('880106891940022008', noNet);
  assert.equal(kr.baseJan, '8801068919400');
  assert.match(kr.detailNote, /消費期限:08日 20時/);

  // 26-digit fresh-food label, no markdown yet (real Valor pork label)
  const fresh26 = await janLookupResponse('28225625065271228231000007', noNet);
  assert.equal(fresh26.kind, '生鮮インストアコード（26桁・消費期限付き）');
  assert.equal(fresh26.amount, 652);
  assert.equal(fresh26.embeddedPrice, 652);
  assert.equal(fresh26.baseJan, '2822562506527');
  assert.equal(fresh26.discountText, '');
  assert.match(fresh26.detailNote, /消費期限:12\/28 23時/);
  assert.equal(formatSheetCompactRow(fresh26), '"インストア（NON-PLU）",652\n');

  // Check digit mismatch reports expected trailing digit and suppresses price
  const badCd = await janLookupResponse('4902777238334', noNet);
  assert.equal(badCd.checkDigitOk, false);
  assert.equal(badCd.amount, null);
  assert.match(badCd.checkDigitText, /末尾は 3 が正しい/);
});

test('full 15-column barcode CSV exposes Discord-equivalent product, discount, maker, and source fields', async () => {
  const summary = await janLookupResponse('49024107354961000201', {
    cache: {},
    drugPriceIndex: null,
    lookupJanFn: async (code) => ({
      jan: '4902410735496',
      name: 'テスト菓子 100g',
      shortName: 'テスト菓子',
      maker: 'テスト製菓',
      price: { median: 200, min: 190, max: 210, count: 2, singleOnly: true, rounded: true, taxRate: 8, priceExclTax: 185, source: '実店舗' },
      source: 'イオンネットスーパー',
      url: 'https://example.jp/item/4902410735496'
    }),
    fetchMakerOwnerFn: async () => ''
  });

  assert.equal(summary.name, 'テスト菓子（20%引き（割引後 約160円））');
  assert.equal(formatSheetCompactRow(summary), '"テスト菓子（通常価格200円を20%割引）",160\n');
  assert.equal(summary.amount, 160);
  assert.equal(summary.baseJan, '4902410735496');
  assert.equal(summary.basePrice, 200);
  assert.equal(summary.brand, 'テスト製菓');
  assert.equal(summary.makerCodeText, '4902410（テスト製菓）');

  const headerCols = formatSheetHeaderRow().trim().split(',');
  assert.equal(headerCols.length, SHEET_FULL_HEADERS.length);
  assert.equal(SHEET_FULL_HEADERS.length, 15);

  const row = formatSheetFullRow(summary);
  assert.ok(row.endsWith('\n'));
  assert.ok(row.includes('"テスト製菓"'));
  assert.ok(row.includes('"4902410（テスト製菓）"'));
  assert.ok(row.includes('"https://example.jp/item/4902410735496"'));
});
