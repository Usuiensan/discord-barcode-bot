import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildEmbedFields,
  classifyJanCode,
  fetchPmdaJan,
  gs1Country,
  isIdentifiedResult,
  lookupJan,
  makerCodeOf,
  parseJanCode
} from '../src/janLookup.js';

// 2026-12-29: (01)04987087042740 (ゾフルーザ, dispensing package) came
// back unidentified with 発行国 アメリカ・カナダ. The indicator-0 drug
// GTIN also matches /^0(45|49)/, so it took the case-sale JAN path and
// PMDA was only one parallel source among the retail/mall search; a
// single failed PMDA attempt left nothing that could name the drug.
const PMDA_HTML = '<div class="medicine"><div class="title">ゾフルーザ錠10mg／ゾフルーザ錠20mg／ゾフルーザ顆粒2%分包</div>'
  + '<div class="text"><span>一般名／成分名 :</span> <span>バロキサビル　マルボキシル</span></div></div>';

test('dispensing-package drug GTIN-14 (01)04987087042740 resolves via PMDA first', async () => {
  const parsed = parseJanCode('0104987087042740');
  assert.deepEqual(parsed, { jan: '04987087042740', checkDigitOk: true });
  assert.equal(classifyJanCode(parsed.jan).kind, 'GTIN-14（調剤包装単位）');
  const urls = [];
  const result = await lookupJan(parsed.jan, {
    pmdaEnabled: true,
    retailEnabled: true,
    fetchTextFn: async (url) => { urls.push(url); return PMDA_HTML; },
    fetchJsonFn: async (url) => { urls.push(url); return {}; }
  });
  assert.equal(result.name, 'ゾフルーザ錠10mg／ゾフルーザ錠20mg／ゾフルーザ顆粒2%分包');
  assert.equal(result.genericName, 'バロキサビル　マルボキシル');
  assert.equal(result.source, 'PMDA医薬品情報');
  assert.equal(result.jan, '04987087042740');
  assert.equal(result.gtin13, '4987087042740');
  assert.equal(isIdentifiedResult(result), true);
  // PMDA on the GTIN-14 itself, and no retail/mall search at all.
  assert.deepEqual(urls, ['https://www.pmda.go.jp/PmdaSearch/rdSearch/01/04987087042740?user=2']);
});

test('sales / outer package drug GTINs also go to PMDA first', async () => {
  for (const [code, kind] of [
    ['14987190500035', 'GTIN-14（販売包装単位）'],
    ['24987190500032', 'GTIN-14（元梱包装単位）']
  ]) {
    assert.equal(classifyJanCode(code).kind, kind);
    const urls = [];
    const result = await lookupJan(code, {
      pmdaEnabled: true,
      fetchTextFn: async (url) => { urls.push(url); return PMDA_HTML; }
    });
    assert.equal(result.source, 'PMDA医薬品情報', code);
    assert.equal(result.jan, code);
    assert.deepEqual(urls, ['https://www.pmda.go.jp/PmdaSearch/rdSearch/01/' + code + '?user=2']);
  }
});

test('PMDA transient failure is retried for drug GTINs', async () => {
  let calls = 0;
  const hits = await fetchPmdaJan('04987087042740', async () => {
    calls += 1;
    if (calls === 1) throw new Error('timeout');
    if (calls === 2) return '<html><title>品目選択</title></html>';
    return PMDA_HTML;
  });
  assert.equal(calls, 3);
  assert.match(hits[0].name, /ゾフルーザ/);
});

test('PMDA genuine miss for a drug GTIN falls back to the inner JAN search', async () => {
  const urls = [];
  const result = await lookupJan('04987087042740', {
    pmdaEnabled: true,
    fetchTextFn: async (url) => { urls.push(url); return '<html></html>'; },
    fetchJsonFn: async (url) => {
      urls.push(url);
      if (url.includes('4987087042740')) {
        return { status: 1, product: { product_name: 'ゾフルーザ錠20mg', brands: '塩野義製薬' } };
      }
      return {};
    }
  });
  assert.equal(result.name, 'ゾフルーザ錠20mg');
  assert.ok(urls.some((u) => u.includes('4987087042740')));
});

test('GTIN-14 country and maker code skip the packaging indicator', () => {
  assert.equal(gs1Country('04987087042740'), '日本');
  assert.equal(gs1Country('14987190500035'), '日本');
  assert.equal(gs1Country('04569951110023'), '日本');
  assert.equal(makerCodeOf('04987087042740'), '4987087');
  assert.equal(makerCodeOf('4987087042740'), '4987087');
  const fields = buildEmbedFields({
    jan: '04987087042740', maker: '不明', genericName: '', price: null, source: 'PMDA医薬品情報'
  });
  assert.equal(fields[0].name, 'GTIN-14');
  assert.equal(fields[0].value, '04987087042740');
});

test('mall price is not cached when Askul fails transiently', async () => {
  const jan = '4582465653138';
  const result = await lookupJan(jan, {
    yahooAppId: 'test',
    retailEnabled: true,
    aeonEnabled: false,
    fetchTextFn: async (url) => {
      if (url.includes('askul.co.jp')) throw new Error('HTTP 403 for www.askul.co.jp');
      return '<html></html>';
    },
    fetchJsonFn: async (url) => {
      if (url.includes('shopping.yahooapis.jp')) {
        return { hits: [{ name: 'リップルカップ 12オンス 黒 40個', price: 7514, janCode: jan, brand: { name: 'ファーストレイト' } }] };
      }
      return {};
    }
  });
  assert.equal(result.price.median, 7514);
  assert.equal(result.lookupVersion, undefined);
});

test('askul fetch sends a browser user agent', async () => {
  const { fetchAskulJan, resetRetailCooldownForTests } = await import('../src/janLookup.js');
  // The previous test mocked an Askul 403, which now starts a cooldown.
  resetRetailCooldownForTests();
  const seen = [];
  const hits = await fetchAskulJan('4582465653138', async (url, headers) => {
    seen.push([url, headers]);
    if (url.includes('/ksearch/')) return '<script>TRYLION_SEARCH.Env.PAGE = {"itemIdList":["2926749"]}</script>';
    return '<html><head><title>リップルカップ ブラック 12オンス 1袋（40個入）ファーストレイト 紙コップ - アスクル</title></head><body><p>販売単位 1袋（40個入） 価格 ￥782（税込）</p><p>メーカー：ファーストレイト ／JANコード：4582465653138</p></body></html>';
  });
  assert.equal(seen.length, 2);
  for (const [, headers] of seen) assert.match(headers['User-Agent'], /^Mozilla\/5\.0/);
  assert.equal(hits[0].price, 782);
});
