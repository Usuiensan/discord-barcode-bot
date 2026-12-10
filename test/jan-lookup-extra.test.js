import assert from 'node:assert/strict';
import test from 'node:test';
import { buildResult, classifyJanCode, decodeInstoreCode, extractPackCount, formatJanReply, lookupJan, parseBraveResults, parseJanCode, parsePmdaHtml, parseYahooHits, summarizePrices } from '../src/janLookup.js';

test('extracts pack counts from case-sale names', () => {
  assert.equal(extractPackCount('大塚製薬 ポカリスエット 300ml ペットボトル 24本 1ケース'), 24);
  assert.equal(extractPackCount('ポカリスエット 300ml×24本'), 24);
  assert.equal(extractPackCount('ポカリスエット 500ml'), 1);
  assert.equal(extractPackCount('スティックコーヒー 10本入'), 10);
});

test('case-only results give a per-unit estimate for 24+ packs', () => {
  const summary = summarizePrices([
    { name: 'ポカリスエット 300ml 24本', price: 3126 },
    { name: 'ポカリスエット 300ml×24本', price: 3360 },
    { name: 'ポカリスエット 300ml (24本入)', price: 2680 }
  ]);
  assert.equal(summary.singleOnly, false);
  assert.equal(summary.packCount, 24);
  assert.equal(summary.median, 3126);
  assert.equal(summary.unitPrice, 130);
});

test('small pack products keep their pack price without unit conversion', () => {
  const summary = summarizePrices([
    { name: 'スティックコーヒー 10本入', price: 800 },
    { name: 'スティックコーヒー 10本入', price: 900 }
  ]);
  assert.equal(summary.median, 850);
  assert.equal(summary.unitPrice, null);
});

test('one single listing wins over lot listings for the retail price', () => {
  assert.equal(extractPackCount('日清もちっと生パスタ 明太子クリーム 272g×14個'), 14);
  assert.equal(extractPackCount('冷凍餃子 14個'), 1);
  const summary = summarizePrices([
    { name: '[冷凍] 日清もちっと生パスタ 明太子クリーム 272g×14個', price: 5063 },
    { name: '[冷凍] 日清もちっと生パスタ 明太子クリーム 272g×7個', price: 3146 },
    { name: '[冷凍] 日清もちっと生パスタ 明太子クリーム 272g', price: 371 }
  ]);
  assert.deepEqual(summary, {
    median: 371,
    min: 371,
    max: 371,
    count: 1,
    singleOnly: true,
    packCount: 1,
    packUnit: '本',
    unitPrice: null
  });
});

test('case-only results use the smallest lot size instead of mixing lots', () => {
  const summary = summarizePrices([
    { name: '冷凍パスタ 272g×14個', price: 4984 },
    { name: '冷凍パスタ 272g×14個', price: 5063 },
    { name: '冷凍パスタ 272g×14個', price: 6076 },
    { name: '冷凍パスタ 272g×7個', price: 3146 }
  ]);
  assert.equal(summary.median, 3146);
  assert.equal(summary.count, 1);
  assert.equal(summary.packCount, 7);
  assert.equal(summary.packUnit, '個');
});

test('a 6-can pack JAN keeps the 6-can price instead of the 24-can case price', () => {
  assert.equal(extractPackCount('サッポロクラシック 350ml 6缶パック×4'), 24);
  const summary = summarizePrices([
    { name: 'サッポロクラシック 350ml 6缶パック', price: 1091 },
    { name: 'サッポロクラシック 350ml×24缶 1ケース', price: 4364 },
    { name: 'サッポロクラシック 350ml 6缶パック×4＝24缶', price: 4500 },
    { name: 'サッポロクラシック 350ml 24缶ケース', price: 4200 }
  ]);
  assert.equal(summary.packCount, 6);
  assert.equal(summary.median, 1091);
  assert.equal(summary.count, 1);
  const sixBottles = summarizePrices([
    { name: '檸檬堂 350ml 缶 6本', price: 958 },
    { name: '檸檬堂 350ml 缶 1ケース(24本)', price: 3780 },
    { name: '檸檬堂 350ml×24本 1ケース', price: 3998 }
  ]);
  assert.equal(sixBottles.packCount, 6);
  assert.equal(sixBottles.median, 958);
});

