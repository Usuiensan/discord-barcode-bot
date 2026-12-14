import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import {
  collectImageBarcodeCodes,
  decodeBarcodesFromImage,
  isImageAttachment,
  mergeBarcodeInputs
} from '../src/imageBarcode.js';
import { decodeMagazineCode, gs1CheckDigit } from '../src/janLookup.js';

// Minimal EAN-13 / EAN-5 encoder so tests can render real barcode images.
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY13 = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const PARITY5 = ['GGLLL', 'GLGLL', 'GLLGL', 'GLLLG', 'LGGLL', 'LLGGL', 'LLLGG', 'LGLGL', 'LGLLG', 'LLGLG'];

function ean13Modules(code) {
  const parity = PARITY13[Number(code[0])];
  let modules = '101';
  for (let i = 0; i < 6; i++) modules += (parity[i] === 'L' ? L : G)[Number(code[1 + i])];
  modules += '01010';
  for (let i = 0; i < 6; i++) modules += R[Number(code[7 + i])];
  return modules + '101';
}

function ean5Modules(code) {
  const digits = [...code].map(Number);
  const checksum = (3 * (digits[0] + digits[2] + digits[4]) + 9 * (digits[1] + digits[3])) % 10;
  const parity = PARITY5[checksum];
  return '01011' + digits.map((d, i) => (parity[i] === 'L' ? L : G)[d]).join('01');
}

const MODULE_PX = 4;
const BAR_HEIGHT = 140;
const QUIET_PX = 48;

// placements: [{ modules, x, y }] in module coordinates (x) / pixels (y)
async function renderBarcodeImage(placements, format = 'png') {
  const widthModules = Math.max(...placements.map((p) => p.x + p.modules.length));
  const width = widthModules * MODULE_PX + QUIET_PX * 2;
  const height = Math.max(...placements.map((p) => p.y + BAR_HEIGHT)) + QUIET_PX;
  const data = Buffer.alloc(width * height * 4, 255);
  for (const placement of placements) {
    for (let i = 0; i < placement.modules.length; i++) {
      if (placement.modules[i] !== '1') continue;
      const x0 = QUIET_PX + (placement.x + i) * MODULE_PX;
      for (let y = placement.y; y < placement.y + BAR_HEIGHT; y++) {
        for (let x = x0; x < x0 + MODULE_PX; x++) {
          const offset = (y * width + x) * 4;
          data[offset] = data[offset + 1] = data[offset + 2] = 0;
        }
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })[format]().toBuffer();
}

const JAN = '4901234567894';

test('image-only post: EAN-13 photo decodes to the typed-code pipeline', async () => {
  const png = await renderBarcodeImage([{ modules: ean13Modules(JAN), x: 0, y: 24 }]);
  const codes = await decodeBarcodesFromImage(png);
  assert.deepEqual(codes, [{ text: JAN, format: 'EAN13' }]);
  const parsed = mergeBarcodeInputs('', codes);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].jan, JAN);
  assert.equal(parsed[0].checkDigitOk, true);
});

test('webp and rotated images decode too', async () => {
  const webp = await renderBarcodeImage([{ modules: ean13Modules(JAN), x: 0, y: 24 }], 'webp');
  assert.deepEqual((await decodeBarcodesFromImage(webp)).map((c) => c.text), [JAN]);

  const png = await renderBarcodeImage([{ modules: ean13Modules(JAN), x: 0, y: 24 }]);
  const rotated = await sharp(png).rotate(90).png().toBuffer();
  assert.deepEqual((await decodeBarcodesFromImage(rotated)).map((c) => c.text), [JAN]);
});



test('inverted white-on-black barcode decodes, even upside down', async () => {
  const png = await renderBarcodeImage([{ modules: ean13Modules(JAN), x: 0, y: 24 }]);
  const inverted = await sharp(png).negate({ alpha: false }).rotate(180).png().toBuffer();
  assert.deepEqual((await decodeBarcodesFromImage(inverted)).map((c) => c.text), [JAN]);
});

