import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeInstoreCode,
  decodeTwoRowDiscount,
  extractExplicitUnitPrice,
  extractPageUnitPrice,
  extractSnippetPrice,
  extractStructuredPrice,
  hasEstimatedInstorePrice,
  inspectCheckDigit,
  lookupJan,
  parseAskulProductHtml,
  parseBookPriceYen,
  parseFamimaFfHtml,
  parseOgProductHtml,
  parseSevenElevenHtml,
  parseShopifyProductJson,
  parseYahooHits,
  summarizeIntegratedPrices
} from '../src/janLookup.js';
import { formatDiscountSummary, resolveBarcodeSummary } from '../src/barcodeSummary.js';

// Audit 2026-12-27: remaining holes of the same families fixed on
// 2026-12-26/27 (decimal/non-price amounts, in-store price estimation).

test('snippet skips non-price amounts in varied phrasings', () => {
  const cases = [
    '送料は全国一律550円 価格782円',
    '送料：税込550円 価格782円',
    '送料別550円 782円',
    '希望小売価格（税込）1,320円 販売価格782円',
    'メーカー希望小売価格は1,320円 販売価格782円',
    '参考価格：税込1,320円 販売価格782円',
    'メーカー価格1,320円 782円',
    '小売価格1,320円 782円',
    '500円分のクーポン配布中 782円',
    '500円相当のポイント還元 782円',
    '最大500円分のポイント 782円',
    '500円値引き 782円',
    '500円キャッシュバック 782円',
    '78円還元 782円',
    'クーポン額500円 782円',
    '割引額500円 782円',
    '3,980円以上で送料無料 782円',
    '送料無料まであと500円 782円',
    '10,000円購入で1,000円クーポン 782円',
    '通常価格より500円お得 782円',
    '改定前価格980円 現在1,100円',
    '旧価格980円 価格1,100円',
    '手数料330円 782円'
  ];
  for (const text of cases) {
    const expected = text.includes('1,100') ? 1100 : 782;
    assert.equal(extractSnippetPrice(text), expected, text);
  }
  // Per-weight unit prices are not the product price.
  assert.equal(extractSnippetPrice('100gあたり250円 内容量500g 価格1,250円'), 1250);
  assert.equal(extractSnippetPrice('250円/100g 価格1,250円'), 1250);
  assert.equal(extractSnippetPrice('1食あたり150円 価格1,500円'), 1500);
  assert.equal(extractSnippetPrice('単価（100g）250円 価格1,250円'), 1250);
  // Real prices next to those phrases still count.
  assert.equal(extractSnippetPrice('送料無料 782円'), 782);
  assert.equal(extractSnippetPrice('送料込み782円'), 782);
  assert.equal(extractSnippetPrice('値引き後価格 500円'), 500);
  assert.equal(extractSnippetPrice('クーポン配布中！価格782円'), 782);
});

test('explicit unit price does not match /10個 or /100g as /1', () => {
  assert.equal(extractExplicitUnitPrice('¥1,100/10個'), null);
  assert.equal(extractExplicitUnitPrice('¥250/100g'), null);
  assert.equal(extractExplicitUnitPrice('¥110/1個'), 110);
  assert.equal(extractExplicitUnitPrice('¥110/1'), 110);
});

