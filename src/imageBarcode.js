import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { prepareZXingModule, purgeZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { decodeTwoRowDiscount, parseJanCode, parseJanCodes } from './janLookup.js';

// Load the reader wasm from the installed package instead of the default
// CDN URL, so the bot never depends on an external fetch at runtime.
const wasmBytes = readFileSync(fileURLToPath(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')));
const wasmBinary = wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength);
prepareZXingModule({ overrides: { wasmBinary } });

// zxing-wasm 3.1.9 leaks state between calls: after decoding a large
// image, a later uniform image can return the previous barcode. Reset
// the module for every image and serialize decodes so the reset cannot
// race another in-flight decode.
let decodeChain = Promise.resolve();
function resetReaderModule() {
  purgeZXingModule();
  prepareZXingModule({ overrides: { wasmBinary } });
}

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

async function decodeImageData(imageData) {
  return normalizeResults(await readBarcodes(imageData, READER_OPTIONS).catch(() => []));
}

function cropImageData(imageData, left, top, width, height) {
  left = Math.max(0, Math.round(left));
  top = Math.max(0, Math.round(top));
  width = Math.min(Math.round(width), imageData.width - left);
  height = Math.min(Math.round(height), imageData.height - top);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sourceOffset = ((top + y) * imageData.width + left) * 4;
    data.set(imageData.data.subarray(sourceOffset, sourceOffset + width * 4), y * width * 4);
  }
  return { data, width, height };
}

async function decodeRects(imageData, rects) {
  const found = [];
  for (const [left, top, width, height] of rects) {
    if (width < 40 || height < 24) continue;
    const results = await decodeImageData(cropImageData(imageData, left, top, width, height));
    for (const result of results) {
      if (!found.some((entry) => entry.text === result.text)) found.push(result);
    }
  }
  return found;
}


// White-on-black (inverted) barcodes: zxing's tryInvert does not rescue
// 1D symbols in practice, so decode a negated copy explicitly.
function negateImageData(imageData) {
  const data = new Uint8ClampedArray(imageData.data.length);
  let luminanceSum = 0;
  let samples = 0;
  for (let i = 0; i < imageData.data.length; i += 4) {
    data[i] = 255 - imageData.data[i];
    data[i + 1] = 255 - imageData.data[i + 1];
    data[i + 2] = 255 - imageData.data[i + 2];
    data[i + 3] = imageData.data[i + 3];
    if ((i & 63) === 0) {
      luminanceSum += 0.299 * imageData.data[i] + 0.587 * imageData.data[i + 1] + 0.114 * imageData.data[i + 2];
      samples += 1;
    }
  }
  return {
    imageData: { data, width: imageData.width, height: imageData.height },
    meanLuminance: samples > 0 ? luminanceSum / samples : 255
  };
}

// Barcode-like candidate regions from directional luminance gradients
// (design by GPT-6.1 Sol, tuned against real photos). A barcode that
// occupies only part of the frame can be missed by whole-frame scanning
// when edges, shadows or text rows surround it, while the same barcode
// decodes immediately once cropped with a margin. Cells whose gradient
// is strongly directional (vertical bars => strong |gx|, weak |gy|)
// are clustered, verified by repeated edge peaks on sampled lines, and
// ranked by total gradient energy. Both orientations are searched.
function detectCandidateRects(imageData) {
  const scale = Math.max(1, Math.max(imageData.width, imageData.height) / 1280);
  const gw = Math.max(2, Math.round(imageData.width / scale));
  const gh = Math.max(2, Math.round(imageData.height / scale));
  const gray = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(imageData.height - 1, Math.round(y * scale));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(imageData.width - 1, Math.round(x * scale));
      const offset = (sy * imageData.width + sx) * 4;
      gray[y * gw + x] = Math.round(
        0.299 * imageData.data[offset] + 0.587 * imageData.data[offset + 1] + 0.114 * imageData.data[offset + 2]
      );
    }
  }
  const gx = new Int16Array(gw * gh);
  const gy = new Int16Array(gw * gh);
  const gradientHist = new Array(256).fill(0);
  let samples = 0;
  for (let y = 0; y < gh; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(gh - 1, y + 1);
    for (let x = 0; x < gw; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(gw - 1, x + 1);
      const dx = (gray[y * gw + xp] - gray[y * gw + xm]) / 2;
      const dy = (gray[yp * gw + x] - gray[ym * gw + x]) / 2;
      gx[y * gw + x] = dx;
      gy[y * gw + x] = dy;
      if ((x & 3) === 0 && (y & 3) === 0) {
        gradientHist[Math.min(255, Math.abs(dx) | 0)] += 1;
        gradientHist[Math.min(255, Math.abs(dy) | 0)] += 1;
        samples += 2;
      }
    }
  }
  let accumulated = 0;
  let median = 0;
  for (let i = 0; i < 256; i++) {
    accumulated += gradientHist[i];
    if (accumulated >= samples / 2) { median = i; break; }
  }
  const tau = Math.max(6, 3 * median);

  const candidates = [];
  for (const orientation of [0, 90]) {
    const cellW = orientation ? 8 : 16;
    const cellH = orientation ? 16 : 8;
    const cols = Math.ceil(gw / cellW);
    const rows = Math.ceil(gh / cellH);
    const cells = new Array(cols * rows);
    for (let cy = 0; cy < rows; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        let sumX = 0;
        let sumY = 0;
        let edgeCount = 0;
        let count = 0;
        const hist = new Array(16).fill(0);
        for (let y = cy * cellH; y < Math.min(gh, (cy + 1) * cellH); y++) {
          for (let x = cx * cellW; x < Math.min(gw, (cx + 1) * cellW); x++) {
            const ax = Math.abs(gx[y * gw + x]);
            const ay = Math.abs(gy[y * gw + x]);
            sumX += ax;
            sumY += ay;
            if ((orientation ? ay : ax) > tau) edgeCount += 1;
            hist[gray[y * gw + x] >> 4] += 1;
            count += 1;
          }
        }
        let seenCount = 0;
        let p10 = 0;
        let p90 = 15;
        for (let i = 0; i < 16; i++) {
          seenCount += hist[i];
          if (seenCount >= count * 0.1) { p10 = i; break; }
        }
        seenCount = 0;
        for (let i = 0; i < 16; i++) {
          seenCount += hist[i];
          if (seenCount >= count * 0.9) { p90 = i; break; }
        }
        const dominant = orientation ? sumY : sumX;
        const subordinate = orientation ? sumX : sumY;
        const edgeRatio = edgeCount / count;
        const ok = dominant / (subordinate + 1) >= 2
          && edgeRatio >= 0.06 && edgeRatio <= 0.85
          && (p90 - p10) * 16 >= 20;
        cells[cy * cols + cx] = { ok, dominant, cx, cy };
      }
    }

    const visited = new Uint8Array(cols * rows);
    const gapX = orientation ? 1 : 2;
    const gapY = orientation ? 2 : 1;
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].ok || visited[i]) continue;
      const stack = [i];
      visited[i] = 1;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -1;
      let maxY = -1;
      let cellCount = 0;
      let energy = 0;
      while (stack.length > 0) {
        const cell = cells[stack.pop()];
        cellCount += 1;
        energy += cell.dominant;
        minX = Math.min(minX, cell.cx);
        maxX = Math.max(maxX, cell.cx);
        minY = Math.min(minY, cell.cy);
        maxY = Math.max(maxY, cell.cy);
        for (let dy = -gapY; dy <= gapY; dy++) {
          for (let dx = -gapX; dx <= gapX; dx++) {
            const nx = cell.cx + dx;
            const ny = cell.cy + dy;
            if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
            const ni = ny * cols + nx;
            if (cells[ni].ok && !visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }
      const bx = minX * cellW;
      const by = minY * cellH;
      const bw = (maxX - minX + 1) * cellW;
      const bh = (maxY - minY + 1) * cellH;
      const along = orientation ? bh : bw;
      const across = orientation ? bw : bh;
      if (along < 48 || across < 16 || cellCount < 8) continue;

      // Verify repeated bar edges on sampled lines through the region.
      let goodLines = 0;
      for (let s = 0; s < 9; s++) {
        const fraction = 0.15 + 0.7 * (s / 8);
        let peaks = 0;
        let lastPeak = -10;
        let previous = 0;
        for (let t = 0; t < along; t++) {
          const x = orientation ? bx + Math.round(bw * fraction) : bx + t;
          const y = orientation ? by + t : by + Math.round(bh * fraction);
          if (x >= gw || y >= gh) break;
          const value = Math.abs(orientation ? gy[y * gw + x] : gx[y * gw + x]);
          if (value > tau * 1.5 && value >= previous && t - lastPeak >= 2) {
            peaks += 1;
            lastPeak = t;
          }
          previous = value;
        }
        if (peaks >= 16) goodLines += 1;
      }
      if (goodLines < 3) continue;
      candidates.push({ bx, by, bw, bh, energy: energy * (goodLines / 9) });
    }
  }

  candidates.sort((a, b) => b.energy - a.energy);
  const rects = [];
  for (const candidate of candidates) {
    // Map back to image coordinates and add quiet-zone margins:
    // 15% of the bar-area width along the reading direction, 12% across.
    const marginX = Math.round(candidate.bw * scale * 0.15);
    const marginY = Math.round(candidate.bh * scale * 0.12);
    const rect = [
      Math.round(candidate.bx * scale) - marginX,
      Math.round(candidate.by * scale) - marginY,
      Math.round(candidate.bw * scale) + marginX * 2,
      Math.round(candidate.bh * scale) + marginY * 2
    ];
    const overlaps = rects.some(([l, t, w, h]) => {
      const overlapW = Math.max(0, Math.min(l + w, rect[0] + rect[2]) - Math.max(l, rect[0]));
      const overlapH = Math.max(0, Math.min(t + h, rect[1] + rect[3]) - Math.max(t, rect[1]));
      const overlap = overlapW * overlapH;
      return overlap > 0.6 * Math.min(w * h, rect[2] * rect[3]);
    });
    if (!overlaps) rects.push(rect);
    if (rects.length >= 6) break;
  }
  return rects;
}

