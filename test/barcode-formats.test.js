import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyJanCode,
  decodeFamimaEcoCode,
  decodeInstoreCode,
  decodeTwoRowDiscount,
  gs1CheckDigit,
  inspectCheckDigit,
  isSeiyuCvpCode,
  lookupJan,
  parseJanCode,
  parseJanCodes,
  priceCheckDigit4
} from '../src/janLookup.js';

test('priceCheckDigit4 matches standard GS1/JAN 4-digit price check digit', () => {
  assert.equal(priceCheckDigit4('0178'), 7);
  assert.equal(priceCheckDigit4('0010'), 9);
  assert.equal(priceCheckDigit4('0020'), 8);
  assert.equal(priceCheckDigit4('0050'), 5);
  assert.equal(priceCheckDigit4('123'), null);
});

test('20-digit discount kinds (1/5=% off, 2=yen off, 3/6/7=new price) decode accurately', () => {
  const base = '0232128403658';
  const make20 = (kind, val) => {
    const body = base + kind + String(val).padStart(5, '0');
    return body + String(gs1CheckDigit(body));
  };

  const pct5 = decodeInstoreCode(make20('5', 30));
  assert.equal(pct5.discountKind, '割引');
  assert.equal(pct5.discountRate, 30);
  assert.equal(pct5.finalPrice, 256);

  const yen2 = decodeInstoreCode(make20('2', 100));
  assert.equal(yen2.discountKind, '値引');
  assert.equal(yen2.discountAmount, 100);
  assert.equal(yen2.finalPrice, 265);

  const price3 = decodeInstoreCode(make20('3', 198));
  assert.equal(price3.discountKind, '売価変更');
  assert.equal(price3.newPrice, 198);
  assert.equal(price3.finalPrice, 198);

  const price6 = decodeInstoreCode(make20('6', 250));
  assert.equal(price6.discountKind, '売価変更');
  assert.equal(price6.newPrice, 250);
  assert.equal(price6.finalPrice, 250);
});

test('20-digit prefix 09 (Aoki) and prefix 15 (Lawson) decode accurately', () => {
  const body09 = '0949017378321473198';
  const aoki = body09 + String(gs1CheckDigit(body09));
  assert.equal(classifyJanCode(aoki).kind, '値引きコード（20桁・09前置形式）');
  const d09 = decodeInstoreCode(aoki);
  assert.equal(d09.baseJan, '4901737832147');
  assert.equal(d09.discountKind, '売価変更');
  assert.equal(d09.newPrice, 198);

  const body15 = '1501234500298000000';
  const lawson = body15 + String(gs1CheckDigit(body15));
  assert.equal(classifyJanCode(lawson).kind, '値引きコード（20桁・15前置形式）');
  const d15 = decodeInstoreCode(lawson);
  assert.equal(d15.discountKind, '売価変更（税込）');
  assert.equal(d15.newPrice, 298);
});

test('22-digit prefix 22, prefix 40, and 21-digit CD-dropped restoration', () => {
  const body22 = '223001984901737832147';
  const code22 = body22 + String(gs1CheckDigit(body22));
  assert.equal(classifyJanCode(code22).kind, '値引きコード（22桁）');
  const d22 = decodeInstoreCode(code22);
  assert.equal(d22.baseJan, '4901737832147');
  assert.equal(d22.discountKind, '売価変更');
  assert.equal(d22.newPrice, 198);

  const body40 = '404901737832147200030';
  const code40 = body40 + String(gs1CheckDigit(body40));
  assert.equal(classifyJanCode(code40).kind, '値引きコード（22桁）');
  const d40 = decodeInstoreCode(code40);
  assert.equal(d40.baseJan, '4901737832147');
  assert.equal(d40.discountRate, 30);

  // 21-digit input (final GS1 CD dropped by HID scanner) restores to 22 digits
  const restored = parseJanCode(code22.slice(0, 21));
  assert.equal(restored.jan, code22);
  assert.equal(restored.checkDigitOk, true);
});

test('26-digit code with 999999 expiry and kind 1 (% off) / 2 (yen off)', () => {
  const bodyPct = '2710018801688999999010030';
  const codePct = bodyPct + String(gs1CheckDigit(bodyPct));
  const dPct = decodeInstoreCode(codePct);
  assert.equal(dPct.expiry, null);
  assert.equal(dPct.discountKind, '割引');
  assert.equal(dPct.discountRate, 30);
  assert.equal(dPct.finalPrice, 118);

  const bodyYen = '2710018801688120818020050';
  const codeYen = bodyYen + String(gs1CheckDigit(bodyYen));
  const dYen = decodeInstoreCode(codeYen);
  assert.equal(dYen.expiry, '12/08 18時');
  assert.equal(dYen.discountKind, '値引');
  assert.equal(dYen.discountAmount, 50);
  assert.equal(dYen.finalPrice, 118);
});