test('maker comes from parentBrands, product brand is kept separate', () => {
  const hits = parseYahooHits({
    hits: [{
      name: '大塚製薬 ポカリスエット 300ml',
      price: 150,
      janCode: '4987035348702',
      brand: { name: 'ポカリスエット' },
      parentBrands: [{ name: 'ブランド' }, { name: '大塚製薬' }]
    }]
  }, '4987035348702');
  assert.equal(hits[0].brand, '大塚製薬');
  assert.equal(hits[0].productBrand, 'ポカリスエット');
});

test('reply for case-only JAN shows the case price first, then the unit price', () => {
  const result = buildResult('4987035348702', [
    { name: '大塚製薬 ポカリスエット 300ml ペットボトル 24本 1ケース', price: 3126, brand: '大塚製薬', productBrand: 'ポカリスエット' },
    { name: '大塚製薬 ポカリスエット 300ml×24本', price: 3360, brand: '大塚製薬', productBrand: 'ポカリスエット' },
    { name: '大塚製薬 ポカリスエット 300ml 24本', price: 2680, brand: '大塚製薬', productBrand: 'ポカリスエット' }
  ], 'Yahoo!ショッピング');
  const reply = formatJanReply(result);
  assert.match(reply, /ブランド：大塚製薬/);
  assert.ok(reply.indexOf('約3,126円') >= 0 && reply.indexOf('約3,126円') < reply.indexOf('1本あたり約130円'));
});

test('content quantities like tablets are not pack counts', () => {
  assert.equal(extractPackCount('バファリンA 40錠 指定2類医薬品'), 1);
  assert.equal(extractPackCount('正露丸 100粒'), 1);
  assert.equal(extractPackCount('胃薬 30包'), 1);
  const summary = summarizePrices([
    { name: 'バファリンA 40錠', price: 943 },
    { name: 'バファリンA 40錠 指定2類医薬品', price: 980 },
    { name: '【指定第2類医薬品】バファリンA 40錠', price: 900 }
  ]);
  assert.equal(summary.singleOnly, true);
  assert.equal(summary.median, 943);
});

test('24-digit discount code decodes date and embedded in-store price', () => {
  // Aeon Hokkaido label: "1206 3896715 2710018801688" = discount
  // date 12/06, type code 3896715 (20% off base price), original
  // in-store code for bread at 168 yen, discounted to 134 yen.
  const code = '120638967152710018801688';
  assert.deepEqual(parseJanCode(code), { jan: code, checkDigitOk: true });
  assert.equal(classifyJanCode(code).kind, '値引きコード（24桁）');
  assert.deepEqual(decodeInstoreCode(code), {
    isDiscountLabel: true,
    baseJan: '2710018801688',
    basePrice: 168,
    discountRate: 20,
    finalPrice: 134,
    discountDate: '12/06',
    discountTypeCode: '3896715'
  });
});

test('8-digit GTIN starting with 0 or 2 is an RCN', () => {
  for (const code of ['01234565', '21234563']) {
    const cls = classifyJanCode(code);
    assert.equal(cls.kind, 'RCN（制限流通番号・インストアコード）');
    assert.match(cls.detail, /Restricted Circulation Number/);
  }
  assert.equal(classifyJanCode('49012345').kind, '通常のJAN（8桁）');
});