// Coverage tiles that always exclude part of the frame edges (edge
// gradients and package rims can defeat whole-frame scanning). A
// barcode region up to 0.7W x 0.2H (or transposed) is guaranteed to
// fit inside at least one tile wherever it sits.
function coverageTileRects(width, height) {
  if (Math.max(width, height) < 600) return [];
  const rects = [];
  const tileW = Math.round(width * 0.8);
  const tileH = Math.round(height * 0.4);
  for (const top of [0, 0.2, 0.4, 0.6]) {
    for (const left of [0, 0.1, 0.2]) {
      rects.push([Math.round(width * left), Math.round(height * top), tileW, tileH]);
    }
  }
  const tileW90 = Math.round(width * 0.4);
  const tileH90 = Math.round(height * 0.8);
  for (const top of [0, 0.1, 0.2]) {
    for (const left of [0, 0.2, 0.4, 0.6]) {
      rects.push([Math.round(width * left), Math.round(height * top), tileW90, tileH90]);
    }
  }
  return rects;
}

// Decode every barcode in one image buffer. Returns [{ text, format }]
// in reading order (top-to-bottom / left-to-right as scanned).
export function decodeBarcodesFromImage(buffer) {
  const run = decodeChain.then(() => decodeOneImage(buffer));
  decodeChain = run.catch(() => {});
  return run;
}