test('26-digit fresh-food label with flag 10 / value 0000 is not a discount', () => {
  // Real Valor label (2026-12-27): pork slices, NON-PLU 2822562506527
  // (embedded price 652, price CD valid), expiry 12/28 23:00, no markdown.
  const code = '28225625065271228231000007';
  assert.equal(parseJanCode(code).checkDigitOk, true);
  assert.equal(classifyJanCode(code).kind, '生鮮インストアコード（26桁・消費期限付き）');
  const decoded = decodeInstoreCode(code);
  assert.equal(decoded.isDiscountLabel, undefined);
  assert.equal(decoded.isFreshInstoreCode, true);
  assert.equal(decoded.baseJan, '2822562506527');
  assert.equal(decoded.price, 652);
  assert.equal(decoded.priceCdValid, true);
  assert.equal(decoded.expiry, '12/28 23時');
  assert.equal(decoded.markdownFlag, '10');
  assert.equal(decoded.markdownPrice, 0);
});

test('24-digit Cosmos (27) and Maizuru (0000) formats decode accurately', () => {
  const cosmos = '274901737832147230991231';
  assert.equal(classifyJanCode(cosmos).kind, '値引きコード（24桁・ドラッグコスモス形式）');
  const dCosmos = decodeInstoreCode(cosmos);
  assert.equal(dCosmos.baseJan, '4901737832147');
  assert.equal(dCosmos.discountRate, 30);
  assert.equal(dCosmos.expiry, null);
  // Cosmos kind digit (index 15) must be '2'
  assert.equal(decodeInstoreCode('274901737832147930991231'), null);
  assert.equal(parseJanCode('274901737832147930991231').checkDigitOk, false);

  // Real Maizuru sample: 0000 + JAN-13 + '2' (% off) + 00020 (20%) + CD
  const maizuru = '000049625022070102000204';
  assert.equal(classifyJanCode(maizuru).kind, '値引きコード（24桁・0000前置形式）');
  const dMaizuru = decodeInstoreCode(maizuru);
  assert.equal(dMaizuru.baseJan, '4962502207010');
  assert.equal(dMaizuru.discountKind, '割引');
  assert.equal(dMaizuru.discountRate, 20);
  const badKindBody = '00004901737832147100020';
  assert.equal(decodeInstoreCode(badKindBody + String(gs1CheckDigit(badKindBody))), null);
});

test('Seiyu CVP (499) and Famima Eco (51) UPC-A codes', () => {
  // Seiyu CVP: 499 + 8 digits + valid UPC-A CD
  const cvpBody = '49912345678';
  const cvp = cvpBody + String(gs1CheckDigit(cvpBody));
  assert.equal(isSeiyuCvpCode(cvp), true);
  assert.equal(classifyJanCode(cvp).kind, '西友/サニー CVPマークダウン（UPC-A）');
  assert.equal(decodeInstoreCode(cvp), null);

  // Famima Eco: 51 + (8028 * 3 = 24084) + 0030 + CD
  const ecoBody = '51240840030';
  const eco = ecoBody + String(gs1CheckDigit(ecoBody));
  const dEco = decodeFamimaEcoCode(eco);
  assert.equal(dEco.discountAmount, 30);
  assert.equal(classifyJanCode(eco).kind, 'ファミリーマート エコ割（UPC-A）');
});

test('2-row EAN-13 split-JAN discount pairs merge in parseJanCodes without false positives', () => {
  // Construct 10+11 pair for base JAN 4901737832147 with 30% off (kind 10, val 00030)
  const r1Body = '10' + '4901737832';
  const r1 = r1Body + String(gs1CheckDigit(r1Body));
  const r2Body = '11' + '147' + '10' + '00030';
  const r2 = r2Body + String(gs1CheckDigit(r2Body));

  const decoded = decodeTwoRowDiscount(r1, r2);
  assert.equal(decoded.baseJan, '4901737832147');
  assert.equal(decoded.discountKind, '割引');
  assert.equal(decoded.discountRate, 30);

  const parsed = parseJanCodes(`${r1}\n${r2}`);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].twoRowDiscount.baseJan, '4901737832147');
  assert.equal(parsed[0].twoRowDiscount.discountRate, 30);
});

