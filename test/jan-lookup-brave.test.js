import assert from 'node:assert/strict';
import test from 'node:test';
import { lookupJan, parseAeonHokkaidoHtml, parseBraveResults } from '../src/janLookup.js';

const braveJson = {
  web: {
    results: [
      {
        title: '明治 果汁グミゴールドキウイ 47g | ヨドバシ.com',
        url: 'https://www.yodobashi.com/product/100000001234567890/',
        description: '明治 果汁グミゴールドキウイ 47g 4902777238333 価格 149円（税込）',
        thumbnail: { src: 'https://example.jp/gummy.jpg' }
      },
      {
        title: '関係ないページ',
        url: 'https://example.jp/other',
        description: 'JANの記載なし'
      }
    ]
  }
};

test('parses brave results into a product hit', () => {
  const hits = parseBraveResults(braveJson, '4902777238333');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '明治 果汁グミゴールドキウイ 47g');
  assert.equal(hits[0].price, 149);
  assert.equal(hits[0].imageUrl, 'https://example.jp/gummy.jpg');
});

test('brave identifies a product from an exact JAN page even without a price', () => {
  const hits = parseBraveResults({
    web: {
      results: [
        {
          title: '「やきうどん弁当 利尻昆布だし醤油味 」「やきそば弁当 森町名物いかめし味」新発売のお知らせ | 東洋水産株式会社',
          url: 'https://www.maruchan.co.jp/news_topics/entry/2024/08/post_20210912.html',
          description: 'JANコード · 4901990378888 · 4901990378901'
        },
        {
          title: 'マルちゃん 焼うどん弁当利尻昆布だし醤油 112g（東洋水産）の口コミ・レビュー・評判 | ものログ',
          url: 'https://monolog.r-n-i.jp/item/4901990378888',
          description: '最安￥85〜最高￥208'
        },
        {
          title: 'やきうどん弁当 利尻昆布だし醤油味 | 商品情報 - 東洋水産株式会社',
          url: 'https://www.maruchan.co.jp/products/search/yakiudonbento_rishirikonbu.html',
          description: '発売日: 2024年09月09日 · JANコード: 4901990378888 · 販売エリア: 北海道'
        }
      ]
    }
  }, '4901990378888');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, 'やきうどん弁当 利尻昆布だし醤油味');
  assert.equal(hits[0].brand, '東洋水産株式会社');
  assert.equal(hits[0].price, null);
});

test('brave prefers a japanese exact-match title over the english amazon page', () => {
  const hits = parseBraveResults({
    web: {
      results: [
        {
          title: 'Amazon.co.jp: Costco Momohime Plum Wine with Plenty of Peaches 0.6 gal (2 L) : Food, Beverages & Alcohol',
          url: 'https://www.amazon.co.jp/-/en/Costco-Momohime-Plum-Plenty-Peaches/dp/B0CXT58TXT',
          description: 'Manufacturer Part Number: 4904046078015'
        },
        {
          title: 'コストコ 【 】桃姫 とろこく桃たっぷり梅酒 2L : イーコストヤフーショップ - 通販 - Yahoo!ショッピング',
          url: 'https://store.shopping.yahoo.co.jp/e-cost/co48473.html',
          description: '商品情報: JAN/ISBNコード: 4904046078015'
        }
      ]
    }
  }, '4904046078015');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '桃姫 とろこく桃たっぷり梅酒 2L');
});

test('aeon hokkaido detail page gives name, tax-included price and photo', () => {
  const html = `
    <link rel="canonical" href="https://ec.aeon-hokkaido.jp/rakutaku/item/detail.aspx?tcd=6336&amp;no=4901990378888" />
    <img id="js_detailPhoto" src="https://stprodaeonblob.blob.core.windows.net/rakutaku-item/ItemImage/4901990378888.jpg" />
    <span id="ContentPlaceHolder1_LblItem">東洋水産　マルちゃん　やきうどん弁当　利尻昆布だし醤油味　１１２ｇ</span>
    <span id="ContentPlaceHolder1_LblBaika">159</span><span id="ContentPlaceHolder1_LblBaikaDec" class="decimal">.84</span>円`;
  const hits = parseAeonHokkaidoHtml(html, '4901990378888', 'https://example.jp/item');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '東洋水産 マルちゃん やきうどん弁当 利尻昆布だし醤油味 １１２ｇ');
  assert.equal(hits[0].price, 160);
  assert.match(hits[0].imageUrl, /4901990378888\.jpg$/);
  assert.deepEqual(parseAeonHokkaidoHtml('<html>店舗トップ</html>', '4901990378888', 'https://example.jp/'), []);
});

