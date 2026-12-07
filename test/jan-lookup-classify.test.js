import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyJanCode, decodeInstoreCode, expectedCheckDigit, isOverseasEan, isValidJanCheckDigit } from '../src/janLookup.js';

test('expected check digit matches the EAN formula', () => {
  assert.equal(expectedCheckDigit('4987035348702'), 2);
  assert.equal(expectedCheckDigit('4902777238333'), 3);
  assert.equal(isValidJanCheckDigit('4902777238333'), true);
  assert.equal(isValidJanCheckDigit('4902777238334'), false);
  assert.equal(expectedCheckDigit('4902777238334'), 3);
  assert.equal(expectedCheckDigit('123'), null);
});

test('classifies standard japanese JAN codes', () => {
  assert.equal(classifyJanCode('4902777238333').kind, '通常のJAN（13桁）');
  assert.equal(classifyJanCode('4501234567890').kind, '通常のJAN（13桁）');
  assert.equal(classifyJanCode('49010020').kind, '通常のJAN（8桁）');
});

test('classifies in-store and NON-PLU ranges', () => {
  assert.equal(classifyJanCode('2101234567890').kind, 'インストアコード（NON-PLU）');
  assert.equal(classifyJanCode('2501234567890').kind, 'インストアコード（NON-PLU）');
  assert.equal(classifyJanCode('2901234567890').kind, 'インストアコード');
  assert.equal(classifyJanCode('2001234567890').kind, 'インストアコード');
  assert.match(classifyJanCode('2101234567890').detail, /多分/);
});

test('classifies publication codes', () => {
  assert.equal(classifyJanCode('4910123456789').kind, '雑誌コード');
  assert.equal(classifyJanCode('9784123456786').kind, 'ISBN（書籍）');
  assert.equal(classifyJanCode('9771234567890').kind, 'ISSN（定期刊行物）');
});

test('classifies overseas EAN', () => {
  assert.equal(classifyJanCode('3012345678901').kind, 'EAN（フランス）');
});

test('12-digit 45/49 codes are JAN-13 digit-drop candidates, not UPC in-store', () => {
  // 4990583 is a real Japanese maker code; this 12-digit input is a
  // JAN-13 that lost a digit, and its check digit does not match.
  const cls = classifyJanCode('499058311173');
  assert.match(cls.kind, /桁落ち/);
  assert.doesNotMatch(cls.kind, /インストア/);
  assert.match(cls.detail, /JAN-13/);
  assert.equal(expectedCheckDigit('499058311173'), 4);
  assert.equal(decodeInstoreCode('499058311173'), null);
  assert.equal(isOverseasEan('499058311173'), false);
  assert.match(classifyJanCode('451234567890').kind, /桁落ち/);
  assert.equal(decodeInstoreCode('451234567890'), null);
  // Even with a matching check digit, no embedded price is invented.
  assert.equal(isValidJanCheckDigit('499058311174'), true);
  assert.equal(decodeInstoreCode('499058311174'), null);
});

test('embedded in-store price is suppressed when the check digit fails', () => {
  assert.equal(decodeInstoreCode('220885602131').price, 213);
  assert.equal(decodeInstoreCode('220885602132'), null);
  assert.equal(decodeInstoreCode('0283125701780').price, 178);
  assert.equal(decodeInstoreCode('0283125701780').priceCdValid, true);
  assert.equal(decodeInstoreCode('0283125701781'), null);
  assert.equal(decodeInstoreCode('02321284036591000409'), null);
});
