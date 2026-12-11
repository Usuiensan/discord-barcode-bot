import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyJanCode,
  isOverseasEan,
  lookupJan,
  parseUpcItemDbHits,
  upcItemDbCooldownRemainingMs
} from '../src/janLookup.js';

const upcJson = {
  code: 'OK',
  total: 1,
  offset: 0,
  items: [{
    ean: '0049000042566',
    upc: '049000042566',
    title: 'Coca-Cola Zero Soda, 12 Fl. Oz.',
    brand: 'Coca-Cola Zero',
    images: [
      'http://example.com/insecure.jpg',
      'https://example.com/coke-zero.jpg'
    ],
    offers: [{ merchant: 'Wal-Mart.com', price: 9.08, currency: '' }]
  }]
};

function sourceFetch({ upc = upcJson, yahoo = { hits: [] } } = {}) {
  const called = [];
  const fetchJsonFn = async (url) => {
    if (url.includes('upcitemdb')) { called.push('upcitemdb'); return upc; }
    if (url.includes('yahooapis')) { called.push('yahoo'); return yahoo; }
    if (url.includes('openfoodfacts') || url.includes('openproductsfacts') || url.includes('openbeautyfacts')) {
      called.push('off');
      return { status: 0 };
    }
    throw new Error('unexpected url ' + url);
  };
  return { called, fetchJsonFn };
}

test('only overseas EAN/UPC codes count as overseas', () => {
  assert.equal(isOverseasEan('0049000042566'), true);
  assert.equal(isOverseasEan('5420058044514'), true);
  assert.equal(isOverseasEan('049000042566'), true);
  assert.equal(isOverseasEan('4902777238333'), false);
  assert.equal(isOverseasEan('4512345678901'), false);
  assert.equal(isOverseasEan('9784000000000'), false);
  assert.equal(isOverseasEan('4912345678901'), false);
  assert.equal(isOverseasEan('2781234567890'), false);
  assert.equal(isOverseasEan('1921234567890'), false);
  assert.equal(isOverseasEan('2012345678901'), false);
  assert.equal(isOverseasEan('49012345'), false);
});

test('parses UPCitemdb hits without a yen price', () => {
  const hits = parseUpcItemDbHits(upcJson, '0049000042566');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Coca-Cola Zero Soda, 12 Fl. Oz.');
  assert.equal(hits[0].brand, 'Coca-Cola Zero');
  assert.equal(hits[0].imageUrl, 'https://example.com/coke-zero.jpg');
  assert.ok(Number.isNaN(hits[0].price));
  assert.deepEqual(parseUpcItemDbHits({ code: 'OK', total: 0, items: [] }, '5420058044514'), []);
  assert.deepEqual(parseUpcItemDbHits(upcJson, '3017620422003'), [], 'mismatched codes are dropped');
});

