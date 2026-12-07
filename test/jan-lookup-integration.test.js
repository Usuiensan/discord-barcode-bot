import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractPageTaxInfo,
  formatJanReply,
  infer100YenShopTaxInfo,
  inferTaxRateFromPair,
  lookupJan,
  mergeSourceResults,
  priceText,
  summarizeIntegratedPrices
} from '../src/janLookup.js';

test('inferTaxRateFromPair distinguishes 8% and 10% unambiguously', () => {
  assert.equal(inferTaxRateFromPair(100, 108), 8);
  assert.equal(inferTaxRateFromPair(100, 110), 10);
  assert.equal(inferTaxRateFromPair(148, 160), 8);
  assert.equal(inferTaxRateFromPair(148, 163), 10);
  assert.equal(inferTaxRateFromPair(100, 150), null);
});

test('infer100YenShopTaxInfo detects 8% vs 10% from 100-yen shop totals', () => {
  assert.deepEqual(infer100YenShopTaxInfo(108), { taxRate: 8, priceExclTax: 100 });
  assert.deepEqual(infer100YenShopTaxInfo(110), { taxRate: 10, priceExclTax: 100 });
  assert.deepEqual(infer100YenShopTaxInfo(216), { taxRate: 8, priceExclTax: 200 });
  assert.deepEqual(infer100YenShopTaxInfo(220), { taxRate: 10, priceExclTax: 200 });
  assert.deepEqual(infer100YenShopTaxInfo(149), { taxRate: null, priceExclTax: null });
});

test('extractPageTaxInfo reads tax-excluded/included pairs and explicit labels', () => {
  const html8 = '<div>本体価格 148円（税込 160円）</div>';
  assert.deepEqual(extractPageTaxInfo(html8, 160), { taxRate: 8, priceExclTax: 148 });
  const html10 = '<div>税抜価格：300円 税込価格：330円</div>';
  assert.deepEqual(extractPageTaxInfo(html10, 330), { taxRate: 10, priceExclTax: 300 });
  const htmlUnknown = '<div>価格 198円（税込）</div>';
  assert.deepEqual(extractPageTaxInfo(htmlUnknown, 198), { taxRate: null, priceExclTax: null });
});

test('summarizeIntegratedPrices drops outliers and rounds multi-price clusters to 10 yen', () => {
  const summary = summarizeIntegratedPrices([
    { name: 'お茶 500ml', price: 138, priceExclTax: 128, taxRate: 8 },
    { name: 'お茶 500ml', price: 148, priceExclTax: 137, taxRate: 8 },
    { name: 'お茶 500ml', price: 158, priceExclTax: 146, taxRate: 8 },
    { name: 'お茶 500ml', price: 980 } // outlier
  ], { source: '実店舗（イオン・西友・サンドラッグ）' });
  assert.equal(summary.count, 3);
  assert.equal(summary.median, 150);
  assert.equal(summary.rounded, true);
  assert.equal(summary.taxRate, 8);
  assert.equal(summary.priceExclTax, 140);
});

test('single 100-yen shop price keeps exact 108/110 yen and displays both excl and incl tax', () => {
  const result = mergeSourceResults('4959512504970', [
    {
      source: 'キャンドゥ',
      group: 'retail',
      hits: [{ name: 'カットガーゼS 10P', price: 110, priceExclTax: 100, taxRate: 10, brand: 'Can★Do', imageUrl: 'https://example.jp/a.jpg', url: 'https://ec.cando-web.co.jp/item/4959512504970' }]
    }
  ]);
  assert.equal(result.price.median, 110);
  assert.equal(result.price.priceExclTax, 100);
  assert.equal(result.price.taxRate, 10);
  assert.match(priceText(result), /税抜100円 \/ 税込110円（税10%）/);
});

test('reference price combines brick-and-mortar retail and online mall', () => {
  const result = mergeSourceResults('4902777238333', [
    {
      source: 'イオンネットスーパー',
      group: 'retail',
      hits: [{ name: '明治 果汁グミ ぶどう 54g', price: 148, priceExclTax: 137, taxRate: 8, brand: '', imageUrl: 'https://example.jp/aeon.jpg', url: 'https://shop.aeon.com/item' }]
    },
    {
      source: 'Yahoo!ショッピング',
      group: 'mall',
      hits: [
        { name: '【送料無料】明治 果汁グミ ぶどう 54g×10袋 ケース販売', price: 1980, brand: '明治', imageUrl: 'https://example.jp/y.jpg', url: 'https://yahoo.example/1' },
        { name: '明治 果汁グミ ぶどう 54g', price: 220, brand: '明治', imageUrl: 'https://example.jp/y2.jpg', url: 'https://yahoo.example/2' }
      ]
    }
  ]);
  assert.equal(result.source, 'イオンネットスーパー');
  assert.equal(result.name, '明治 果汁グミ ぶどう 54g');
  assert.equal(result.maker, '明治');
  assert.equal(result.price.median, 180);
  assert.equal(result.price.taxRate, 8);
  assert.equal(result.price.source, '実店舗＋ネット（イオンネットスーパー・Yahoo!ショッピング）');
});

