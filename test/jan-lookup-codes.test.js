import assert from 'node:assert/strict';
import test from 'node:test';

const ISDN_XML = '<?xml version="1.0"?><isdn><item key="2784702901978">'
  + '<product-name>みほん同人誌</product-name><publisher-name>見本サークル</publisher-name>'
  + '<price>100</price><sample-image-uri>https://isdn.jp/images/thumbs/2784702901978.png</sample-image-uri>'
  + '</item></isdn>';

test('ISDN codes resolve through the official isdn.jp XML', async () => {
  const { lookupJan, classifyJanCode } = await import('../src/janLookup.js');
  assert.equal(classifyJanCode('2784702901978').kind, 'ISDN（国際標準同人誌番号）');
  const result = await lookupJan('2784702901978', {
    fetchTextFn: async (url) => { assert.ok(url.includes('isdn.jp/xml/')); return ISDN_XML; },
    fetchJsonFn: async () => { throw new Error('shopping sources must not be called for ISDN'); }
  });
  assert.equal(result.name, 'みほん同人誌');
  assert.equal(result.maker, '見本サークル');
  assert.equal(result.source, '同人誌DB（ISDN）');
});

test('ISBN codes resolve through openBD before shopping sources', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const result = await lookupJan('9784072966969', {
    yahooAppId: 'unused',
    fetchJsonFn: async (url) => {
      if (url.includes('api.openbd.jp')) {
        return [{ summary: { title: 'テストの本', publisher: 'テスト出版', author: '山田太郎', cover: '' }, onix: { ProductSupply: { SupplyDetail: { Price: [{ PriceAmount: '1200' }] } } } }];
      }
      throw new Error('shopping sources must not be called when openBD hits: ' + url);
    }
  });
  assert.equal(result.name, 'テストの本');
  assert.equal(result.maker, 'テスト出版');
  assert.equal(result.source, 'openBD（書誌情報）');
});

test('magazine codes decode their magazine code from digits 5-9', async () => {
  const { classifyJanCode, decodeMagazineCode } = await import('../src/janLookup.js');
  assert.equal(classifyJanCode('4910299310550').kind, '雑誌コード');
  assert.equal(decodeMagazineCode('4910299310550').magazineCode, '29931');
});

test('ISBN falls back to the National Diet Library when openBD misses', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const result = await lookupJan('9784000000000', {
    fetchJsonFn: async (url) => {
      if (url.includes('api.openbd.jp')) return [null];
      throw new Error('unexpected json source: ' + url);
    },
    fetchTextFn: async (url) => {
      assert.ok(url.includes('ndlsearch.ndl.go.jp'));
      return '<rss><channel><title>9784000000000 - 国立国会図書館サーチ OpenSearch</title>'
        + '<item><title>NDLの本</title><dc:publisher>NDL出版</dc:publisher><dcndl:price>1500円</dcndl:price></item></channel></rss>';
    }
  });
  assert.equal(result.name, 'NDLの本');
  assert.equal(result.maker, 'NDL出版');
  assert.equal(result.source, '国立国会図書館');
});

test('in-store codes decode the embedded price from digits 9-12', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  assert.deepEqual(decodeInstoreCode('0283125701780'), { price: 178, priceCdValid: true });
  assert.equal(decodeInstoreCode('0240099307998').price, 799);
  assert.equal(decodeInstoreCode('4901234567890'), null);
  assert.match(classifyJanCode('0283125701780').kind, /^インストアコード/);
  assert.deepEqual(parseJanCode('0283125701780'), { jan: '0283125701780', checkDigitOk: true });
});

test('20-digit discount label codes decode base price and rate', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  assert.equal(classifyJanCode('02321284036581000409').kind, '値引きコード（上貼りシール）');
  assert.deepEqual(parseJanCode('02321284036581000409'), { jan: '02321284036581000409', checkDigitOk: true });
  assert.deepEqual(decodeInstoreCode('02321284036581000409'), {
    isDiscountLabel: true,
    discountKind: '割引',
    estimated: false,
    baseJan: '0232128403658',
    basePrice: 365,
    discountRate: 40,
    discountAmount: null,
    newPrice: null,
    finalPrice: 219
  });
});

test('in-store and discount codes never hit shopping sources', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const fail = async () => { throw new Error('sources must not be called'); };
  assert.equal(await lookupJan('0283125701780', { yahooAppId: 'x', braveToken: 'x', fetchJsonFn: fail, fetchTextFn: fail }), null);
  assert.equal(await lookupJan('02321284036581000409', { yahooAppId: 'x', braveToken: 'x', fetchJsonFn: fail, fetchTextFn: fail }), null);
});