test('barcode occupying part of a tall photo with edge clutter decodes', async () => {
  // Photo-like frame: text rows on top, bright package rim on the right,
  // dark surface below, barcode label in the middle-lower area.
  const width = 1000;
  const height = 2400;
  const data = Buffer.alloc(width * height * 4);
  const setPixel = (x, y, value) => {
    const offset = (y * width + x) * 4;
    data[offset] = data[offset + 1] = data[offset + 2] = value;
    data[offset + 3] = 255;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = 235;
      if (x > width - 60) value = 255; // bright rim
      else if (x > width - 140) value = 200 + Math.round((x - (width - 140)) / 2);
      if (y > 1900) value = 70; // dark surface
      if (x < 90 && y < 700) value = 110; // finger shadow
      setPixel(x, y, value);
    }
  }
  // Text-like rows.
  for (let row = 0; row < 8; row++) {
    const y0 = 120 + row * 64;
    for (let x = 140; x < 820; x += 18) {
      if ((x / 18 + row) % 3 === 0) continue;
      for (let y = y0; y < y0 + 26; y++) {
        for (let dx = 0; dx < 11; dx++) setPixel(x + dx, y, 40);
      }
    }
  }
  // Barcode label.
  const modules = ean13Modules(JAN);
  const modulePx = 7;
  const labelX = 130;
  const labelY = 1250;
  for (let y = labelY - 60; y < labelY + 360; y++) {
    for (let x = labelX - 70; x < labelX + modules.length * modulePx + 70; x++) {
      setPixel(x, y, 250);
    }
  }
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] !== '1') continue;
    for (let y = labelY; y < labelY + 300; y++) {
      for (let dx = 0; dx < modulePx; dx++) setPixel(labelX + i * modulePx + dx, y, 10);
    }
  }
  const png = await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  assert.deepEqual((await decodeBarcodesFromImage(png)).map((c) => c.text), [JAN]);
});

test('stacked two-row discount label merges, even when scanned in reverse', async () => {
  const r1Body = '10' + '4901737832';
  const r1 = r1Body + String(gs1CheckDigit(r1Body));
  const r2Body = '11' + '147' + '10' + '00030';
  const r2 = r2Body + String(gs1CheckDigit(r2Body));
  const png = await renderBarcodeImage([
    { modules: ean13Modules(r1), x: 0, y: 24 },
    { modules: ean13Modules(r2), x: 0, y: 24 + BAR_HEIGHT + 40 }
  ]);
  const codes = await decodeBarcodesFromImage(png);
  assert.deepEqual(codes.map((c) => c.text), [r1, r2]);

  for (const input of [codes, [...codes].reverse()]) {
    const parsed = mergeBarcodeInputs('', input);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].twoRowDiscount.baseJan, '4901737832147');
    assert.equal(parsed[0].twoRowDiscount.discountRate, 30);
  }
});

test('magazine EAN-13 + 5-digit add-on comes back as one 18-digit code', async () => {
  const body = '491234567890';
  const jan13 = body + String(gs1CheckDigit(body));
  const png = await renderBarcodeImage([
    { modules: ean13Modules(jan13), x: 0, y: 24 },
    { modules: ean5Modules('00100'), x: 95 + 9, y: 24 }
  ]);
  const codes = await decodeBarcodesFromImage(png);
  assert.deepEqual(codes.map((c) => c.text), [jan13 + '00100']);
  const parsed = mergeBarcodeInputs('', codes);
  assert.equal(parsed[0].jan, jan13 + '00100');
  assert.equal(decodeMagazineCode(parsed[0].jan).price, 100);
});

test('non-barcode image yields no codes', async () => {
  const blank = await sharp({
    create: { width: 400, height: 300, channels: 4, background: '#ffffff' }
  }).png().toBuffer();
  assert.deepEqual(await decodeBarcodesFromImage(blank), []);
  assert.deepEqual(await decodeBarcodesFromImage(Buffer.from('not an image')), []);
});