test('page price skips list-price labels and foreign currency', () => {
  const jan = '4582465653138';
  assert.equal(extractPageUnitPrice(`<p>参考小売価格 1,320円 販売価格 782円</p><p>${jan}</p>`, jan), 782);
  assert.equal(extractPageUnitPrice(`<p>通常販売価格 1,320円 販売価格 782円</p><p>${jan}</p>`, jan), 782);
  assert.equal(extractPageUnitPrice(`<p>メーカー価格 ¥1,320（税込） 販売価格 782円</p><p>${jan}</p>`, jan), 782);
  assert.equal(extractPageUnitPrice(`<p>希望小売 価格 1,320円 販売価格 782円</p><p>${jan}</p>`, jan), 782);
  assert.equal(extractPageUnitPrice(`<p>まとめ買い10個 価格 7,800円</p><p>${jan}</p>`, jan), null);
  assert.equal(extractPageUnitPrice(
    `<meta property="product:price:amount" content="20.00"><meta property="product:price:currency" content="USD"><p>${jan} 価格 782円</p>`, jan), 782);
  assert.equal(extractStructuredPrice('{"priceSpecification":{"price":1320,"priceType":"https://schema.org/ListPrice"},"price":782}'), 782);
  assert.equal(extractStructuredPrice('{"price":20,"priceCurrency":"USD"}'), null);
  assert.equal(extractStructuredPrice('{"price":782,"priceCurrency":"JPY"}'), 782);
  const og = parseOgProductHtml(
    `<meta property="og:title" content="テスト商品"><script>{"shipping":{"final_price":550},"final_price":782}</script><p>${jan}</p>`,
    jan, 'https://example.jp/');
  assert.equal(og[0].price, 782);
});

test('askul does not take list price or shipping after the sales unit', () => {
  const jan = '4582465653138';
  const list = `<html><head><meta property="og:title" content="テスト商品"></head><body>JANコード：${jan} 販売単位 1袋（40個入） 希望小売価格 ￥1,320（税込） 価格 ￥782（税込）</body></html>`;
  assert.equal(parseAskulProductHtml(list, jan, 'https://example.jp/')[0].price, 782);
  const shipping = `<html><head><meta property="og:title" content="テスト商品"></head><body>JANコード：${jan} 販売単位：1袋（40個入） 送料 ￥550（税込） ￥782（税込）</body></html>`;
  assert.equal(parseAskulProductHtml(shipping, jan, 'https://example.jp/')[0].price, 782);
});

test('shopify variant price requires an identified variant', () => {
  const jan = '4582465653138';
  const hits = parseShopifyProductJson({
    title: 'テスト商品', handle: 'other', body_html: jan,
    variants: [{ barcode: '111', price: 55000 }, { barcode: '222', price: 78200 }]
  }, jan, 'https://example.jp/');
  assert.equal(hits[0].price, null);
});

test('seven/famima do not take the decimal tail as the base price', () => {
  const seven = parseSevenElevenHtml('<meta property="og:title" content="テスト"><p>1個あたり19.55円（税込21.11円）</p>', '041032', 'https://example.jp/');
  assert.ok(Number.isNaN(seven[0].price));
  assert.equal(seven[0].priceExclTax, null);
  const famima = parseFamimaFfHtml('<meta property="og:title" content="テスト"><p>1個あたり19.55円（税込21円）</p>', '0410328', 'https://example.jp/');
  assert.ok(Number.isNaN(famima[0].price));
  assert.equal(famima[0].priceExclTax, null);
});

test('mall and aggregation prices are whole yen within range', () => {
  const jan = '4582465653138';
  const hits = parseYahooHits({ hits: [{ name: 'テスト', price: 19.55, janCode: jan }] }, jan);
  assert.ok(Number.isNaN(hits[0].price));
  assert.equal(summarizeIntegratedPrices([{ name: 'テスト', price: 19.55 }]), null);
  assert.equal(summarizeIntegratedPrices([{ name: 'テスト', price: 1 }]), null);
});

test('book price parsing never truncates or concatenates', () => {
  assert.equal(parseBookPriceYen('1980円（税込2178円）'), 1980);
  assert.equal(parseBookPriceYen('1000～2000円'), null);
  assert.equal(parseBookPriceYen('19.55円'), null);
  assert.equal(parseBookPriceYen('1,980'), 1980);
  assert.equal(parseBookPriceYen('1500円'), 1500);
});

