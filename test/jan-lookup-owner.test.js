import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJanEmbedData, makerCodeOf, parseMakerOwnerResults } from '../src/janLookup.js';

test('maker code is the leading 7 digits (JAN-13) or 4 digits (JAN-8)', () => {
  assert.equal(makerCodeOf('4901750408725'), '4901750');
  assert.equal(makerCodeOf('49027772'), '4902');
  assert.equal(makerCodeOf('123'), '');
});

test('owner is parsed from a company-led non-shopping result', () => {
  const json = { web: { results: [
    { title: 'スコッティ カシミア | オオサキ ヤフー店', url: 'https://store.shopping.yahoo.co.jp/x' },
    { title: '日本製紙クレシア | unico', url: 'https://www.act-nissin-iryouki.com/' }
  ] } };
  assert.equal(parseMakerOwnerResults(json), '日本製紙クレシア');
  assert.equal(parseMakerOwnerResults({ web: { results: [] } }), '');
  assert.equal(parseMakerOwnerResults({ web: { results: [
    { title: '標準企業コードリスト', url: 'https://example.co.jp/list' }
  ] } }), '');
});

test('embed hides the maker field when unknown and shows the maker code', () => {
  const result = {
    jan: '4901750408725', name: 'なにか', shortName: 'なにか', maker: '不明',
    price: null, source: 'Brave検索', imageUrl: '', url: ''
  };
  const data = buildJanEmbedData(result, { code: '4901750', owner: '日本製紙クレシア' });
  const names = data.fields.map((field) => field.name);
  assert.ok(!names.includes('ブランド'));
  const makerField = data.fields.find((field) => field.name === 'メーカーコード');
  assert.equal(makerField.value, '4901750（持ち主：日本製紙クレシア）');

  const known = buildJanEmbedData({ ...result, maker: '明治' }, { code: '4901750', owner: '明治' });
  assert.ok(known.fields.some((field) => field.name === 'ブランド' && field.value === '明治'));
});