async function decodeOneImage(buffer) {
  resetReaderModule();
  let metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: 64_000_000, pages: 1 }).metadata();
  } catch {
    return []; // not a decodable image at all
  }

  // Normal path: cap huge photos so decoding stays fast.
  let base;
  try {
    base = await toImageData(buffer, (pipeline) =>
      pipeline.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }));
  } catch {
    return [];
  }
  const whole = await decodeImageData(base);
  if (whole.length > 0) return whole;

  // Inverted (white-on-black) barcodes, common on dark packaging.
  const { imageData: negated, meanLuminance } = negateImageData(base);
  const invertedWhole = await decodeImageData(negated);
  if (invertedWhole.length > 0) return invertedWhole;

  // Edge content (bright package rim, finger, shadow) can defeat
  // whole-frame scanning; inset center crops exclude the edges.
  const inset = await decodeRects(base, [0.9, 0.8].map((fraction) => [
    Math.round(base.width * (1 - fraction) / 2),
    Math.round(base.height * (1 - fraction) / 2),
    Math.round(base.width * fraction),
    Math.round(base.height * fraction)
  ]));
  if (inset.length > 0) return inset;

  // Gradient-detected candidate regions, cropped with quiet-zone margins.
  const candidateRects = detectCandidateRects(base);
  const fromCandidates = await decodeRects(base, candidateRects);
  if (fromCandidates.length > 0) return fromCandidates;
  // Candidate detection is gradient-based, so the same rects cover an
  // inverted barcode surrounded by clutter.
  const fromInvertedCandidates = await decodeRects(negated, candidateRects);
  if (fromInvertedCandidates.length > 0) return fromInvertedCandidates;

  // Low-contrast / shaded labels: stretch contrast and sharpen, then
  // retry the whole frame and the top candidate crops.
  try {
    const enhanced = await toImageData(buffer, (pipeline) => pipeline
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .grayscale()
      .normalize()
      .sharpen()
      .toColourspace('srgb'));
    const enhancedWhole = await decodeImageData(enhanced);
    if (enhancedWhole.length > 0) return enhancedWhole;
    if (candidateRects.length > 0 && enhanced.width === base.width && enhanced.height === base.height) {
      const enhancedCandidates = await decodeRects(enhanced, candidateRects.slice(0, 2));
      if (enhancedCandidates.length > 0) return enhancedCandidates;
    }
  } catch {
    return [];
  }

  // Last resort: coverage tiles with guaranteed geometric coverage.
  const tileRects = coverageTileRects(base.width, base.height);
  const tiled = await decodeRects(base, tileRects);
  if (tiled.length > 0) return tiled;
  // Dark-dominant frames may hold an inverted barcode the candidate
  // detector missed; rescan the tiles negated.
  if (meanLuminance < 110) {
    const invertedTiled = await decodeRects(negated, tileRects);
    if (invertedTiled.length > 0) return invertedTiled;
  }

  // Small screenshots: upscale so thin bars survive binarization.
  if (Math.max(metadata.width ?? 0, metadata.height ?? 0) < 1600) {
    try {
      const upscaled = await toImageData(buffer, (pipeline) =>
        pipeline.resize({ width: 2000, height: 2000, fit: 'inside' }));
      const upscaledResults = await decodeImageData(upscaled);
      if (upscaledResults.length > 0) return upscaledResults;
      return await decodeImageData(negateImageData(upscaled).imageData);
    } catch {
      return [];
    }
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