test('all sources are queried in parallel and brave wins when yahoo and rakuten miss', async () => {
  const called = [];
  const result = await lookupJan('4902777238333', {
    yahooAppId: 'y',
    rakutenAppId: 'r',
    braveToken: 'b',
    fetchTextFn: async (url) => {
      if (url.includes('aeon-hokkaido')) { called.push('aeon'); return '<html>店舗トップ</html>'; }
      throw new Error('unexpected url ' + url);
    },
    fetchJsonFn: async (url) => {
      if (url.includes('yahooapis')) { called.push('yahoo'); return { hits: [] }; }
      if (url.includes('rakuten')) { called.push('rakuten'); return { Items: [] }; }
      if (url.includes('brave')) { called.push('brave'); return braveJson; }
      if (url.includes('openfoodfacts') || url.includes('openproductsfacts') || url.includes('openbeautyfacts')) { called.push('off'); return { status: 0 }; }
      throw new Error('unexpected url ' + url);
    }
  });
  assert.deepEqual(new Set(called), new Set(['yahoo', 'rakuten', 'aeon', 'brave', 'off']));
  assert.equal(result.source, 'Brave検索');
  assert.match(result.name, /果汁グミ/);
});

test('maker is not guessed from the name when the source has no brand', async () => {
  const { buildResult, guessMakerFromName } = await import('../src/janLookup.js');
  assert.equal(guessMakerFromName('明治 果汁グミゴールドキウイ 47g'), '明治');
  assert.equal(guessMakerFromName('果汁グミ'), '');
  assert.equal(guessMakerFromName('47g グミ'), '');
  const result = buildResult('4902777238333', [{
    name: '明治 果汁グミゴールドキウイ 47g', price: 158, brand: '', productBrand: '', imageUrl: '', url: ''
  }], 'Brave検索');
  assert.equal(result.maker, '不明');
});

test('open food facts is the final fallback and fills the maker', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const result = await lookupJan('4902777238333', {
    fetchJsonFn: async (url) => {
      if (url.includes('openfoodfacts')) {
        return { status: 1, product: { product_name_ja: '果汁グミ ゴールドキウイ', brands: 'Meiji', image_front_url: 'https://example.jp/x.jpg' } };
      }
      throw new Error('no key configured sources must not be called: ' + url);
    }
  });
  assert.equal(result.source, 'Open Food Facts');
  assert.equal(result.maker, 'Meiji');
});

test('source lookups overlap in time instead of running sequentially', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const started = Date.now();
  const result = await lookupJan('4902777238333', {
    braveToken: 'b',
    fetchJsonFn: async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (url.includes('brave')) return { web: { results: [] } };
      if (url.includes('openfoodfacts')) {
        return { status: 1, product: { product_name_ja: '果汁グミ ゴールドキウイ', brands: 'Meiji' } };
      }
      throw new Error('unexpected url ' + url);
    }
  });
  const elapsed = Date.now() - started;
  assert.equal(result.source, 'Open Food Facts');
  assert.ok(elapsed < 200, 'expected parallel execution, took ' + elapsed + 'ms');
});

test('a brave quota failure trips the breaker and never sinks other sources', async () => {
  const { lookupJan, braveCooldownRemainingMs } = await import('../src/janLookup.js');
  let braveCalls = 0;
  const fetchJsonFn = async (url) => {
    if (url.includes('brave')) { braveCalls += 1; throw new Error('HTTP 429 for api.search.brave.com'); }
    if (url.includes('yahooapis')) {
      const jan = new URL(url).searchParams.get('jan_code');
      return { hits: [{ name: 'ポカリスエット 500ml', price: 158, janCode: jan, brand: { name: '大塚製薬' } }] };
    }
    return { status: 0 };
  };
  const first = await lookupJan('4987035348702', { yahooAppId: 'y', braveToken: 'b', fetchJsonFn });
  assert.equal(first.source, 'Yahoo!ショッピング');
  assert.equal(braveCalls, 1);
  assert.ok(braveCooldownRemainingMs() > 0);
  const second = await lookupJan('4901234567890', { yahooAppId: 'y', braveToken: 'b', fetchJsonFn });
  assert.equal(second.source, 'Yahoo!ショッピング');
  assert.equal(braveCalls, 1, 'brave must stay silent while cooling down');
});