test('UPC in-store codes (12 digits) decode the embedded price', async () => {
  const { parseJanCode, classifyJanCode, decodeInstoreCode, lookupJan } = await import('../src/janLookup.js');
  assert.deepEqual(parseJanCode('220885602131'), { jan: '220885602131', checkDigitOk: true });
  assert.equal(classifyJanCode('220885602131').kind, 'インストアコード（UPC）');
  assert.equal(decodeInstoreCode('220885602131').price, 213);
  const fail = async () => { throw new Error('sources must not be called'); };
  assert.equal(await lookupJan('220885602131', { yahooAppId: 'x', braveToken: 'x', fetchJsonFn: fail, fetchTextFn: fail }), null);
});

test('book second codes (192) decode classification and price', async () => {
  const { classifyJanCode, decodeBookCode, lookupJan } = await import('../src/janLookup.js');
  assert.equal(classifyJanCode('1920282012807').kind, '書籍コード（2段目）');
  assert.deepEqual(decodeBookCode('1920282012807'), { classification: 'C0282', price: 1280 });
  assert.equal(decodeBookCode('9784072966969'), null);
  const fail = async () => { throw new Error('sources must not be called'); };
  assert.equal(await lookupJan('1920282012807', { yahooAppId: 'x', braveToken: 'x', fetchJsonFn: fail, fetchTextFn: fail }), null);
});