test('overseas EAN hit returns name, brand and image from UPCitemdb', async () => {
  const { called, fetchJsonFn } = sourceFetch();
  const result = await lookupJan('0049000042566', { fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.ok(called.includes('upcitemdb'));
  assert.equal(result.source, 'UPCitemdb');
  assert.equal(result.name, 'Coca-Cola Zero Soda, 12 Fl. Oz.');
  assert.equal(result.maker, 'Coca-Cola Zero');
  assert.equal(result.imageUrl, 'https://example.com/coke-zero.jpg');
  assert.equal(result.price, null);
});

test('overseas EAN with no UPCitemdb hit keeps the issuing-country classification', async () => {
  const { fetchJsonFn } = sourceFetch({ upc: { code: 'OK', total: 0, offset: 0, items: [] } });
  const result = await lookupJan('5420058044514', { fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(result, null);
  assert.equal(classifyJanCode('5420058044514').kind, 'EAN（ベルギー・ルクセンブルク）');
});

test('domestic JAN never calls UPCitemdb', async () => {
  const { called, fetchJsonFn } = sourceFetch({
    yahoo: { hits: [{ name: '明治 果汁グミ 47g', price: 149, janCode: '4902777238333', brand: { name: '明治' } }] }
  });
  const result = await lookupJan('4902777238333', { yahooAppId: 'y', fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(result.source, 'Yahoo!ショッピング');
  assert.ok(!called.includes('upcitemdb'));
});

test('existing domestic sources win over UPCitemdb for overseas codes', async () => {
  const { fetchJsonFn } = sourceFetch({
    yahoo: { hits: [{ name: 'コカ・コーラ ゼロ 355ml', price: 198, janCode: '0049000042566', brand: { name: 'コカ・コーラ' } }] }
  });
  const result = await lookupJan('0049000042566', { yahooAppId: 'y', fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(result.source, 'Yahoo!ショッピング');
  assert.equal(result.price.median, 198);
});

test('UPCitemdb HTTP failure does not sink other sources', async () => {
  const fetchJsonFn = async (url) => {
    if (url.includes('upcitemdb')) throw new Error('HTTP 500 for api.upcitemdb.com');
    if (url.includes('yahooapis')) {
      return { hits: [{ name: 'コカ・コーラ ゼロ 355ml', price: 198, janCode: '0049000042566', brand: { name: 'コカ・コーラ' } }] };
    }
    return { status: 0 };
  };
  const result = await lookupJan('0049000042566', { yahooAppId: 'y', fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(result.source, 'Yahoo!ショッピング');
  assert.equal(upcItemDbCooldownRemainingMs(), 0, 'plain HTTP 500 must not mute the source');
});

test('UPCitemdb is queried with the 12-digit UPC form of a padded GTIN-13', async () => {
  const urls = [];
  const fetchJsonFn = async (url) => {
    urls.push(url);
    if (url.includes('upcitemdb')) {
      return { code: 'OK', total: 1, items: [{
        ean: '0042406954099', upc: '042406954099',
        title: 'Shure MV360 Spatial Audio Microphone Kit', brand: 'Shure', images: []
      }] };
    }
    return { status: 0 };
  };
  const result = await lookupJan('0042406954099', { fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.ok(urls.some((url) => url.includes('upc=042406954099')), urls.join('\n'));
  assert.equal(result.name, 'Shure MV360 Spatial Audio Microphone Kit');
});

test('EXCEED_LIMIT mutes UPCitemdb and other sources still answer', async () => {
  let upcCalls = 0;
  const fetchJsonFn = async (url) => {
    if (url.includes('upcitemdb')) { upcCalls += 1; return { code: 'EXCEED_LIMIT', message: 'Rate limit exceeded' }; }
    if (url.includes('yahooapis')) {
      const jan = new URL(url).searchParams.get('jan_code');
      return { hits: [{ name: '輸入菓子', price: 300, janCode: jan, brand: { name: '輸入元' } }] };
    }
    return { status: 0 };
  };
  const first = await lookupJan('3017620422003', { yahooAppId: 'y', fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(first.source, 'Yahoo!ショッピング');
  assert.equal(upcCalls, 1);
  assert.ok(upcItemDbCooldownRemainingMs() > 0);
  const second = await lookupJan('5449000000996', { yahooAppId: 'y', fetchJsonFn, upcItemDbMinIntervalMs: 0 });
  assert.equal(second.source, 'Yahoo!ショッピング');
  assert.equal(upcCalls, 1, 'UPCitemdb must stay silent while cooling down');
});

test('coupon and refund prefixes are not sent to UPCitemdb', () => {
  assert.equal(isOverseasEan('9801234567892'), false);
  assert.equal(isOverseasEan('9811234567891'), false);
  assert.equal(isOverseasEan('9901234567897'), false);
});

test('a mismatched EAN is dropped even when the UPC matches', () => {
  const json = {
    code: 'OK',
    total: 1,
    items: [{ ean: '3017620422003', upc: '049000042566', title: 'Other product', brand: 'X', images: [] }]
  };
  assert.deepEqual(parseUpcItemDbHits(json, '0049000042566'), []);
  const short = {
    code: 'OK',
    total: 1,
    items: [{ ean: '49000042566', upc: '', title: 'Short code', brand: 'X', images: [] }]
  };
  assert.deepEqual(parseUpcItemDbHits(short, '0049000042566'), []);
});

test('shortName never collapses to empty when name equals brand', async () => {
  const { buildResult } = await import('../src/janLookup.js');
  const result = buildResult('0049000042566', [{
    name: 'Brand', price: NaN, brand: 'Brand', productBrand: 'Brand', imageUrl: 'https://', url: ''
  }], 'UPCitemdb');
  assert.equal(result.shortName, 'Brand');
});

test('padded GTIN-13 of a UPC-A matches pages printing the 12-digit UPC', async () => {
  const { equivalentCodeForms, parseBraveResults } = await import('../src/janLookup.js');
  assert.deepEqual(equivalentCodeForms('0042406954099'), ['0042406954099', '042406954099']);
  assert.deepEqual(equivalentCodeForms('042406954099'), ['042406954099', '0042406954099']);
  assert.deepEqual(equivalentCodeForms('4902777238333'), ['4902777238333']);
  const hits = parseBraveResults({
    web: { results: [{
      title: 'Shure MV360 Spatial Audio Microphone Kit',
      url: 'https://example.com/shure-mv360',
      description: 'UPC: 042406954099'
    }] }
  }, '0042406954099');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'Shure MV360 Spatial Audio Microphone Kit');
});


test('shortName drops the separator left after removing the brand', async () => {
  const { shortenProductName } = await import('../src/janLookup.js');
  assert.equal(shortenProductName('SHURE/MV360', ['SHURE']), 'MV360');
});
