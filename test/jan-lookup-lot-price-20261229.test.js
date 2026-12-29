import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isLotSaleName,
  priceText,
  singleUnitPrice,
  summarizeIntegratedPrices,
  summarizePrices
} from '../src/janLookup.js';

// 2026-12-29: JAN 4901046963037 (宇治の露 京の番茶ティーバッグ 5g×32)
// showed 約10,282円 as if it were the single price. Every listing found
// was a 12-bag case (×12袋(1ケース) 10,282円; the single bag sells for
// roughly 430-1,130円), but the per-unit figure and the case label were
// only produced for packs of 24+, so a 12-bag lot total printed bare.
test('12-bag case-only result is labelled as a case with a per-bag price', () => {
  const hits = [1, 2, 3].map(() => ({
    name: '宇治の露製茶 京の番茶 ティーバッグ 32P ×12袋(1ケース) 送料無料',
    price: 10282
  }));
  for (const summary of [
    summarizePrices(hits),
    summarizeIntegratedPrices(hits, { source: 'Yahoo!ショッピング' })
  ]) {
    assert.equal(summary.singleOnly, false);
    assert.equal(summary.packCount, 12);
    assert.equal(summary.median, 10282);
    assert.equal(summary.unitPrice, 857);
    assert.equal(singleUnitPrice(summary), 857);
  }
  const text = priceText({
    price: summarizeIntegratedPrices(hits, { source: 'Yahoo!ショッピング' }),
    source: 'Yahoo!ショッピング'
  });
  assert.match(text, /12袋ケース3件の中央値（1袋あたり約857円）/);
});

test('explicit lots of any size below 24 get a per-unit price and label', () => {
  for (const count of [2, 3, 6, 7, 12, 23]) {
    const summary = summarizePrices([
      { name: `テスト商品 ×${count}袋(1ケース)`, price: count * 800 }
    ]);
    assert.equal(summary.unitPrice, 800, `pack ${count}`);
    assert.match(
      priceText({ price: summary, source: 'Yahoo' }),
      new RegExp(`${count}袋ケース1件の中央値（1袋あたり約800円）`)
    );
  }
  // Set form and pack-multiplier form are lots too.
  assert.equal(isLotSaleName('テスト商品 12袋セット'), true);
  assert.equal(isLotSaleName('サッポロクラシック 350ml 6缶パック×4'), true);
  assert.equal(isLotSaleName('冷凍パスタ 272g×7個'), true);
});

test('contents packs keep their pack total and are labelled as a pack', () => {
  assert.equal(isLotSaleName('スティックコーヒー 10本入'), false);
  assert.equal(isLotSaleName('サッポロクラシック 350ml 6缶パック'), false);
  const stick = summarizePrices([
    { name: 'スティックコーヒー 10本入', price: 800 },
    { name: 'スティックコーヒー 10本入', price: 900 }
  ]);
  assert.equal(stick.median, 850);
  assert.equal(stick.unitPrice, null);
  assert.equal(singleUnitPrice(stick), 850);
  assert.match(priceText({ price: stick, source: 'Yahoo' }), /10本入2件の中央値/);

  const beer = summarizePrices([
    { name: 'サッポロクラシック 350ml 6缶パック', price: 1091 },
    { name: 'サッポロクラシック 350ml×24缶 1ケース', price: 4364 }
  ]);
  assert.equal(beer.median, 1091);
  assert.equal(singleUnitPrice(beer), 1091);
});

test('used lot totals and count-less case sales are labelled too', () => {
  const used = summarizePrices([
    { name: '京の番茶 32P ×12袋(1ケース)', price: 10282 }
  ]);
  assert.match(
    priceText({ price: null, usedPrice: used, source: 'Yahoo' }),
    /中古：約10,282円.*12袋ケース（1袋あたり約857円）/
  );
  const noCount = summarizePrices([
    { name: 'テスト商品 1ケース まとめ買い', price: 5000 }
  ]);
  assert.equal(noCount.packCount, 1);
  assert.match(priceText({ price: noCount, source: 'Yahoo' }), /ケース販売1件の中央値/);
});
