import assert from 'node:assert/strict';
import test from 'node:test';
import {
extractPageUnitPrice,
extractSnippetPrice,
lookupJan,
parseAskulProductHtml,
parseAskulSearchHtml,
parseBraveResults,
parseCanDoHtml,
parseOgProductHtml,
parseSevenElevenHtml,
parseFamimaFfHtml,
parseShopifyProductJson,
parseWattsSearchHtml
} from '../src/janLookup.js';

const candoHtml = `<html><head>
<meta property="og:title" content="カットガーゼＳ　１０Ｐ | Can★Doネットショップ">
<meta property="og:image" content="https://example.jp/gauze.jpg">
</head><body><h1>カットガーゼＳ　１０Ｐ</h1>
<p>1セット12個入（&yen;110 / 1個） &yen;1,320(税込)</p>
<p>送料 全国一律770円(税込)</p>
<table><tr><th>JANコード</th><td>4959512504970</td></tr></table>
</body></html>`;

test('set total is never adopted as the unit price', () => {
assert.equal(extractSnippetPrice('1セット12個入（&yen;110 / 1個） &yen;1,320(税込)'), 110);
assert.equal(extractSnippetPrice('1セット12個入 ¥1,320(税込)'), null);
assert.equal(extractPageUnitPrice(candoHtml, '4959512504970'), 110);
const hits = parseBraveResults({ web: { results: [{
title: 'カットガーゼＳ　１０Ｐ | Can★Do',
url: 'https://ec.cando-web.co.jp/item/4959512504970',
description: '4959512504970 1セット12個入 ¥1,320(税込)'
}]}}, '4959512504970');
assert.equal(hits[0].price, null);
});

test('cando detail page gives the per-item price', () => {
const hits = parseCanDoHtml(candoHtml, '4959512504970', 'https://ec.cando-web.co.jp/item/4959512504970');
assert.equal(hits.length, 1);
assert.equal(hits[0].name, 'カットガーゼＳ １０Ｐ');
assert.equal(hits[0].price, 110);
assert.equal(hits[0].imageUrl, 'https://example.jp/gauze.jpg');
assert.deepEqual(parseCanDoHtml(candoHtml, '4901234567890', 'https://example.jp/'), []);
});

test('shopify product json converts subunit prices and verifies JAN', () => {
const json = {
title: '２０２７年ダイアリー',
handle: '4550746012486',
vendor: 'DAISO',
body_html: '<p>JANコード：4550746012486</p>',
featured_image: '//example.jp/diary.jpg',
variants: [{ price: 77000, barcode: ''}]
};
const hits = parseShopifyProductJson(json, '4550746012486', 'https://jp.daisonet.com/products/4550746012486');
assert.equal(hits[0].price, 770);
assert.equal(hits[0].imageUrl, 'https://example.jp/diary.jpg');
assert.deepEqual(parseShopifyProductJson(json, '4901234567890', 'https://example.jp/'), []);
});

test('askul search links and sales-unit handling', () => {
const search = '<a href="/p/J830441/">single</a><a href="/p/E962802/">box</a><a href="/p/J830441/">dup</a>';
assert.deepEqual(parseAskulSearchHtml(search), ['J830441', 'E962802']);
const single = `<html><head><title>ゼブラ マイルドライナー - アスクル</title>
<meta property="og:image" content="https://example.jp/pen.jpg"></head><body>
<p>JANコード：4901681400720 販売単位：1本 価格 ￥77（税込）</p></body></html>`;
assert.equal(parseAskulProductHtml(single, '4901681400720', 'https://www.askul.co.jp/p/J830441/')[0].price, 77);
const box = `<html><head><title>ゼブラ マイルドライナー 1箱（10本入） - アスクル</title></head><body>
<p>JANコード：4901681400720 販売単位：1箱（10本入） 価格 ￥730（税込）</p></body></html>`;
assert.equal(parseAskulProductHtml(box, '4901681400720', 'https://www.askul.co.jp/p/E962802/')[0].price, null);
});