test('prescription drug GTIN-14 resolves through PMDA', async () => {
  const code = '14987190500035';
  assert.deepEqual(parseJanCode(code), { jan: code, checkDigitOk: true });
  assert.deepEqual(parseJanCode('(01)' + code + '(17)270331(10)ABC123'), { jan: code, checkDigitOk: true });
  assert.equal(classifyJanCode(code).kind, 'GTIN-14（販売包装単位）');
  assert.equal(classifyJanCode('04987081753352').kind, 'GTIN-14（調剤包装単位）');
  const html = '<div class="medicine"><div class="title">アスパラ配合錠</div><div class="text"><span>一般名／成分名 :</span> <span>Ｌ－アスパラギン酸カリウム・Ｌ－アスパラギン酸マグネシウム</span></div></div>';
  const hits = parsePmdaHtml(html, code, 'https://example.invalid/');
  assert.equal(hits[0].name, 'アスパラ配合錠');
  assert.match(hits[0].genericName, /アスパラギン酸カリウム/);
  const result = await lookupJan(code, {
    pmdaEnabled: true,
    fetchTextFn: async (url) => {
      assert.match(url, /pmda\.go\.jp\/PmdaSearch\/rdSearch\/01\/14987190500035/);
      return html;
    }
  });
  assert.equal(result.name, 'アスパラ配合錠');
  assert.equal(result.source, 'PMDA医薬品情報');
  assert.match(result.genericName, /アスパラギン酸マグネシウム/);
});

test('GTIN-14 with the final digit dropped by a reader resolves through PMDA', async () => {
  const html = '<div class="medicine"><div class="title">アトモキセチン錠5mg「トーワ」</div><div class="text"><span>一般名／成分名 :</span> <span>アトモキセチン塩酸塩</span></div></div>';
  const result = await lookupJan('0498715514556', {
    pmdaEnabled: true,
    fetchTextFn: async (url) => {
      assert.match(url, /pmda\.go\.jp\/PmdaSearch\/rdSearch\/01\/04987155145564/);
      return html;
    }
  });
  assert.equal(result.name, 'アトモキセチン錠5mg「トーワ」');
  assert.equal(result.source, 'PMDA医薬品情報');
});

test('truncated drug GTIN-14 (01)0498731619118 restores to GTIN-14 even when 13-digit EAN CD accidentally passes', async () => {
  for (const input of ['(01)0498731619118', '（０１）０４９８７３１６１９１１８', '010498731619118', '0498731619118']) {
    const parsed = parseJanCode(input);
    assert.deepEqual(parsed, { jan: '04987316191188', checkDigitOk: true }, `failed for ${input}`);
    assert.equal(classifyJanCode(parsed.jan).kind, 'GTIN-14（調剤包装単位）');
    assert.equal(decodeInstoreCode(parsed.jan), null);
  }
  const html = '<div class="medicine"><div class="title">クロベタゾールプロピオン酸エステル軟膏0.05%「MYK」</div><div class="text"><span>一般名／成分名 :</span> <span>クロベタゾールプロピオン酸エステル</span></div></div>';
  const result = await lookupJan('0498731619118', {
    pmdaEnabled: true,
    fetchTextFn: async (url) => {
      assert.match(url, /pmda\.go\.jp\/PmdaSearch\/rdSearch\/01\/04987316191188/);
      return html;
    }
  });
  assert.equal(result.name, 'クロベタゾールプロピオン酸エステル軟膏0.05%「MYK」');
  assert.equal(result.source, 'PMDA医薬品情報');
});

test('scanner output 01+GTIN-14 without parentheses parses', () => {
  assert.deepEqual(parseJanCode('0104987497303202'), { jan: '04987497303202', checkDigitOk: true });
  assert.deepEqual(parseJanCode('01049874973032021727033110ABC'), { jan: '04987497303202', checkDigitOk: true });
  assert.deepEqual(parseJanCode('04987497303202'), { jan: '04987497303202', checkDigitOk: true });
  assert.deepEqual(parseJanCode('0498749730320217270331'), { jan: '04987497303202', checkDigitOk: true });
  assert.deepEqual(parseJanCode('0498749730320210ABC123'), { jan: '04987497303202', checkDigitOk: true });
});

