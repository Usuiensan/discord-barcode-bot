import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJanEmbedData, buildResult, parseYahooHits } from '../src/janLookup.js';
import { buildPrintQueueMessage, inferPrinterBarcodeType } from '../src/printQueueFormatter.js';

const sampleJson = {
  hits: [{
    name: '大塚製薬 ポカリスエット 300ml ペットボトル 24本 1ケース',
    price: 3126,
    janCode: '4987035348702',
    url: 'https://store.shopping.yahoo.co.jp/example/1.html',
    image: { small: 'https://example.jp/s.jpg', medium: 'https://example.jp/m.jpg' },
    brand: { name: 'ポカリスエット' },
    parentBrands: [{ name: 'ブランド' }, { name: '大塚製薬' }]
  }, {
    name: '大塚製薬 ポカリスエット 300ml×24本',
    price: 3360,
    janCode: '4987035348702',
    brand: { name: 'ポカリスエット' },
    parentBrands: [{ name: 'ブランド' }, { name: '大塚製薬' }]
  }, {
    name: '大塚製薬 ポカリスエット 300ml 24本',
    price: 2680,
    janCode: '4987035348702',
    brand: { name: 'ポカリスエット' },
    parentBrands: [{ name: 'ブランド' }, { name: '大塚製薬' }]
  }]
};

test('yahoo hits carry image and product urls', () => {
  const hits = parseYahooHits(sampleJson, '4987035348702');
  assert.equal(hits[0].imageUrl, 'https://example.jp/m.jpg');
  assert.equal(hits[0].url, 'https://store.shopping.yahoo.co.jp/example/1.html');
});

test('embed data is a table of jan, maker and price with the product image', () => {
  const result = buildResult('4987035348702', parseYahooHits(sampleJson, '4987035348702'), 'Yahoo!ショッピング');
  const data = buildJanEmbedData(result);
  assert.equal(data.title, result.shortName);
  assert.equal(data.imageUrl, 'https://example.jp/m.jpg');
  const byName = Object.fromEntries(data.fields.map((field) => [field.name, field.value]));
  assert.equal(byName.JAN, '4987035348702');
  assert.equal(byName['ブランド'], '大塚製薬');
  assert.match(byName['小売価格'], /約3,126円/);
  assert.match(byName['小売価格'], /1本あたり約130円/);
});

test('print queue message formats product info with !barcode jan13 command', () => {
  const result = buildResult('4987035348702', parseYahooHits(sampleJson, '4987035348702'), 'Yahoo!ショッピング');
  const content = buildPrintQueueMessage(result);
  assert.match(content, /大塚製薬/);
  assert.match(content, /約3,126円/);
  assert.doesNotMatch(content, /価格情報なし/);
  assert.match(content, /!barcode jan13 4987035348702/);
  assert.equal(inferPrinterBarcodeType('4987035348702'), 'jan13');
});

test('print queue message uses jan8, upca, itf and code128 according to code length', () => {
  assert.equal(inferPrinterBarcodeType('49010020'), 'jan8');
  assert.equal(inferPrinterBarcodeType('220885602131'), 'upca');
  assert.equal(inferPrinterBarcodeType('04987081753352'), 'itf');
  assert.equal(inferPrinterBarcodeType('922900001002844233027851'), 'code128');
  const content = buildPrintQueueMessage({
    jan: '49010020',
    shortName: 'テスト',
    name: 'テスト',
    maker: 'テスト社',
    price: null,
    source: 'Yahoo!ショッピング',
    imageUrl: '',
    url: ''
  });
  assert.match(content, /!barcode jan8 49010020/);
});