test('magazine codes decode in both the old and 2026 layouts', async () => {
  const { decodeMagazineCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  assert.deepEqual(decodeMagazineCode('4910299310550'), {
    magazineCode: '29931', issue: '05', year: 2025, format: '旧体系', price: null
  });
  assert.deepEqual(decodeMagazineCode('4912299310165'), {
    magazineCode: '29931', issue: '01', year: 2026, format: '新体系', price: null
  });
  assert.equal(classifyJanCode('4910299310550').kind, '雑誌コード');
});

test('magazine codes with a price add-on (18 digits) decode the price', async () => {
  const { decodeMagazineCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  assert.deepEqual(parseJanCode('491029931055000600'), { jan: '491029931055000600', checkDigitOk: true });
  assert.equal(classifyJanCode('491029931055000600').kind, '雑誌コード（価格アドオン付き）');
  assert.deepEqual(decodeMagazineCode('491029931055000600'), {
    magazineCode: '29931', issue: '05', year: 2025, format: '旧体系', price: 600
  });
});

test('discount stickers over a normal JAN decode the rate and search the base JAN', async () => {
  const { classifyJanCode, decodeInstoreCode, lookupJan } = await import('../src/janLookup.js');
  assert.equal(classifyJanCode('45168688822081000500').kind, '値引きコード（上貼りシール）');
  assert.deepEqual(decodeInstoreCode('45168688822081000500'), {
    isDiscountLabel: true,
    discountKind: '割引',
    estimated: false,
    baseJan: '4516868882208',
    basePrice: null,
    discountRate: 50,
    discountAmount: null,
    newPrice: null,
    finalPrice: null
  });
  const result = await lookupJan('45168688822081000500', {
    yahooAppId: 'y',
    fetchJsonFn: async (url) => {
      if (url.includes('yahooapis')) {
        const jan = new URL(url).searchParams.get('jan_code');
        assert.equal(jan, '4516868882208');
        return { hits: [{ name: 'テスト食品 100g', price: 400, janCode: jan, brand: { name: 'テスト' } }] };
      }
      return { status: 0 };
    }
  });
  assert.equal(result.jan, '4516868882208');
  assert.equal(result.source, 'Yahoo!ショッピング');
});

test('overseas EAN codes show the issuing country', async () => {
  const { classifyJanCode, gs1Country } = await import('../src/janLookup.js');
  assert.equal(gs1Country('5420058044514'), 'ベルギー・ルクセンブルク');
  assert.equal(classifyJanCode('5420058044514').kind, 'EAN（ベルギー・ルクセンブルク）');
  assert.equal(gs1Country('8801234567890'), '韓国');
  assert.equal(gs1Country('9784072966969'), null);
});

test('92-form Code 128 discount label decodes kind, value and base JAN', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  // Real label: 92 + 2 (割引) + 9 + 000010 (10%) + 0284423302785 (278 yen) + 1
  const decoded = decodeInstoreCode('922900001002844233027851');
  assert.equal(decoded.discountKind, '割引');
  assert.equal(decoded.discountRate, 10);
  assert.equal(decoded.baseJan, '0284423302785');
  assert.equal(decoded.basePrice, 278);
  assert.equal(decoded.finalPrice, 250);
  assert.equal(decoded.estimated, false);
  assert.equal(classifyJanCode('922900001002844233027851').kind, '値引きコード（92形式・Code 128）');
  assert.equal(parseJanCode('922900001002844233027851').checkDigitOk, true);
  // Final digit is a GS1 check over all 23 preceding digits (weights
  // 3,1 from the rightmost data digit); both real labels end in 1.
  const { gs1CheckDigit, isValidGs1CheckDigit } = await import('../src/janLookup.js');
  assert.equal(gs1CheckDigit('92290000100284423302785'), 1);
  assert.equal(gs1CheckDigit('92280000202710018801688'), 1);
  assert.equal(isValidGs1CheckDigit('922900001002844233027851'), true);
  assert.equal(isValidGs1CheckDigit('922800002027100188016881'), true);
  assert.equal(parseJanCode('922800002027100188016881').checkDigitOk, true);
  // Keyboard-emulator readers may drop the final check digit; it is
  // restored when the rest validates (92-form, 20-digit discount,
  // Aeon printed form).
  assert.equal(parseJanCode('92290000100284423302785').jan, '922900001002844233027851');
  assert.equal(parseJanCode('92290000100284423302785').checkDigitOk, true);
  assert.equal(decodeInstoreCode(parseJanCode('92280000202710018801688').jan).finalPrice, 134);
  assert.equal(parseJanCode('0250215102482300050').jan, '02502151024823000504');
  assert.equal(parseJanCode('12063896715271001880168').jan, '120638967152710018801688');
  // Second real label: 92 + 2 + 8 + 000020 (20%) + 2710018801688 (168 yen) + 1.
  // The same label's human-readable print is a different expression:
  // "1206 3896715 2710018801688" (date + discount type code + base JAN).
  // Scan input (92 form) and typed print must decode to the same result.
  const aeon = decodeInstoreCode('922800002027100188016881');
  assert.equal(aeon.discountKind, '割引');
  assert.equal(aeon.discountRate, 20);
  assert.equal(aeon.baseJan, '2710018801688');
  assert.equal(aeon.basePrice, 168);
  assert.equal(aeon.finalPrice, 134);
  const printed = decodeInstoreCode(parseJanCode('1206 3896715 2710018801688').jan);
  assert.equal(printed.baseJan, aeon.baseJan);
  assert.equal(printed.basePrice, aeon.basePrice);
  assert.equal(printed.discountRate, aeon.discountRate);
  assert.equal(printed.finalPrice, aeon.finalPrice);
  // 4-digit value form (22 digits total)
  const short = decodeInstoreCode('9229001002844233027851');
  assert.equal(short.discountRate, 10);
  assert.equal(short.finalPrice, 250);
  // Kind 1 (値引, yen off) and kind 3 (価格変更, new price) are inferred
  const yenOff = decodeInstoreCode('921900005002844233027851');
  assert.equal(yenOff.discountKind, '値引');
  assert.equal(yenOff.discountAmount, 50);
  assert.equal(yenOff.finalPrice, 228);
  assert.equal(yenOff.estimated, true);
  const newPrice = decodeInstoreCode('923900019802844233027851');
  assert.equal(newPrice.discountKind, '価格変更');
  assert.equal(newPrice.newPrice, 198);
  assert.equal(newPrice.finalPrice, 198);
  assert.equal(newPrice.estimated, false);
});

test('26-digit Beisia markdown code decodes', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  // Synthetic from the report layout:
  // in-store 2710018801688 + expiry 12/08 18h + flag 03 (売価変更) + price 0134 + CD 7
  const code = '27100188016881208180301347';
  assert.equal(classifyJanCode(code).kind, '見切り・値引きコード（26桁）');
  assert.equal(parseJanCode(code).checkDigitOk, true);
  const decoded = decodeInstoreCode(code);
  assert.equal(decoded.baseJan, '2710018801688');
  assert.equal(decoded.basePrice, 168);
  assert.equal(decoded.discountKind, '売価変更');
  assert.equal(decoded.newPrice, 134);
  assert.equal(decoded.finalPrice, 134);
  assert.equal(decoded.expiry, '12/08 18時');
  assert.equal(decoded.estimated, false);
  // Dropped final check digit is restored.
  assert.equal(parseJanCode(code.slice(0, 25)).jan, code);
});