test('foreign-language Brave title is not adopted for a Japanese JAN', () => {
  const json = { web: { results: [{
    title: 'DOUTOR COFFEE Őrölt Kávé filterben Csepegtetett ...',
    url: 'https://wholegoods.hu/bg/spd/4932707234944/DOUTOR-COFFEE',
    description: ''
  }] } };
  assert.deepEqual(parseBraveResults(json, '4932707234944'), []);
});

test('drug price index joins MEDIS HOT master with SSK price master', async () => {
  const { buildDrugPriceIndex, findDrugPrice, parseSskDrugMaster, drugPriceText } = await import('../src/drugPrice.js');
  const sskText = '"0","Y","622521601","26","ヘパリン類似物質外用泡状スプレー０．３％「ニットー」","20","x","33","1","ｇ","1","6.30","0","0","0","0","1","0","0","0","0","0","0","0","0","0","0","6","","20260401","99999999","3339950R1150","011777000","0","ヘパリン類似物質外用泡状スプレー０．３％「ニットー」","0","3339950R1ZZZ","【般】ヘパリン類似物質スプレー０．３％","2","0","0","0"';
  const medisText = '1252163010101,1252163,01,01,01,,3339950R1150,3339950R1150,622521601,,ヘパリン類似物質外用泡状スプレー０．３％「ニットー」,x,x,１ｇ,包装小,100,Ｇ,1000,Ｇ,外,日東メディック,日東メディック,1,20161130,14987497303285';
  const index = buildDrugPriceIndex(medisText, parseSskDrugMaster(sskText, new Date(2026, 11, 6)));
  const byGtin = findDrugPrice(index, { gtin: '14987497303285' });
  assert.equal(byGtin.price, 6.3);
  assert.equal(drugPriceText(byGtin), '薬価 6.3円／g');
  const byName = findDrugPrice(index, { gtin: '04987497303202', name: 'ヘパリン類似物質外用泡状スプレー0.3%「ニットー」' });
  assert.equal(byName.price, 6.3);
});

test('release-calendar Brave hit is not adopted as a product name', () => {
  const json = { web: { results: [{
    title: '楽器の発売日カレンダー2023年10月1日 ~ 2023年10月31日',
    url: 'https://matome-search.com/release-calendar/search?category=MusicalInstruments&ym=2023-10&d=1',
    description: '0840006677222'
  }] } };
  assert.deepEqual(parseBraveResults(json, '0840006677222'), []);
});

test('shop name first in a Brave title is not adopted as the product name', () => {
  const json = { web: { results: [{
    title: '楽天ビック | バンダイ｜BANDAI トリコ 菓子粉砕器 グルメスパイザー',
    url: 'https://biccamera.rakuten.co.jp/item/4543112673404',
    description: '3,980円'
  }] } };
  const hits = parseBraveResults(json, '4543112673404');
  assert.equal(hits[0].name, 'バンダイ BANDAI トリコ 菓子粉砕器 グルメスパイザー');
});

test('brand is decided by majority vote across hits', () => {
  const hits = [
    { name: 'Meta Quest 2 128GB', brand: 'FUJIFILM', price: 36139 },
    { name: 'Meta Quest 2 128GB ライトグレー', brand: 'Meta', price: 37000 },
    { name: 'Meta Quest 2 128GB', brand: 'Meta', price: 38000 }
  ];
  assert.equal(buildResult('0815820022695', hits, 'Yahoo!ショッピング').maker, 'Meta');
  const lone = [
    { name: 'Meta Quest 2 128GB ライトグレー', brand: '', price: 36139 },
    { name: 'Meta Quest 2 128GB', brand: 'FUJIFILM', price: 37000 },
    { name: 'Meta Quest 2 128GB', brand: '', price: 38000 },
    { name: 'Meta Quest 2 128GB', brand: '', price: 39000 },
    { name: 'Meta Quest 2 128GB', brand: '', price: 40000 }
  ];
  assert.equal(buildResult('0815820022695', lone, 'Yahoo!ショッピング').maker, '不明');
});

