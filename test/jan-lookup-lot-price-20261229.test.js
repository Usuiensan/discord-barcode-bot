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

// 2026-12-29 audit: other count notations had the same hole. These were
// treated as bare singles (lot total shown as the single price, and
// contaminating the single median when a single listing existed).
test('lot notations beyond xN袋/セット are labelled with a per-unit price', () => {
  const lots = [
    ['商品 12個組', 12, '個'], ['商品 12点セット', 12, '点'],
    ['商品 12枚セット', 12, '枚'], ['商品 12包セット', 12, '包'],
    ['商品 12巻セット', 12, '巻'], ['商品 12冊セット', 12, '冊'],
    ['商品 選べる12個', 12, '個'], ['商品 よりどり3個', 3, '個'],
    ['商品 2セット', 2, 'セット'], ['商品 お得な3パック', 3, 'パック'],
    ['商品 3パックセット', 3, 'パック'], ['商品 ×5パック', 5, 'パック'],
    ['商品 1ダース', 12, '個'], ['商品 半ダース', 6, '個'],
    ['商品 ×２袋', 2, '袋'], ['商品 ２個セット', 2, '個'],
    ['商品 二個セット', 2, '個'], ['商品 十二袋セット', 12, '袋'],
    ['商品 2つセット', 2, 'つ'], ['商品 Pack of 12', 12, '個'],
    ['商品 12-pack', 12, '個'], ['商品 case of 12', 12, '個'],
    ['商品 入数:12', 12, '個'], ['商品 12入ケース', 12, '個'],
    ['商品 1ケース(12入)', 12, '個'], ['商品 ×12', 12, '個'],
    ['商品 業務用 12本', 12, '本'], ['商品 12本/箱', 12, '本']
  ];
  for (const [name, count, unit] of lots) {
    const summary = summarizePrices([{ name, price: count * 400 }]);
    assert.equal(summary.singleOnly, false, name);
    assert.equal(summary.packCount, count, name);
    assert.equal(summary.packUnit, unit, name);
    assert.equal(summary.unitPrice, 400, name);
    assert.equal(singleUnitPrice(summary), 400, name);
    assert.match(priceText({ price: summary, source: 'Yahoo' }), /ケース/, name);
  }
  // A lot listing must not contaminate the single median.
  const mixed = summarizePrices([
    { name: '商品', price: 450 },
    { name: '商品 12個組', price: 5000 },
    { name: '商品 2セット', price: 900 }
  ]);
  assert.equal(mixed.median, 450);
  assert.equal(mixed.singleOnly, true);
});

test('contents counts are not divided into a fake per-unit price', () => {
  // Small sachets inside one bag, purchase conditions, phone cases and
  // content quantities are singles / contents packs, not lots.
  for (const name of [
    '京の番茶 5g×32袋', '京の番茶 5g×32P', '商品 24本以上で送料無料',
    '商品 12本から送料無料', 'iPhone スマホケース クリア',
    '冷凍餃子 14個', 'バファリンA 40錠', '胃薬 30包'
  ]) {
    const summary = summarizePrices([{ name, price: 450 }]);
    assert.equal(summary.singleOnly, true, name);
    assert.equal(singleUnitPrice(summary), 450, name);
  }
  const sheets = summarizePrices([{ name: '商品 100枚入', price: 800 }]);
  assert.equal(sheets.unitPrice, null);
  assert.equal(singleUnitPrice(sheets), 800);
  assert.match(priceText({ price: sheets, source: 'Yahoo' }), /100枚入/);
});

test('multiplication counts the lot side, not the contents', () => {
  const cases = [
    ['京の番茶 32パック ×12袋', 10282, 12, '袋', 857],
    ['コーヒー 10本入 ×6箱', 4800, 6, '箱', 800],
    ['商品 6個入×4箱', 4000, 4, '箱', 1000],
    ['商品 5食×4袋', 3200, 4, '袋', 800],
    ['ティッシュ 200組×5箱', 600, 5, '箱', 120],
    ['商品 30錠×3箱', 3000, 3, '箱', 1000],
    ['商品 12袋×2箱', 10000, 24, '袋', 417],
    ['商品 6本セット×2', 3000, 12, '本', 250],
    ['水 500ml×24本入', 2000, 24, '本', 83]
  ];
  for (const [name, price, count, unit, unitPrice] of cases) {
    const summary = summarizePrices([{ name, price }]);
    assert.equal(summary.packCount, count, name);
    assert.equal(summary.packUnit, unit, name);
    assert.equal(summary.unitPrice, unitPrice, name);
  }
});

test('a lot with unknown count never feeds its total as the unit price', () => {
  for (const summary of [
    summarizePrices([{ name: '商品 1ケース まとめ買い', price: 5000 }]),
    summarizeIntegratedPrices([{ name: '商品 ケース販売', price: 5000 }], { source: 'Yahoo' })
  ]) {
    assert.equal(summary.lotUnknown, true);
    assert.equal(singleUnitPrice(summary), null);
    assert.match(priceText({ price: summary, source: 'Yahoo' }), /ケース販売/);
  }
});