test('S-company sales-deadline JAN-13 is distinguished by constrained fields', async () => {
  const { decodeSCompanyCode, classifyJanCode, decodeInstoreCode } = await import('../src/janLookup.js');
  // Synthetic: 2 + dept 04 (米飯) + item 1234 + round 1 + vendor 5
  // + deadline 14 + weekday 1 (Mon) + CD 8
  const decoded = decodeSCompanyCode('2041234151418');
  assert.equal(decoded.department, '米飯');
  assert.equal(decoded.round, '1便(F)');
  assert.equal(decoded.deadlineHour, 14);
  assert.equal(decoded.weekday, '月曜日');
  assert.equal(classifyJanCode('2041234151418').kind, 'インストアコード（セブン&アイ販売期限形式の可能性）');
  assert.equal(decodeInstoreCode('2041234151418'), null);
  // Unknown departments are rejected to avoid false positives on generic NON-PLU codes.
  assert.equal(decodeSCompanyCode('2991234151416'), null);
  // Real in-store sample does not match (round digit 8).
  assert.equal(decodeSCompanyCode('2710018801688'), null);
});

test('S-company code looks up sej.co.jp by 6-digit dept+item code when retailEnabled', async () => {
  const { lookupJan, parseSevenElevenHtml, gs1CheckDigit } = await import('../src/janLookup.js');
  const sejHtml = `<html><head><meta property="og:title" content="味付海苔海老マヨネーズ"></head><body>
    <h1>味付海苔海老マヨネーズ</h1>
    <div class="item_price"><p>218円（税込235.44円）</p></div>
    <img src="https://img-afd.7api-01.dp1.sej.co.jp/item-image/042248/TEST.jpg">
  </body></html>`;
  const hits = parseSevenElevenHtml(sejHtml, '042248', 'https://www.sej.co.jp/products/a/item/042248/');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '味付海苔海老マヨネーズ');
  assert.equal(hits[0].price, 235);
  assert.equal(hits[0].priceExclTax, 218);
  assert.equal(hits[0].taxRate, 8);
  assert.equal(hits[0].brand, 'セブン-イレブン');

  // Construct valid S-company JAN-13 for dept 04 + item 2248 + round 1 + vendor 5 + hour 14 + Mon(1)
  const body = '204224815141';
  const jan = body + String(gs1CheckDigit(body));
  const result = await lookupJan(jan, {
    retailEnabled: true,
    yahooAppId: 'unused',
    fetchTextFn: async (url) => {
      assert.equal(url, 'https://www.sej.co.jp/products/a/item/042248/');
      return sejHtml;
    },
    fetchJsonFn: async () => { throw new Error('shopping APIs must not be called for S-company code'); }
  });
  assert.equal(result.name, '味付海苔海老マヨネーズ');
  assert.equal(result.maker, 'セブン-イレブン');
  assert.equal(result.price.median, 235);
  assert.equal(result.price.priceExclTax, 218);
  assert.equal(result.price.taxRate, 8);
  assert.equal(result.source, 'セブン-イレブン公式（6桁ID照合）');

  // 404 returns null without touching shopping APIs
  const miss = await lookupJan(jan, {
    retailEnabled: true,
    yahooAppId: 'unused',
    fetchTextFn: async () => { throw new Error('HTTP 404 for www.sej.co.jp'); },
    fetchJsonFn: async () => { throw new Error('shopping APIs must not be called on sej 404'); }
  });
  assert.equal(miss, null);
});

