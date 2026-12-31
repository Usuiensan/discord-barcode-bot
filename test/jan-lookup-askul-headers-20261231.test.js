import assert from 'node:assert/strict';
import test from 'node:test';
import {
  askulCookieHeader,
  browserNavigationHeaders,
  fetchAskulJan,
  noteAskulResponseHeaders,
  resetAskulCookiesForTests,
  resetRetailCooldownForTests
} from '../src/janLookup.js';

// 2026-12-31: Askul 403s the bot even from CT100 on the home line where a
// PC browser opens it fine, so the request shape is what is flagged.
test('browser navigation headers look like a current Chrome navigation', () => {
  const search = browserNavigationHeaders();
  assert.match(search['User-Agent'], /Chrome\/159\.0\.0\.0/);
  assert.match(search.Accept, /^text\/html,application\/xhtml\+xml/);
  assert.equal(search['Sec-Fetch-Dest'], 'document');
  assert.equal(search['Sec-Fetch-Mode'], 'navigate');
  assert.equal(search['Sec-Fetch-Site'], 'none');
  assert.equal(search['Sec-Fetch-User'], '?1');
  assert.match(search['Sec-CH-UA'], /"Google Chrome";v="159"/);
  assert.equal(search.Referer, undefined);
  assert.equal(search.Cookie, undefined);

  const product = browserNavigationHeaders({
    referer: 'https://www.askul.co.jp/ksearch/?searchWord=4582465653138',
    cookie: 'session=abc'
  });
  assert.equal(product['Sec-Fetch-Site'], 'same-origin');
  assert.match(product.Referer, /ksearch/);
  assert.equal(product.Cookie, 'session=abc');
});

test('askul session cookies are kept and sent like a returning browser', () => {
  resetAskulCookiesForTests();
  noteAskulResponseHeaders({
    getSetCookie: () => ['_abck=xyz~-1~; Path=/; Secure', 'session=abc; HttpOnly']
  });
  assert.equal(askulCookieHeader(), '_abck=xyz~-1~; session=abc');
  noteAskulResponseHeaders({ getSetCookie: () => ['session=def; Path=/'] });
  assert.equal(askulCookieHeader(), '_abck=xyz~-1~; session=def');
  resetAskulCookiesForTests();
  assert.equal(askulCookieHeader(), null);
});

test('askul stops at the first priced candidate instead of fetching all five', async () => {
  resetRetailCooldownForTests();
  resetAskulCookiesForTests();
  const seen = [];
  const hits = await fetchAskulJan('4582465653138', async (url, headers) => {
    seen.push([url, headers]);
    if (url.includes('/ksearch/')) {
      return '<script>{"itemIdList":["2926749","1111111","2222222"]}</script>';
    }
    return '<html><head><title>リップルカップ ブラック 12オンス 1袋（40個入） - アスクル</title></head>' +
      '<body><p>販売単位 1袋（40個入） 価格 ￥782（税込）</p>' +
      '<p>メーカー：ファーストレイト ／JANコード：4582465653138</p></body></html>';
  });
  assert.equal(hits[0].price, 782);
  assert.equal(seen.length, 2, 'search + first product only');
  assert.equal(seen[0][1]['Sec-Fetch-Site'], 'none');
  assert.equal(seen[1][1]['Sec-Fetch-Site'], 'same-origin');
  assert.match(seen[1][1].Referer, /ksearch/);
});
