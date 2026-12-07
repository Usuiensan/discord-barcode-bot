import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyJanCode,
  decodeFamimaEcoCode,
  decodeInstoreCode,
  decodeTwoRowDiscount,
  gs1CheckDigit,
  isSeiyuCvpCode,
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

test('24-digit Cosmos (27) and Maizuru (0000) formats decode accurately', () => {
  const cosmos = '274901737832147230991231';
  assert.equal(classifyJanCode(cosmos).kind, '値引きコード（24桁・ドラッグコスモス形式）');
  const dCosmos = decodeInstoreCode(cosmos);
  assert.equal(dCosmos.baseJan, '4901737832147');
  assert.equal(dCosmos.discountRate, 30);
  assert.equal(dCosmos.expiry, null);

  const body0000 = '00004901737832147100020';
  const maizuru = body0000 + String(gs1CheckDigit(body0000));
  assert.equal(classifyJanCode(maizuru).kind, '値引きコード（24桁・0000前置形式）');
  const dMaizuru = decodeInstoreCode(maizuru);
  assert.equal(dMaizuru.baseJan, '4901737832147');
  assert.equal(dMaizuru.discountKind, '割引');
  assert.equal(dMaizuru.discountRate, 20);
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