test('retail enrichment fills a price-null brave result and refreshes old cache', async () => {
const jan = '4959512504970';
const cache = { [jan]: { jan, name: 'カットガーゼＳ　１０Ｐ', shortName: 'カットガーゼＳ１０Ｐ', maker: '不明', price: null, source: 'Brave検索', url: 'https://ec.cando-web.co.jp/item/' + jan}};
const result = await lookupJan(jan, {
braveToken: 'b',
retailEnabled: true,
cache,
fetchJsonFn: async (url) => {
if (url.includes('brave')) return { web: { results: [{
title: 'カットガーゼＳ　１０Ｐ | Can★Do',
url: 'https://ec.cando-web.co.jp/item/' + jan,
description: jan
}]}};
return { status: 0};
},
fetchTextFn: async (url) => {
if (url.includes('cando-web')) return candoHtml;
if (url.includes('aeon-hokkaido')) return '<html>店舗トップ</html>';
throw new Error('HTTP 404 for test');
}
});
assert.equal(result.source, 'キャンドゥ');
assert.equal(result.price.median, 110);
assert.equal(cache[jan].price.median, 110);
assert.equal(cache[jan].lookupVersion, 11);
});

test('parseOgProductHtml rejects generic storefront/SPA shell titles like Rakuten Netsuper', () => {
  const seiyuShell = `<html><head>
    <title>楽天全国スーパー｜身近なスーパーがネットスーパーで便利に・おトクに｜楽天全国スーパー</title>
    <meta property="og:title" content="楽天全国スーパー｜身近なスーパーがネットスーパーで便利に・おトクに｜楽天全国スーパー">
    <meta property="og:url" content="https://netsuper.rakuten.co.jp/seiyu/item/4959512504970/">
    <meta property="og:image" content="https://netsuper.rakuten.co.jp/img/ogp.png">
  </head><body></body></html>`;
  assert.deepEqual(
    parseOgProductHtml(seiyuShell, '4959512504970', 'https://netsuper.rakuten.co.jp/seiyu/item/4959512504970/'),
    []
  );
});

test('askul set sales unit does not adopt the set total', () => {
  const html = `<html><head><title>カットガーゼS 10P 1セット(12個入) - アスクル</title></head><body>
    <p>JANコード：4959512504970 販売単位：1セット(12個入) 価格 ￥1,476（税込）</p></body></html>`;
  assert.equal(parseAskulProductHtml(html, '4959512504970', 'https://www.askul.co.jp/p/APP2206/')[0].price, null);
});

test('askul itemIdList and watts embedded search json are parsed', () => {
  assert.deepEqual(parseAskulSearchHtml('<script>TRYLION_SEARCH.Env.PAGE = {"itemIdList":["J830441"]}</script>'), ['J830441']);
  const html = `<script>searchResult.push({"title":"ネックウォーマー 黒 308468","handle":"51769","vendor":"ワッツオンライン","variants":[{"price":22000,"barcode":"4570190784463"}],"images":["//watts-online.jp/cdn/shop/files/x.jpg"]});</script>`;
  const hits = parseWattsSearchHtml(html, '4570190784463');
  assert.equal(hits[0].price, 220);
  assert.equal(hits[0].url, 'https://watts-online.jp/products/51769');
});

test('cainz labelled price without yen sign is extracted despite JSON-LD price 0', () => {
const html = `<html><head><script type="application/ld+json">{"@type":"Product","offers":{"price":0,"availability":"OutOfStock"}}</script></head>
<body><h1>ヴイメディカルドロップ オレンジ味 20粒 (販売終了)</h1>
<p>販売を終了しました</p><p>価格198円</p><p>※価格は店舗や掲載場所で異なる場合があります。</p>
<table><tr><th>商品コード</th><td>4987379903810</td></tr></table></body></html>`;
assert.equal(extractPageUnitPrice(html, '4987379903810'), 198);
});

test('og retail parser falls back to labelled price when structured price is 0', () => {
const html = `<html><head><meta property="og:title" content="ヴイメディカルドロップ オレンジ味 20粒 (販売終了)">
<meta property="og:image" content="https://example.jp/drop.jpg">
<script type="application/ld+json">{"@type":"Product","offers":{"price":0}}</script></head>
<body><p>価格198円</p><p>商品コード 4987379903810</p></body></html>`;
const hits = parseOgProductHtml(html, '4987379903810', 'https://www.cainz.com/g/4987379903810.html');
assert.equal(hits[0].price, 198);
});

test('seven-eleven and famima parsers accept labelled price variants', () => {
const sej = `<html><head><meta property="og:title" content="おにぎり | セブン-イレブン"></head>
<body><p>税込価格 149円</p></body></html>`;
assert.equal(parseSevenElevenHtml(sej, '042248', 'https://www.sej.co.jp/products/a/item/042248/')[0].price, 149);
const fm = `<html><head><meta property="og:title" content="おむすび | 商品情報"></head>
<body><p>売価 138円</p></body></html>`;
assert.equal(parseFamimaFfHtml(fm, '0410328', 'https://www.family.co.jp/goods/omusubi/0410328.html')[0].price, 138);
});
