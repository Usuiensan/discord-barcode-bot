import assert from 'node:assert/strict';
import test from 'node:test';
import {
extractPageUnitPrice,
extractSnippetPrice,
hasEstimatedInstorePrice,
isIdentifiedResult,
lookupJan,
lookupReactionEmoji,
mergeSourceResults,
parseAskulProductHtml,
parseAskulSearchHtml,
parseMonotaroProductHtml,
parseMonotaroSearchHtml,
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
// Decimal per-piece amounts are not yen prices: never 19, 20, or the 55 tail.
assert.equal(extractSnippetPrice('1個あたり ￥19.55 （税込）'), null);
assert.equal(extractSnippetPrice('価格 19.55円'), null);
assert.equal(extractSnippetPrice('￥782.00 （税込）'), 782);
assert.equal(extractPageUnitPrice(candoHtml, '4959512504970'), 110);
// Non-price amounts before the real price in a snippet are not the price.
assert.equal(extractSnippetPrice('送料550円 価格 782円（税込）'), 782);
assert.equal(extractSnippetPrice('500円OFFクーポン 782円'), 782);
assert.equal(extractSnippetPrice('希望小売価格 1,320円 販売価格 782円'), 782);
assert.equal(extractSnippetPrice('78円分ポイント還元 782円'), 782);
// A decimal per-piece amount does not block the real total after it.
assert.equal(extractSnippetPrice('1個あたり19.55円 1袋782円'), 782);
// List/reference prices are not adopted as the selling price on a page.
assert.equal(extractPageUnitPrice('<p>希望小売価格 1320円</p><p>1234567890123</p>', '1234567890123'), null);
assert.equal(extractPageUnitPrice('<p>希望小売価格 1320円 販売価格 782円</p><p>1234567890123</p>', '1234567890123'), 782);
// Decimal JSON prices are not truncated to whole yen.
assert.equal(parseOgProductHtml('<meta property="og:title" content="テスト商品"><script>{"price":19.55}</script><p>1234567890123</p>', '1234567890123', 'https://example.jp/')[0].price, null);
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
assert.equal(cache[jan].lookupVersion, 16);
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

test('askul pack sales unit keeps its price and explicit maker label', () => {
  const html = `<html><head><title>リップルカップ 12オンス用フタ 1袋（40個入）ファーストレイト - アスクル</title>
  <meta property="og:image" content="https://example.jp/lid.jpg"></head><body>
  <p>お申込番号：2926758 メーカー：ファーストレイト ／型番：FR-5315 ／JANコード：4582465653152</p>
  <p>販売単位：1袋（40個入） ￥334 （税込）</p></body></html>`;
  const hits = parseAskulProductHtml(html, '4582465653152', 'https://www.askul.co.jp/p/2926758/');
  assert.equal(hits[0].price, 334);
  assert.equal(hits[0].brand, 'ファーストレイト');
  // A different labelled JAN is a different product even if the searched
  // JAN appears elsewhere on the page.
  assert.deepEqual(parseAskulProductHtml(html + '<p>4582465653152</p>', '4901681400720', 'https://example.jp/'), []);
});

test('monotaro search links and product parsing require the JAN label', () => {
  const search = '<a href="/g/08343841/">a</a><a href="https://www.monotaro.com/p/5726/0747/">b</a><a href="/g/08343841/">dup</a>';
  assert.deepEqual(parseMonotaroSearchHtml(search), ['g/08343841/', 'p/5726/0747/']);
  const html = `<html><head><title>TLT-200/OWH エレキギター 1台 Photogenic 【通販モノタロウ】</title>
  <meta property="og:title" content="TLT-200/OWH エレキギター 1台 Photogenic 【通販モノタロウ】">
  <meta property="og:image" content="https://example.jp/guitar.jpg"></head><body>
  <p>3,500円(税別)以上で配送料無料</p>
  <p>・ブランド：Photogenic・カテゴリ：Electric Guitar ・JANコード：4550623012226 内容量 1台</p>
  <table><tr><td>76112115</td><td>TLT-200/OWH</td><td>オープン</td><td>￥ 19,980</td><td>￥ 21,978 (税込)</td></tr></table>
  </body></html>`;
  const hits = parseMonotaroProductHtml(html, '4550623012226', 'https://www.monotaro.com/g/08343841/');
  assert.equal(hits[0].name, 'TLT-200/OWH エレキギター 1台 Photogenic');
  assert.equal(hits[0].price, 21978);
  assert.equal(hits[0].priceExclTax, 19980);
  assert.equal(hits[0].taxRate, 10);
  assert.equal(hits[0].brand, 'Photogenic');
  assert.deepEqual(parseMonotaroProductHtml(html, '4582465653152', 'https://example.jp/'), []);
  // Several variant prices: the JAN row cannot be identified, so no price.
  const variants = html.replace('</table>', '<tr><td>2</td><td>X</td><td>￥ 1,000</td><td>￥ 1,100 (税込)</td></tr></table>');
  assert.equal(parseMonotaroProductHtml(variants, '4550623012226', 'https://example.jp/')[0].price, null);
});

test('askul and monotaro outrank yahoo for name and price', () => {
  const jan = '4582465653152';
  const result = mergeSourceResults(jan, [
    { source: 'Yahoo!ショッピング', group: 'mall', hits: [{ name: 'フタ 40個 ヤフー店', price: 500, brand: '', imageUrl: '', url: 'https://example.jp/yahoo' }] },
    { source: 'イオンネットスーパー', group: 'retail', hits: [{ name: 'フタ イオン', price: 400, brand: '', imageUrl: '', url: 'https://example.jp/aeon' }] },
    { source: 'アスクル', group: 'retail', hits: [{ name: 'リップルカップ 12オンス用フタ 1袋（40個入）ファーストレイト', price: 334, brand: 'ファーストレイト', imageUrl: 'https://example.jp/lid.jpg', url: 'https://www.askul.co.jp/p/2926758/' }] }
  ]);
  assert.equal(result.source, 'アスクル');
  assert.equal(result.price.median, 334);
  assert.equal(result.price.source, 'アスクル');
  assert.equal(result.maker, 'ファーストレイト');

  const monotaroOnly = mergeSourceResults(jan, [
    { source: 'Yahoo!ショッピング', group: 'mall', hits: [{ name: 'ギター ヤフー店', price: 25000, brand: '', imageUrl: '', url: 'https://example.jp/yahoo' }] },
    { source: 'モノタロウ', group: 'retail', hits: [{ name: 'TLT-200/OWH エレキギター 1台 Photogenic', price: 21978, priceExclTax: 19980, taxRate: 10, brand: 'Photogenic', imageUrl: '', url: 'https://www.monotaro.com/g/08343841/' }] }
  ]);
  assert.equal(monotaroOnly.source, 'モノタロウ');
  assert.equal(monotaroOnly.price.median, 21978);
  assert.equal(monotaroOnly.price.taxRate, 10);
});

test('askul pack price is the sales-unit total, not the per-piece amount', () => {
  // Real page shape (2026-12-26): per-piece ￥19.55 must not become 19円,
  // and 希望小売価格 must not win over the spec-table 価格.
  const html = `<html><head><title>リップルカップ ブラック 12オンス 1袋（40個入）ファーストレイト 紙コップ - アスクル</title>
  <script type="application/ld+json">{"@type":"Product","name":"リップルカップ ブラック 12オンス 1袋（40個入）ファーストレイト 紙コップ","offers":{"price":"782"}}</script>
  </head><body>
  <p>￥782 （税込） ／￥711（税抜き） 1個あたり ￥19.55 （税込） 希望小売価格 オープン価格</p>
  <p>販売単位：1袋（40個入） ￥19.55×40個 ￥782 （税込） ￥18.69×200個 ￥3,738 （税込）</p>
  <p>お申込番号：2926749 メーカー：ファーストレイト ／型番：FR-5313 ／JANコード：4582465653138</p>
  <p>販売単位 1袋（40個入） サイズ 12oz 価格 ￥782（税込） ／￥711（税抜き）</p>
  </body></html>`;
  const hits = parseAskulProductHtml(html, '4582465653138', 'https://www.askul.co.jp/p/2926749/');
  assert.equal(hits[0].price, 782);
  assert.equal(hits[0].brand, 'ファーストレイト');
  // Askul price outranks a Yahoo case-price listing for the same JAN.
  const result = mergeSourceResults('4582465653138', [
    { source: 'Yahoo!ショッピング', group: 'mall', hits: [{ name: 'リップルカップ ブラック 12オンス 1袋（40個入）', price: 7514, brand: '', imageUrl: '', url: 'https://example.jp/yahoo' }] },
    { source: 'アスクル', group: 'retail', hits }
  ]);
  assert.equal(result.price.median, 782);
  assert.equal(result.price.source, 'アスクル');
});

test('lookup reaction is ✅ only when every code was identified', () => {
  assert.equal(lookupReactionEmoji([true]), '✅');
  assert.equal(lookupReactionEmoji([true, true]), '✅');
  assert.equal(lookupReactionEmoji([false]), '❌');
  assert.equal(lookupReactionEmoji([true, false]), '❌');
  // Price unknown but product identified still counts as success.
  assert.equal(isIdentifiedResult({ name: '商品', price: null }), true);
  assert.equal(isIdentifiedResult(null), false);
  assert.equal(isIdentifiedResult({ name: '書誌情報で特定できませんでした', price: null }), false);
});

test('in-store codes with an estimable embedded price are not ❌', () => {
  // Fresh-food 26-digit label (real Valor sample): no product name, but
  // the embedded NON-PLU price 652 can be estimated (2026-12-27 request).
  assert.equal(hasEstimatedInstorePrice('28225625065271228231000007'), true);
  // NON-PLU 13-digit, with and without a valid price CD.
  assert.equal(hasEstimatedInstorePrice('0283125701780'), true);
  assert.equal(hasEstimatedInstorePrice('0400657302708'), true);
  // Markdown label on an in-store base: final price 118 is estimable.
  assert.equal(hasEstimatedInstorePrice('27100188016881208180200503'), true);
  // In-store code with no embedded price stays a failure.
  assert.equal(hasEstimatedInstorePrice('2900000000001'), false);
  // Discount labels on a normal JAN are not in-store price estimates,
  // even when a new price is embedded.
  assert.equal(hasEstimatedInstorePrice('490173783214780298'), false);
  assert.equal(hasEstimatedInstorePrice('274901737832147230991231'), false);
  // Normal JAN / standalone discount code: no in-store price.
  assert.equal(hasEstimatedInstorePrice('4582465653138'), false);
  assert.equal(hasEstimatedInstorePrice('99200040'), false);
});
