import { priceText } from './janLookup.js';

export function inferPrinterBarcodeType(code) {
  const digits = String(code ?? '').trim();
  if (/^\d{13}$/.test(digits)) return 'jan13';
  if (/^\d{8}$/.test(digits)) return 'jan8';
  if (/^\d{12}$/.test(digits)) return 'upca';
  if (/^\d{14}$/.test(digits)) return 'itf';
  return 'code128';
}

export function buildPrintQueueMessage(result, options = {}) {
  const prefix = options.prefix ?? '!';
  const code = String(result?.jan ?? '').trim();
  const title = String(result?.shortName || result?.name || code).trim();
  const maker = result?.maker && result.maker !== '不明' ? String(result.maker).trim() : '';
  const priceLine = result?.price ? priceText(result) : '';
  const barcodeType = inferPrinterBarcodeType(code);

  const lines = [`${prefix}noheader`, `**${title}**`];
  if (maker) lines.push(maker);
  if (priceLine) lines.push(priceLine);
  if (result?.discountSummary) lines.push(String(result.discountSummary));
  if (code) lines.push(`${prefix}barcode ${barcodeType} ${code}`);
  return lines.join('\n');
}
