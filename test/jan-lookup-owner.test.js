import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJanEmbedData, makerCodeOf, parseMakerOwnerResults } from '../src/janLookup.js';

test('maker code is the leading 7 digits (JAN-13) or 4 digits (JAN-8)', () => {
  assert.equal(makerCodeOf('4901750408725'), '4901750');
  assert.equal(makerCodeOf('49027772'), '4902');
  assert.equal(makerCodeOf('123'), '');
});

test('owner comes from an explicit maker label next to a JAN with the prefix', () => {
  // Real shape of the 4965534 results: product name leads the title and
  // the wholesaler follows it; the maker is only in the description.
  const json = { web: { results: [
    {
      title: '水槽クリーナースポイト | 株式会社 田中利数商店',
      url: 'https://www.tanaka-t-s.co.jp/product/x/',
      description: '品番: 1082 · メーカー: 山田化学 · JANコード: 4965534108201 · 入り数: 10入ｘ26'
    },
    {
      title: 'ディスプレイドームM | 株式会社 田中利数商店',
      url: 'https://www.tanaka-t-s.co.jp/product/y/',
      description: 'メーカー: 山田化学 · JANコード: 4965534328715'
    }
  ] } };
  assert.equal(parseMakerOwnerResults(json, '4965534'), '山田化学');
});

test('product names and unbacked titles are never taken as the owner', () => {
  assert.equal(parseMakerOwnerResults({ web: { results: [] } }, '4965534'), '');
  // Company-looking title without the maker code anywhere: no evidence.
  assert.equal(parseMakerOwnerResults({ web: { results: [
    { title: '日本製紙クレシア | unico', url: 'https://example.co.jp/', description: 'ティシュー' }
  ] } }, '4901750'), '');
  // Maker label in a result that shows a different prefix: not evidence.
  assert.equal(parseMakerOwnerResults({ web: { results: [
    { title: 'なにか | 店', url: 'https://example.co.jp/', description: 'メーカー: 別会社 · JANコード: 4901234567894' }
  ] } }, '4965534'), '');
  assert.equal(parseMakerOwnerResults({ web: { results: [
    { title: '標準企業コードリスト', url: 'https://example.co.jp/list', description: '4965534' }
  ] } }, '4965534'), '');
});

test('legal name forms and majority voting', () => {
  const json = { web: { results: [
    {
      title: '洗剤ケース | ブログ',
      url: 'https://example.co.jp/a',
      description: '製造元：山田化学株式会社 JANコード：4965534 191319'
    },
    {
      title: '山田化学株式会社 | 公式サイト',
      url: 'https://example.co.jp/b',
      description: 'JANコード 4965534115117 の製品情報'
    },
    {
      title: '別商品 | 店',
      url: 'https://example.co.jp/c',
      description: 'メーカー: 間違い商事 · JANコード: 4965534000000'
    }
  ] } };
  assert.equal(parseMakerOwnerResults(json, '4965534'), '山田化学株式会社');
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