test('no stale result leaks into the next image after a large decode', async () => {
  // zxing-wasm state leak: a uniform image decoded after a large one
  // used to return the previous barcode.
  const barcode = await renderBarcodeImage([{ modules: ean13Modules(JAN), x: 0, y: 24 }]);
  const tall = await sharp({
    create: { width: 1000, height: 2400, channels: 4, background: '#f0f0f0' }
  }).composite([{ input: barcode, left: 200, top: 1200 }]).png().toBuffer();
  assert.deepEqual((await decodeBarcodesFromImage(tall)).map((c) => c.text), [JAN]);
  const blank = await sharp({
    create: { width: 400, height: 300, channels: 4, background: '#ffffff' }
  }).png().toBuffer();
  assert.deepEqual(await decodeBarcodesFromImage(blank), []);
});

test('collectImageBarcodeCodes filters attachments and counts unreadable images', async () => {
  const attachments = [
    { url: 'https://cdn.discordapp.com/attachments/1/2/photo.jpg', name: 'photo.jpg', contentType: 'image/jpeg', size: 1000 },
    { url: 'https://cdn.discordapp.com/attachments/1/3/note.txt', name: 'note.txt', contentType: 'text/plain', size: 10 },
    { url: 'https://cdn.discordapp.com/attachments/1/4/big.png', name: 'big.png', contentType: 'image/png', size: 100 * 1024 * 1024 },
    { url: 'https://example.com/evil.png', name: 'evil.png', contentType: 'image/png', size: 1000 }
  ];
  let fetches = 0;
  const result = await collectImageBarcodeCodes(attachments, {
    fetchFn: async () => {
      fetches += 1;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    },
    decodeFn: async () => [{ text: JAN, format: 'EAN13' }]
  });
  assert.equal(fetches, 1); // oversize and non-Discord hosts are never fetched
  assert.deepEqual(result.codes.map((c) => c.text), [JAN]);
  assert.equal(result.imageCount, 3);
  assert.equal(result.unreadableCount, 2);
});

test('isImageAttachment accepts photos and rejects svg / non-images', () => {
  assert.equal(isImageAttachment({ url: 'https://x/y', name: 'a.webp', contentType: 'image/webp' }), true);
  assert.equal(isImageAttachment({ url: 'https://x/y', name: 'a.JPG', contentType: null }), true);
  assert.equal(isImageAttachment({ url: 'https://x/y', name: 'a.svg', contentType: 'image/svg+xml' }), false);
  assert.equal(isImageAttachment({ url: 'https://x/y', name: 'a.mp4', contentType: 'video/mp4' }), false);
  assert.equal(isImageAttachment(null), false);
});

test('mergeBarcodeInputs: caption digits do not hijack an image result', () => {
  const parsed = mergeBarcodeInputs('20261215に買った', [{ text: JAN, format: 'EAN13' }]);
  assert.deepEqual(parsed.map((p) => p.jan), [JAN]);
});

test('mergeBarcodeInputs: typed code and same image code dedupe to one lookup', () => {
  const parsed = mergeBarcodeInputs(JAN, [{ text: JAN, format: 'EAN13' }]);
  assert.equal(parsed.length, 1);
});

test('mergeBarcodeInputs: text-only bad check digit still reports as before', () => {
  const parsed = mergeBarcodeInputs('4901234567890', []);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].checkDigitOk, false);
});

test('mergeBarcodeInputs: GS1 DataBar text normalizes to GTIN-14, junk is dropped', () => {
  const parsed = mergeBarcodeInputs('', [
    { text: '(01)14902504100077', format: 'DataBarOmni' },
    { text: 'HELLO', format: 'Code128' },
    { text: '00100', format: 'EAN13' }
  ]);
  assert.deepEqual(parsed.map((p) => p.jan), ['14902504100077']);
});