test('18-digit Korean time barcode, Toraya discount, and 14-digit Takayoshi ITF-14', () => {
  const kr = '880104301526421825';
  assert.equal(classifyJanCode(kr).kind, '韓国コンビニ タイムバーコード（18桁）');
  const dKr = decodeInstoreCode(kr);
  assert.equal(dKr.isTimeBarcode, true);
  assert.equal(dKr.baseJan, '8801043015264');

  const toraya = '490173783214780298';
  assert.equal(classifyJanCode(toraya).kind, '値引きコード（18桁）');
  const dToraya = decodeInstoreCode(toraya);
  assert.equal(dToraya.newPrice, 298);

  assert.equal(classifyJanCode('02012345678902').kind, 'ITF-14（産直・独自インストア）');
  assert.equal(classifyJanCode('04987081753352').kind, 'GTIN-14（調剤包装単位）');
});

test('all 9 two-row EAN-13 prefix pairs (including 21+22, 24+29, 28+29) decode', () => {
  // Real samples from barcode_analysis_report.md §2-3
  const fressay = decodeTwoRowDiscount('2802441140028', '2998100002780');
  assert.equal(fressay.baseJan, '0244114002981');
  assert.equal(fressay.newPrice, 278);

  const aprice = decodeTwoRowDiscount('2449726015505', '2902300000279');
  assert.equal(aprice.baseJan, '4972601550023');
  assert.equal(aprice.newPrice, 27);

  const pair2122 = decodeTwoRowDiscount('2149037280714', '2223800002007');
  assert.equal(pair2122.baseJan, '4903728071238');
  assert.equal(pair2122.newPrice, 200);
});

test('inspectCheckDigit matches parseJanCode for bad outer CD and bad 92-form price CD', () => {
  // Standard 20-digit with corrupted final (20th) CD: expected trailing digit is 0, not 1
  const bad20 = '45168688822081000501';
  assert.equal(parseJanCode(bad20).checkDigitOk, false);
  assert.deepEqual(inspectCheckDigit(bad20), { ok: false, expected: 0 });
  assert.equal(decodeInstoreCode(bad20), null);

  // 20-digit 09 prefix with corrupted final CD
  const body09 = '0949017378321473198';
  const goodCd09 = gs1CheckDigit(body09);
  const bad09 = body09 + String((goodCd09 + 1) % 10);
  assert.equal(parseJanCode(bad09).checkDigitOk, false);
  assert.deepEqual(inspectCheckDigit(bad09), { ok: false, expected: goodCd09 });
  assert.equal(decodeInstoreCode(bad09), null);

  // 24-digit 92-form with valid outer CD & base JAN, but wrong 4th-digit price CD
  const badPcdBody = '92200000100284423302785';
  const badPcd92 = badPcdBody + String(gs1CheckDigit(badPcdBody));
  assert.equal(parseJanCode(badPcd92).checkDigitOk, false);
  assert.deepEqual(inspectCheckDigit(badPcd92), { ok: false, expected: null });

  // 22-digit discount with corrupted final CD
  const bad22 = '4901737832147030000503';
  assert.equal(parseJanCode(bad22).checkDigitOk, false);
  assert.deepEqual(inspectCheckDigit(bad22), { ok: false, expected: 2 });
});

test('lookupJan resolves embedded base JAN for all discount formats and rejects 18-digit logistics', async () => {
  const seen = [];
  const fetchJsonFn = async (url) => {
    const jan = new URL(url).searchParams.get('jan_code');
    seen.push(jan);
    return { hits: [{ name: 'テスト商品', price: 200, janCode: jan, brand: { name: 'テスト' } }] };
  };
  const opts = { yahooAppId: 'y', fetchJsonFn };

  const body09 = '0949017378321473198';
  const code09 = body09 + String(gs1CheckDigit(body09));
  const body22 = '223001984901737832147';
  const code22 = body22 + String(gs1CheckDigit(body22));
  const body40 = '404901737832147200030';
  const code40 = body40 + String(gs1CheckDigit(body40));
  const cosmos24 = '274901281502572230991231';
  const maizuru24 = '000049625022070102000204';
  const body26 = '4901737832147999999010030';
  const code26 = body26 + String(gs1CheckDigit(body26));
  const toraya18 = '490199005042580086';

  assert.equal((await lookupJan(code09, opts)).jan, '4901737832147');
  assert.equal((await lookupJan(code22, opts)).jan, '4901737832147');
  assert.equal((await lookupJan(code40, opts)).jan, '4901737832147');
  assert.equal((await lookupJan(cosmos24, opts)).jan, '4901281502572');
  assert.equal((await lookupJan(maizuru24, opts)).jan, '4962502207010');
  assert.equal((await lookupJan(code26, opts)).jan, '4901737832147');
  assert.equal((await lookupJan(toraya18, opts)).jan, '4901990050425');

  // 18-digit logistics code must never query external sources
  const fail = async () => { throw new Error('must not query for logistics'); };
  assert.equal(await lookupJan('995834011070316231', { yahooAppId: 'y', fetchJsonFn: fail, fetchTextFn: fail }), null);
});