test('famima FF and S-company digits are not an embedded price', () => {
  assert.equal(decodeInstoreCode('2004103282026'), null);
  assert.equal(hasEstimatedInstorePrice('2004103282026'), false);
  const fresh = decodeInstoreCode('20412341514181228231000001');
  assert.equal(fresh.price, null);
  assert.equal(hasEstimatedInstorePrice('20412341514181228231000001', fresh), false);
  const label = decodeInstoreCode('20412341514181000302');
  assert.equal(label.basePrice, null);
  assert.equal(label.finalPrice, null);
});

test('discount rate of 100% or more yields no negative final price', () => {
  for (const code of ['27100188016889999990101501', '2710018801688030001503', '9220015027100188016889']) {
    const decoded = decodeInstoreCode(code);
    assert.equal(decoded.finalPrice, null, code);
    assert.ok(!formatDiscountSummary(decoded).includes('-'), code);
  }
  const zero = decodeInstoreCode('27100188016889999990205001');
  assert.equal(zero.finalPrice, 0);
  assert.equal(formatDiscountSummary(zero), '500円引き（値引後 約0円）');
});

test('two-row reaction depends on the base JAN, not the segment prefix', () => {
  const decoded = decodeTwoRowDiscount('2449017378326', '2914700001985');
  assert.equal(decoded.newPrice, 198);
  assert.equal(hasEstimatedInstorePrice('2449017378326', decoded), false);
});

test('ITF-14 wrapping an in-store code exposes its embedded price', () => {
  assert.deepEqual(decodeInstoreCode('00283125701780'), { price: 178, priceCdValid: true });
  assert.equal(hasEstimatedInstorePrice('00283125701780'), true);
});

test('unknown discount kind is not labelled as a price change', () => {
  assert.equal(decodeInstoreCode('27100188016889999991901001').discountKind, '種別不明');
  assert.equal(decodeInstoreCode('09271001880168810505').discountKind, '種別不明');
});

test('unknown 22-digit format with a valid check digit is not a CD mismatch', () => {
  assert.deepEqual(inspectCheckDigit('4901737832147040000301'), { ok: true, expected: null });
});

test('summary falls back to the embedded price when the result has none', async () => {
  const summary = await resolveBarcodeSummary('0283125701780', {
    lookupJanFn: async () => ({ name: 'テスト', price: null, source: 'テスト' })
  });
  assert.equal(summary.amount, 178);
  assert.match(summary.priceNote, /埋め込み価格 178円/);
});

test('unknown discount form still looks up the wrapped base JAN', async () => {
  const cache = {
    '4901737832147': { jan: '4901737832147', lookupVersion: 17, name: 'テスト商品', price: null, source: '手動登録' }
  };
  assert.equal((await lookupJan('000049017378321473001987', { cache }))?.name, 'テスト商品');
  assert.equal((await lookupJan('490173783214780000', { cache }))?.name, 'テスト商品');
});

test('book, magazine add-on, Lawson 15-prefix and eco codes with a readable price are not ❌', async () => {
  const { gs1CheckDigit } = await import('../src/janLookup.js');
  // Book second row: base price 1,280 embedded.
  assert.equal(hasEstimatedInstorePrice('1920282012807'), true);
  // Magazine with price add-on: 600; without add-on stays a failure.
  assert.equal(hasEstimatedInstorePrice('491029931055000600'), true);
  assert.equal(hasEstimatedInstorePrice('4910299310550'), false);
  // Lawson 15-prefix: tax-included selling price 298.
  const body15 = '1501234500298000000';
  assert.equal(hasEstimatedInstorePrice(body15 + String(gs1CheckDigit(body15))), true);
  // FamilyMart eco-discount: 30 yen off.
  const ecoBody = '51240840030';
  assert.equal(hasEstimatedInstorePrice(ecoBody + String(gs1CheckDigit(ecoBody))), true);
  // Discount labels on a normal JAN stay ❌ even with an embedded new price.
  assert.equal(hasEstimatedInstorePrice('490173783214780298'), false);
});