test('used mall listing misregistered brand never pollutes Meta Quest 2 result', async () => {
  const jan = '0815820022695';
  const result = await lookupJan(jan, {
    yahooAppId: 'y',
    upcItemDbMinIntervalMs: 0,
    fetchJsonFn: async (url) => {
      if (url.includes('yahooapis')) {
        return {
          hits: [
            { name: '【中古】Meta Quest 2 128GB ライトグレー', price: 22000, condition: 'used', janCode: jan, brand: { name: 'FUJIFILM' } },
            { name: 'Meta Quest 2 128GB', price: 24000, condition: 'used', janCode: jan, brand: { name: 'FUJIFILM' } }
          ]
        };
      }
      if (url.includes('upcitemdb')) {
        return {
          code: 'OK',
          items: [{
            ean: jan,
            upc: jan.slice(1),
            title: 'Meta Quest 2 — Advanced All-In-One Virtual Reality Headset — 128 GB',
            brand: 'Meta',
            images: ['https://example.com/quest2.jpg']
          }]
        };
      }
      return { status: 0 };
    }
  });
  assert.equal(result.maker, 'Meta');
  assert.equal(result.source, 'UPCitemdb');
  assert.equal(result.price, null);
  assert.equal(result.usedPrice.median, 23000);
  assert.equal(result.usedPrice.taxRate, null);
  const text = priceText(result);
  assert.match(text, /新品：不明（価格情報なし）/);
  assert.match(text, /中古：約23,000円（税込・参考）/);
});

test('PMDA official name and genericName are preserved while retail supplies price and 10% tax', () => {
  const result = mergeSourceResults('4987035000013', [
    {
      source: 'PMDA医薬品情報',
      group: 'official',
      hits: [{ name: 'テスト医薬品錠', genericName: 'テスト成分', price: NaN, brand: '', imageUrl: '', url: 'https://www.pmda.go.jp/1' }]
    },
    {
      source: 'サンドラッグ',
      group: 'retail',
      hits: [{ name: '【第2類医薬品】テスト医薬品錠 40錠', price: 1100, brand: 'テスト製薬', imageUrl: 'https://example.jp/drug.jpg', url: 'https://sundrug-online.com/products/4987035000013' }]
    }
  ]);
  assert.equal(result.source, 'PMDA医薬品情報');
  assert.equal(result.name, 'テスト医薬品錠');
  assert.equal(result.genericName, 'テスト成分');
  assert.equal(result.maker, 'テスト製薬');
  assert.equal(result.price.median, 1100);
  assert.equal(result.price.taxRate, 10);
  assert.equal(result.price.priceExclTax, 1000);
  assert.equal(result.price.source, 'サンドラッグ');
  assert.equal(result.imageUrl, 'https://example.jp/drug.jpg');
});

test('ISBN openBD resolves both excl and incl 10% list price', async () => {
  const isbn = '9784000000000';
  const result = await lookupJan(isbn, {
    fetchJsonFn: async (url) => {
      if (url.includes('openbd')) {
        return [{
          summary: { title: 'テスト書籍', publisher: 'テスト出版', author: '著者', cover: 'https://example.jp/book.jpg' },
          onix: { ProductSupply: { SupplyDetail: { Price: [{ PriceAmount: '1500' }] } } }
        }];
      }
      throw new Error('unexpected url: ' + url);
    }
  });
  assert.equal(result.source, 'openBD（書誌情報）');
  assert.equal(result.maker, 'テスト出版');
  assert.equal(result.price.priceExclTax, 1500);
  assert.equal(result.price.median, 1650);
  assert.equal(result.price.taxRate, 10);
  const reply = formatJanReply(result);
  assert.match(reply, /税抜1,500円 \/ 税込1,650円（税10%）/);
});

test('new and used mall prices are kept separate without guessing tax rate', () => {
  const result = mergeSourceResults('4900000000000', [
    {
      source: 'Yahoo!ショッピング',
      group: 'mall',
      hits: [
        { name: 'テスト機器 本体', price: 39800, brand: 'TestMaker', isUsed: false },
        { name: 'テスト機器 本体 新品', price: 40200, brand: 'TestMaker', isUsed: false },
        { name: '【中古】テスト機器 本体', price: 21800, brand: 'FUJIFILM', isUsed: true },
        { name: '中古 テスト機器 本体', price: 22200, brand: 'FUJIFILM', isUsed: true }
      ]
    }
  ]);
  assert.equal(result.maker, 'TestMaker');
  assert.equal(result.price.median, 40000);
  assert.equal(result.price.taxRate, null);
  assert.equal(result.price.priceExclTax, null);
  assert.equal(result.usedPrice.median, 22000);
  assert.equal(result.usedPrice.taxRate, null);
  const text = priceText(result);
  assert.match(text, /約40,000円（税込・参考）/);
  assert.match(text, /中古：約22,000円（税込・参考）/);
});
