import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildResult,
  formatJanReply,
  fullWidthLength,
  isValidJanCheckDigit,
  lookupJan,
  parseJanCode,
  parseJanCodes,
  parseRakutenHits,
  parseYahooHits,
  shortenProductName,
  summarizePrices
} from '../src/janLookup.js';

test('parses JAN input with full-width digits, spaces and hyphens', () => {
  assert.deepEqual(parseJanCode('４９８７０３５３４８７０２'), { jan: '4987035348702', checkDigitOk: true });
  assert.deepEqual(parseJanCode('4901002-004514'), { jan: '4901002004514', checkDigitOk: true });
  assert.equal(parseJanCode('hello'), null);
  assert.equal(parseJanCode('12345'), null);
  assert.equal(parseJanCode('4987035348703')?.checkDigitOk, false);
});

test('parses multiple JAN codes, one per line', () => {
  assert.deepEqual(
    parseJanCodes('4987035348702\n4901002-004514\n\n４９０２７７７２３８３３３'),
    [
      { jan: '4987035348702', checkDigitOk: true },
      { jan: '4901002004514', checkDigitOk: true },
      { jan: '4902777238333', checkDigitOk: true }
    ]
  );
  assert.deepEqual(parseJanCodes('4987035348702\nhello'), []);
  assert.deepEqual(parseJanCodes(''), []);
});

test('validates EAN-8 check digits', () => {
  // 49010027 is the S&B spice JAN-8 prefix family; compute via a known-good code:
  assert.equal(isValidJanCheckDigit('4901002004514'), true);
  assert.equal(isValidJanCheckDigit('4901002004515'), false);
});

test('cleans product names without truncating them', () => {
  assert.equal(
    shortenProductName('大塚製薬 ポカリスエット 500ml ペットボトル', '大塚製薬'),
    'ポカリスエット500mlペットボトル'
  );
  assert.equal(
    shortenProductName('サントリー天然水スパークリングレモン 500ml', 'サントリー'),
    '天然水スパークリングレモン500ml'
  );
  assert.equal(shortenProductName('ポカリスエット 300ml', '大塚製薬'), 'ポカリスエット300ml');
  assert.equal(shortenProductName('十勝豚丼のたれ 2.3kg 1072301 6個 （直送品）', 'ソラチ'), '十勝豚丼のたれ2.3kg1072301 6個（直送品）');
  assert.equal(shortenProductName('ポカリスエット ３００ｍｌ', '大塚製薬'), 'ポカリスエット３００ｍｌ');
});

test('shortening drops case-sale notation but keeps single capacity', () => {
  const short = shortenProductName('ポカリスエット 500ml×24本', '大塚製薬');
  assert.ok(!short.includes('24'));
  assert.ok(short.includes('500ml'));
});

test('summarizes prices from single items only when available', () => {
  const summary = summarizePrices([
    { name: 'ポカリスエット 500ml', price: 150 },
    { name: 'ポカリスエット 500ml', price: 170 },
    { name: 'ポカリスエット 500ml×24本', price: 3400 },
    { name: 'ポカリスエット 500ml ケース', price: 3300 }
  ]);
  assert.deepEqual(summary, { median: 160, min: 150, max: 170, count: 2, singleOnly: true, packCount: 1, packUnit: '本', unitPrice: null });
});

test('parses Yahoo hits and verifies janCode', () => {
  const hits = parseYahooHits({
    hits: [
      { name: 'ポカリスエット 500ml', price: 158, janCode: '4987035348702', brand: { name: '大塚製薬' } },
      { name: '別商品', price: 100, janCode: '4900000000000', brand: { name: '他社' } }
    ]
  }, '4987035348702');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].brand, '大塚製薬');
});

test('parses Rakuten hits only when the JAN appears in caption or name', () => {
  const hits = parseRakutenHits({
    Items: [
      { Item: { itemName: 'ポカリスエット 500ml', itemPrice: 160, itemCaption: 'JAN 4987035348702' } },
      { Item: { itemName: '無関係な商品', itemPrice: 100, itemCaption: '説明文' } }
    ]
  }, '4987035348702');
  assert.equal(hits.length, 1);
});

test('builds and formats a reply within the spec', () => {
  const result = buildResult('4987035348702', [
    { name: '大塚製薬 ポカリスエット 500ml ペットボトル', price: 150, brand: '大塚製薬' },
    { name: 'ポカリスエット 500ml', price: 170, brand: '大塚製薬' }
  ], 'Yahoo!ショッピング');
  const reply = formatJanReply(result);
  assert.match(reply, /商品名：ポカリスエット/);
  assert.match(reply, /ブランド：大塚製薬/);
  assert.match(reply, /小売価格：約160円/);
  assert.equal(result.shortName, 'ポカリスエット500ml');
});

test('lookup uses Yahoo first and caches the result', async () => {
  const cache = {};
  const fetchJsonFn = async () => ({
    hits: [{ name: 'ポカリスエット 500ml', price: 158, janCode: '4987035348702', brand: { name: '大塚製薬' } }]
  });
  const first = await lookupJan('4987035348702', { yahooAppId: 'dummy', cache, fetchJsonFn });
  assert.equal(first.source, 'Yahoo!ショッピング');
  const second = await lookupJan('4987035348702', { yahooAppId: 'dummy', cache, fetchJsonFn: async () => { throw new Error('must not fetch'); } });
  assert.equal(second.fromCache, true);
});

test('lookup returns null when no source is configured or nothing hits', async () => {
  assert.equal(await lookupJan('4987035348702', {}), null);
  const fetchJsonFn = async () => ({ hits: [] });
  assert.equal(await lookupJan('4987035348702', { yahooAppId: 'dummy', fetchJsonFn }), null);
});

test('inventory status is stripped and alphanumeric width is preserved', () => {
  assert.equal(
    shortenProductName('AMD RyzenThreadripper 9980X 目安在庫=△', 'AMD'),
    'RyzenThreadripper9980X'
  );
  const result = buildResult('0730143317542', [
    { name: 'AMD RyzenThreadripper 9980X 目安在庫=△', price: 1161528, brand: 'AMD' }
  ], 'Yahoo!ショッピング');
  assert.equal(result.name, 'AMD RyzenThreadripper 9980X');
  assert.equal(result.shortName, 'RyzenThreadripper9980X');
});

test('bracketed condition tags are stripped from product names', () => {
  assert.equal(
    shortenProductName('【中古】 【美品】 ソニー α9 III ボディ [ILCE-9M3]', ''),
    'ソニーα9IIIボディ'
  );
});