test('new and used prices are summarized separately', () => {
  const hits = [
    { name: 'Meta Quest 2 128GB', brand: '', price: 40000 },
    { name: 'Meta Quest 2 128GB', brand: '', price: 42000 },
    { name: '【中古】Meta Quest 2 128GB', brand: '', price: 20000 },
    { name: '中古 Meta Quest 2 128GB', brand: '', price: 22000 }
  ];
  const result = buildResult('0815820022695', hits, 'Yahoo!ショッピング');
  assert.equal(result.price.median, 41000);
  assert.equal(result.usedPrice.median, 21000);
});

test('general-product ITF-14 falls back to GTIN-13 lookup when PMDA misses', async () => {
  const urls = [];
  const result = await lookupJan('14902504100077', {
    pmdaEnabled: true,
    braveToken: 'test-token',
    fetchTextFn: async (url) => { urls.push(url); return '<html></html>'; },
    fetchJsonFn: async (url) => {
      urls.push(url);
      if (url.includes('api.search.brave.com') && url.includes('14902504100077')) return { web: { results: [{ title: '成吉思汗たれ', description: 'ITF 14902504100077 入数：6個', url: 'https://example.jp/item' }] } };
      if (url.includes('4902504100070')) return { status: 1, product: { product_name: '成吉思汗たれ 1.8L 6個', brands: 'ベル食品' } };
      return {};
    }
  });
  assert.ok(urls.some((u) => u.includes('4902504100070')));
  assert.equal(result.name, '成吉思汗たれ 1.8L 6個');
  assert.equal(result.jan, '14902504100077');
  assert.equal(result.casePack, '6個');
  assert.match(result.shortName, /（ケース・6個入）$/);
});

test('ITF with leading 0 is a case-sale JAN and goes through ordinary JAN lookup', async () => {
  const urls = [];
  const result = await lookupJan('04569951110023', {
    pmdaEnabled: true,
    braveToken: 'test-token',
    fetchTextFn: async (url) => { urls.push(url); return '<html></html>'; },
    fetchJsonFn: async (url) => {
      urls.push(url);
      if (url.includes('4569951110023')) return { status: 1, product: { product_name: 'ケース販売商品 6個入', brands: 'テスト' } };
      return {};
    }
  });
  assert.equal(classifyJanCode('04569951110023').kind, 'ITF-14（0＋ケース販売用JAN）');
  assert.equal(result.jan, '4569951110023');
  assert.equal(result.casePack, undefined);
  assert.doesNotMatch(result.shortName, /（ケース/);
  assert.ok(!urls.some((u) => u.includes('04569951110023') && !u.includes('pmda.go.jp')));
});

test('indicator 9 is variable-measure, not a case pack', async () => {
  const urls = [];
  const result = await lookupJan('94902504100073', {
    braveToken: 'test-token',
    fetchTextFn: async (url) => { urls.push(url); return '<html></html>'; },
    fetchJsonFn: async (url) => {
      urls.push(url);
      if (url.includes('4902504100070')) return { status: 1, product: { product_name: '量り売り商品', brands: 'テスト' } };
      return {};
    }
  });
  assert.equal(classifyJanCode('94902504100073').kind, 'GTIN-14（不定貫商品）');
  assert.equal(result.jan, '94902504100073');
  assert.equal(result.gtin13, '4902504100070');
  assert.equal(result.variableMeasure, true);
  assert.equal(result.casePack, undefined);
  assert.match(result.shortName, /（不定貫）$/);
  assert.ok(!urls.some((u) => decodeURIComponent(u).includes('ケース 入数')));
});