test('FamilyMart FF 20-prefix code looks up family.co.jp by 7-digit item code when retailEnabled', async () => {
  const { lookupJan, decodeFamimaFfCode, parseFamimaFfHtml, gs1CheckDigit } = await import('../src/janLookup.js');
  const fmHtml = `<html><head>
    <meta property="og:title" content="青磯海苔　牛しぐれごぼう">
    <meta property="og:image" content="https://www.family.co.jp/content/dam/family/goods/0410328.jpg">
  </head><body>
    <h1>青磯海苔　牛しぐれごぼう</h1>
    <div class="ly-kakaku-list">ファミリーマート通常価格 221円 （税込 238円 ）</div>
  </body></html>`;

  const hits = parseFamimaFfHtml(fmHtml, '0410328', 'https://www.family.co.jp/goods/omusubi/0410328.html');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, '青磯海苔 牛しぐれごぼう');
  assert.equal(hits[0].price, 238);
  assert.equal(hits[0].priceExclTax, 221);
  assert.equal(hits[0].taxRate, 8);
  assert.equal(hits[0].brand, 'ファミリーマート');

  // Construct valid FamilyMart FF JAN-13: 20 + 0410328 + 202 + CD
  const body = '200410328202';
  const jan = body + String(gs1CheckDigit(body));
  assert.deepEqual(decodeFamimaFfCode(jan), { itemCode: '0410328', categories: ['omusubi'] });

  const result = await lookupJan(jan, {
    retailEnabled: true,
    yahooAppId: 'unused',
    fetchTextFn: async (url) => {
      assert.equal(url, 'https://www.family.co.jp/goods/omusubi/0410328.html');
      return fmHtml;
    },
    fetchJsonFn: async () => { throw new Error('shopping APIs must not be called for FamilyMart FF code'); }
  });
  assert.equal(result.name, '青磯海苔 牛しぐれごぼう');
  assert.equal(result.maker, 'ファミリーマート');
  assert.equal(result.price.median, 238);
  assert.equal(result.price.priceExclTax, 221);
  assert.equal(result.price.taxRate, 8);
  assert.equal(result.source, 'ファミリーマート公式（7桁ID照合）');

  // 404 returns null without touching shopping APIs
  const miss = await lookupJan(jan, {
    retailEnabled: true,
    yahooAppId: 'unused',
    fetchTextFn: async () => { throw new Error('HTTP 404 for www.family.co.jp'); },
    fetchJsonFn: async () => { throw new Error('shopping APIs must not be called on family.co.jp 404'); }
  });
  assert.equal(miss, null);
});

test('22-digit JAN+kind+value discount label decodes (real samples)', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  const percent = decodeInstoreCode('4901737832147030000502');
  assert.equal(percent.baseJan, '4901737832147');
  assert.equal(percent.discountKind, '割引');
  assert.equal(percent.discountRate, 50);
  assert.equal(percent.estimated, false);
  const newPrice = decodeInstoreCode('4903080211532010000968');
  assert.equal(newPrice.discountKind, '売価変更');
  assert.equal(newPrice.newPrice, 96);
  assert.equal(newPrice.finalPrice, 96);
  assert.equal(classifyJanCode('4901737832147030000502').kind, '値引きコード（22桁）');
  assert.equal(parseJanCode('4901737832147030000502').checkDigitOk, true);
});

test('8-digit 99 discount code decodes (real samples)', async () => {
  const { decodeInstoreCode, classifyJanCode, parseJanCode } = await import('../src/janLookup.js');
  assert.equal(decodeInstoreCode('99200040').discountRate, 40);
  assert.equal(classifyJanCode('99200040').kind, '割引コード（8桁）');
  assert.equal(parseJanCode('99200040').checkDigitOk, true);
});

test('20-digit labels with kind 3 + 000xx decode as percent off (Kyoto Coop form)', async () => {
  const { decodeInstoreCode } = await import('../src/janLookup.js');
  // Real labels: base 820 yen 30% off -> 574, base 512 yen 30% off -> 358,
  // base 779 yen 20% off -> 623. Kind digit 3 here is a separator before
  // the rate, not a new price of 30/20 yen.
  assert.equal(decodeInstoreCode('02271343082023000308').finalPrice, 574);
  assert.equal(decodeInstoreCode('02314204051243000302').finalPrice, 358);
  assert.equal(decodeInstoreCode('02314501077913000205').finalPrice, 623);
  assert.equal(decodeInstoreCode('02271343082023000308').estimated, true);
});

test('ISBN that bibliographic sources miss does not fall through to general search', async () => {
  const { lookupJan } = await import('../src/janLookup.js');
  const result = await lookupJan('9784000000001', {
    fetchJsonFn: async (url) => {
      if (url.includes('api.openbd.jp')) return [null];
      throw new Error('general search must not run for ISBN: ' + url);
    },
    fetchTextFn: async (url) => {
      assert.ok(url.includes('ndlsearch.ndl.go.jp'));
      return '<rss><channel><title>9784000000001 - 国立国会図書館サーチ OpenSearch</title></channel></rss>';
    }
  });
  assert.equal(result.name, '書誌情報で特定できませんでした');
  assert.equal(result.doNotCache, true);
});
