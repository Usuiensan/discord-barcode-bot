import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { decodeTwoRowDiscount, parseJanCode, parseJanCodes } from './janLookup.js';

// Load the reader wasm from the installed package instead of the default
// CDN URL, so the bot never depends on an external fetch at runtime.
const wasmBytes = readFileSync(fileURLToPath(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')));
prepareZXingModule({
  overrides: {
    wasmBinary: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength)
  }
});

// Only the symbologies the barcode analysis understands. QR / DataMatrix
// etc. are intentionally excluded so unrelated codes in a photo do not
// trigger a lookup. EAN-2/5 add-ons are read and merged into the main
// code (magazine 18-digit form), UPC-E comes back normalized to UPC-A.
const READER_OPTIONS = {
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'ITF', 'DataBar', 'DataBarExp'],
  eanAddOnSymbol: 'Read',
  maxNumberOfSymbols: 16
};

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?)$/i;
const DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 10;

export function isImageAttachment(attachment) {
  if (!attachment?.url) return false;
  if (typeof attachment.contentType === 'string' && attachment.contentType.startsWith('image/')) {
    return attachment.contentType !== 'image/svg+xml';
  }
  return IMAGE_EXTENSION.test(attachment.name ?? '');
}

function normalizeResults(results) {
  const found = [];
  for (const result of results ?? []) {
    if (!result?.isValid || !result.text) continue;
    found.push({ text: result.text.trim(), format: result.format || '', extra: result.extra || '' });
  }
  // An EAN with an add-on is reported twice: once as the plain main code
  // and once combined with the add-on. Keep only the combined form.
  const combined = found.filter((entry) => entry.extra.includes('EanAddOn'));
  return found.filter((entry) => {
    if (combined.some((other) => other !== entry && other.text.length > entry.text.length && other.text.startsWith(entry.text))) {
      return false;
    }
    return true;
  }).map(({ text, format }) => ({ text, format }));
}

async function toImageData(buffer, transform) {
  const pipeline = sharp(buffer, { limitInputPixels: 64_000_000, pages: 1 })
    .rotate() // apply EXIF orientation from phone photos
    .flatten({ background: '#ffffff' });
  const { data, info } = await transform(pipeline)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}

// Decode every barcode in one image buffer. Returns [{ text, format }]
// in reading order (top-to-bottom / left-to-right as scanned).
export async function decodeBarcodesFromImage(buffer) {
  const variants = [
    // Normal path: cap huge photos so decoding stays fast.
    (pipeline) => pipeline.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }),
    // Low-contrast / shaded labels: stretch contrast and sharpen.
    (pipeline) => pipeline
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .sharpen()
      .toColourspace('srgb'),
    // Small screenshots: upscale so thin bars survive binarization.
    (pipeline) => pipeline.resize({ width: 2000, height: 2000, fit: 'inside' })
  ];
  let metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: 64_000_000, pages: 1 }).metadata();
  } catch {
    return []; // not a decodable image at all
  }
  for (const [index, transform] of variants.entries()) {
    // Skip the upscale pass when the image is already large.
    if (index === variants.length - 1 && Math.max(metadata.width ?? 0, metadata.height ?? 0) >= 1600) {
      continue;
    }
    let imageData;
    try {
      imageData = await toImageData(buffer, transform);
    } catch {
      return [];
    }
    const results = normalizeResults(await readBarcodes(imageData, READER_OPTIONS).catch(() => []));
    if (results.length > 0) return results;
  }
  return [];
}

// Download the image attachments of a message and decode their barcodes.
// Returns the codes in attachment order plus how many images could not
// be read at all (download failure, oversize, or no barcode found).
export async function collectImageBarcodeCodes(attachments, options = {}) {
  const {
    fetchFn = fetch,
    decodeFn = decodeBarcodesFromImage,
    maxBytes = MAX_IMAGE_BYTES,
    maxImages = MAX_IMAGES_PER_MESSAGE
  } = options;
  const images = [...(attachments ?? [])].filter(isImageAttachment).slice(0, maxImages);
  const codes = [];
  let unreadableCount = 0;
  for (const attachment of images) {
    try {
      if (attachment.size > maxBytes) throw new Error('image too large');
      const url = new URL(attachment.url);
      if (url.protocol !== 'https:' || !DISCORD_CDN_HOSTS.has(url.hostname)) {
        throw new Error('unexpected attachment host');
      }
      const response = await fetchFn(url, { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`download failed: ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maxBytes) throw new Error('image too large');
      const found = await decodeFn(buffer);
      if (found.length === 0) unreadableCount += 1;
      codes.push(...found);
    } catch (error) {
      console.error('Failed to read barcode image:', error.message);
      unreadableCount += 1;
    }
  }
  return { codes, imageCount: images.length, unreadableCount };
}

// Merge codes typed in the message text with codes decoded from images
// into the parsed list the lookup pipeline consumes. Image codes go
// through the same normalization / two-row discount merging as text.
export function mergeBarcodeInputs(content, imageCodes) {
  const fromImage = (imageCodes ?? [])
    .map((code) => (typeof code === 'string' ? code : code?.text))
    .filter(Boolean);
  const textParsed = parseJanCodes(content ?? '');
  // A caption next to a photo often contains unrelated digits. Only take
  // the text as codes when they check out, or when there is no image
  // result (preserving the text-only check-digit error reply).
  const useText = fromImage.length === 0 || textParsed.every((parsed) => parsed.checkDigitOk);
  const raw = [
    ...(useText ? textParsed.flatMap((parsed) => (parsed.secondJan ? [parsed.jan, parsed.secondJan] : [parsed.jan])) : []),
    ...fromImage
  ];

  const normalized = [];
  for (const entry of raw) {
    const parsed = parseJanCode(entry);
    if (!parsed) continue; // e.g. a lone add-on or alphanumeric Code 128
    if (!normalized.includes(parsed.jan)) normalized.push(parsed.jan);
  }
  // Drop a plain main code when its add-on-combined form is also present.
  const deduped = normalized.filter(
    (jan) => !normalized.some((other) => other.length > jan.length && other.startsWith(jan) && other.length - jan.length <= 5)
  );
  // A two-row discount label photographed upside down or sideways scans
  // in reverse order; swap a reversed pair back so it still merges.
  for (let i = 0; i + 1 < deduped.length; i++) {
    const [a, b] = [deduped[i], deduped[i + 1]];
    if (a.length === 13 && b.length === 13 && !decodeTwoRowDiscount(a, b) && decodeTwoRowDiscount(b, a)) {
      deduped[i] = b;
      deduped[i + 1] = a;
      i++;
    }
  }
  return parseJanCodes(deduped.join('\n'));
}
