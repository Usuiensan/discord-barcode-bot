import { drugPriceText } from './drugPrice.js';
import {
  classifyJanCode,
  decodeBookCode,
  decodeInstoreCode,
  decodeMagazineCode,
  decodeSCompanyCode,
  fetchMakerOwner,
  gs1Country,
  inspectCheckDigit,
  lookupJan,
  makerCodeOf,
  parseJanCodes,
  priceText,
  singleUnitPrice
} from './janLookup.js';

export const SHEET_FULL_HEADERS = [
  '商品名',
  '金額',
  'コード',
  'コード種別',
  'チェックデジット',
  'ブランド',
  '価格詳細',
  '値引き',
  '元JAN',
  '元価格',
  '期限・補足',
  '発行国',
  'メーカーコード',
  '出典',
  'URL'
];

export function formatDiscountSummary(discount, baseMarketPrice = null) {
  if (!discount?.isDiscountLabel) return '';
  if (discount.discountRate) {
    const ref = discount.basePrice ?? baseMarketPrice;
    // A rate of 100% or more cannot yield a meaningful final price.
    const after = discount.finalPrice ?? (ref && discount.discountRate < 100
      ? Math.round(ref * (100 - discount.discountRate) / 100)
      : null);
    return `${discount.discountRate}%引き${after != null ? `（割引後 約${after.toLocaleString('ja-JP')}円）` : ''}`;
  }
  if (discount.discountAmount) {
    const ref = discount.basePrice ?? baseMarketPrice;
    const after = discount.finalPrice ?? (ref ? Math.max(ref - discount.discountAmount, 0) : null);
    return `${discount.discountAmount.toLocaleString('ja-JP')}円引き${after != null ? `（値引後 約${after.toLocaleString('ja-JP')}円）` : ''}`;
  }
  const newPrice = discount.newPrice ?? discount.finalPrice;
  if (newPrice) {
    return `${discount.discountKind ?? '売価変更'} 約${newPrice.toLocaleString('ja-JP')}円`;
  }
  return `種別コード ${discount.discountTypeCode ?? '不明'}`;
}

export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  let text = String(value).replace(/\r?\n/g, ' / ');
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return `"${text.replaceAll('"', '""')}"`;
}

export function formatCsvNumber(value) {
  return value != null && Number.isFinite(Number(value)) ? String(Math.round(Number(value))) : '';
}

export function formatSheetCompactRow(summary) {
  return `${sanitizeCsvCell(summary?.compactName ?? summary?.name ?? '')},${formatCsvNumber(summary?.amount)}\n`;
}

export function formatSheetHeaderRow() {
  return SHEET_FULL_HEADERS.map((h) => sanitizeCsvCell(h)).join(',') + '\n';
}

export function formatSheetFullRow(summary) {
  const s = summary ?? {};
  const cells = [
    sanitizeCsvCell(s.name || ''),
    formatCsvNumber(s.amount),
    sanitizeCsvCell(s.jan || ''),
    sanitizeCsvCell(s.kind || ''),
    sanitizeCsvCell(s.checkDigitText || ''),
    sanitizeCsvCell(s.brand || ''),
    sanitizeCsvCell(s.priceNote || ''),
    sanitizeCsvCell(s.discountText || ''),
    sanitizeCsvCell(s.baseJan || ''),
    formatCsvNumber(s.basePrice),
    sanitizeCsvCell(s.detailNote || ''),
    sanitizeCsvCell(s.country || ''),
    sanitizeCsvCell(s.makerCodeText || ''),
    sanitizeCsvCell(s.source || ''),
    sanitizeCsvCell(s.url || '')
  ];
  return cells.join(',') + '\n';
}

// Parse single or 2-row barcode query input (supports newline, space, comma, or slash separator).
export function parseBarcodeQuery(rawCode) {
  const text = String(rawCode ?? '').trim();
  if (!text) return null;
  const twoPart = text.split(/[\r\n,/\s]+/).filter(Boolean);
  if (twoPart.length === 2 && twoPart.every((part) => /^\d{13}$/.test(part))) {
    const merged = parseJanCodes(twoPart.join('\n'));
    if (merged.length === 1 && merged[0].twoRowDiscount) return merged[0];
  }
  const single = parseJanCodes(text);
  return single.length > 0 ? single[0] : null;
}

export async function resolveBarcodeSummary(rawCode, options = {}) {
  const {
    lookupOptions = {},
    braveToken = lookupOptions.braveToken || '',
    cache = lookupOptions.cache || null,
    lookupJanFn = lookupJan,
    fetchMakerOwnerFn = fetchMakerOwner,
    onCacheUpdate = null
  } = options;

  const parsed = parseBarcodeQuery(rawCode);
  if (!parsed) {
    return {
      ok: false,
      error: 'コードの形式が分かりません',
      jan: '',
      kind: '不明',
      checkDigitOk: false,
      checkDigitText: '',
      name: '',
      brand: '',
      amount: null,
      priceNote: 'コードの形式が分かりません',
      discountText: '',
      baseJan: '',
      basePrice: null,
      detailNote: '',
      country: '',
      makerCode: '',
      makerCodeText: '',
      source: '',
      url: ''
    };
  }

  const jan = parsed.jan;
  const twoRow = parsed.twoRowDiscount ?? null;
  const cls = twoRow
    ? { kind: '2段値引きバーコード（EAN-13）', detail: '2本のEAN-13を結合して元13桁JANと値引き内容を復元しました。' }
    : classifyJanCode(jan);
  const cd = twoRow ? { ok: true, expected: null } : inspectCheckDigit(jan);
  const checkDigitText = cd.ok
    ? '✓ 一致'
    : '✗ 不一致' + (cd.expected !== null ? `（末尾は ${cd.expected} が正しい）` : '');

  const decoded = twoRow ?? decodeInstoreCode(jan);
  const effectiveCode = decoded?.baseJan || jan;
  const countryRaw = gs1Country(effectiveCode);
  const country = countryRaw && countryRaw !== '日本' && !/(インストア|値引き|RCN|NON-PLU|エコ割|CVP|タイムバーコード)/.test(cls.kind)
    ? countryRaw
    : '';

  if (!cd.ok) {
    return {
      ok: false,
      error: 'チェックデジットが合いません',
      jan,
      kind: cls.kind,
      checkDigitOk: false,
      checkDigitText,
      name: '',
      brand: '',
      amount: null,
      priceNote: `チェックデジット不一致${cd.expected !== null ? `（末尾は ${cd.expected} が正しい）` : ''}`,
      discountText: '',
      baseJan: '',
      basePrice: null,
      detailNote: cls.detail || '',
      country,
      makerCode: '',
      makerCodeText: '',
      source: '',
      url: ''
    };
  }

  const magazine = decodeMagazineCode(jan);
  const book = decodeBookCode(jan);
  const sCompany = decodeSCompanyCode(jan);

  const lookupTarget = twoRow?.baseJan ?? jan;
  const result = await lookupJanFn(lookupTarget, lookupOptions).catch(() => null);
  if (result && !result.doNotCache && onCacheUpdate) {
    await onCacheUpdate(cache);
  }

  // Resolve maker code and owner the same way Discord does
  let makerCode = '';
  let makerOwner = '';
  const makerTarget = result?.jan || effectiveCode;
  const targetCls = classifyJanCode(makerTarget);
  if (makerTarget.length <= 14 && !makerTarget.startsWith('192') && !/(インストア|値引き|割引|CVP|エコ割|NON-PLU)/.test(targetCls.kind)) {
    makerCode = makerCodeOf(makerTarget);
    if (makerCode) {
      if (result?.maker && result.maker !== '不明') {
        makerOwner = result.maker;
      } else {
        // v2: see resolveMakerInfo in index.js (old entries may be wrong).
        const cacheKey = 'owner:v2:' + makerCode;
        if (cache && typeof cache[cacheKey] === 'string') {
          makerOwner = cache[cacheKey];
        } else if (/^(45|49)/.test(makerTarget) && braveToken) {
          makerOwner = await fetchMakerOwnerFn(makerCode, braveToken).catch(() => '');
          if (makerOwner && cache) {
            cache[cacheKey] = makerOwner;
            if (onCacheUpdate) await onCacheUpdate(cache);
          }
        }
      }
    }
  }
  const makerCodeText = makerCode ? (makerOwner ? `${makerCode}（${makerOwner}）` : makerCode) : '';

  // Compute discount, price, name, detailNote, source
  const marketPrice = singleUnitPrice(result?.price);
  const discountText = decoded?.isDiscountLabel
    ? formatDiscountSummary(decoded, marketPrice) + (decoded.estimated ? '（推定）' : '')
    : '';
  const baseJan = decoded?.baseJan || '';
  const basePrice = decoded?.basePrice ?? (decoded?.isDiscountLabel ? marketPrice : null);

  let amount = null;
  let priceNote = '';
  let source = result?.source || '';

  if (decoded?.isDiscountLabel) {
    const refPrice = decoded.basePrice ?? marketPrice;
    if (decoded.finalPrice != null) {
      amount = decoded.finalPrice;
    } else if (decoded.newPrice != null) {
      amount = decoded.newPrice;
    } else if (decoded.discountRate && decoded.discountRate < 100 && refPrice) {
      amount = Math.round(refPrice * (100 - decoded.discountRate) / 100);
    } else if (decoded.discountAmount && refPrice) {
      amount = Math.max(refPrice - decoded.discountAmount, 0);
    } else if (decoded.discountAmount) {
      amount = -decoded.discountAmount;
    }

    const shortDiscount = decoded.discountRate
      ? `${decoded.discountRate}%引き`
      : decoded.discountAmount
        ? `${decoded.discountAmount.toLocaleString('ja-JP')}円引き`
        : (decoded.discountKind ?? '売価変更');
    if (decoded.basePrice && amount != null && amount > 0) {
      priceNote = `元価格 ${decoded.basePrice.toLocaleString('ja-JP')}円 → ${amount.toLocaleString('ja-JP')}円（${shortDiscount}${decoded.estimated ? '・推定' : ''}）`;
    } else if (result?.price) {
      priceNote = `${priceText(result)}${discountText ? ` / ${discountText}` : ''}`;
    } else {
      priceNote = discountText || cls.detail || '';
    }
    if (!source) source = 'バーコード内蔵';
  } else if (result) {
    amount = singleUnitPrice(result.price) ?? magazine?.price ?? decoded?.price ?? null;
    priceNote = result.price
      ? priceText(result)
      : magazine?.price
        ? `本体価格 ${magazine.price.toLocaleString('ja-JP')}円（税込10%参考 ${Math.round(magazine.price * 1.1).toLocaleString('ja-JP')}円）`
        : decoded?.price
          ? `埋め込み価格 ${decoded.price.toLocaleString('ja-JP')}円（${decoded.priceCdValid ? 'プライスCD一致' : '推定'}・税込8%参考 ${Math.round(decoded.price * 1.08).toLocaleString('ja-JP')}円）`
          : priceText(result);
    if (!result.price && decoded?.price && !source) source = 'バーコード内蔵';
  } else if (decoded?.price) {
    amount = decoded.price;
    const label = decoded.priceCdValid ? 'プライスCD一致' : '推定';
    const incl8 = Math.round(decoded.price * 1.08);
    priceNote = `埋め込み価格 ${decoded.price.toLocaleString('ja-JP')}円（${label}・税込8%参考 ${incl8.toLocaleString('ja-JP')}円）`;
    source = 'バーコード内蔵';
  } else if (book) {
    amount = book.price;
    priceNote = `本体価格 ${book.price.toLocaleString('ja-JP')}円（税込10%参考 ${Math.round(book.price * 1.1).toLocaleString('ja-JP')}円）`;
    source = 'バーコード内蔵';
  } else if (magazine?.price) {
    amount = magazine.price;
    priceNote = `本体価格 ${magazine.price.toLocaleString('ja-JP')}円（税込10%参考 ${Math.round(magazine.price * 1.1).toLocaleString('ja-JP')}円）`;
    if (!source) source = 'バーコード内蔵';
  } else {
    priceNote = cls.kind.startsWith('通常のJAN') ? '商品が見つかりませんでした' : (cls.detail || '');
  }

  // Assemble detailNote (expiry, magazine issue, book C-code, S-company, drug price, etc.)
  const notes = [];
  if (magazine) {
    notes.push(`雑誌コード:${magazine.magazineCode} ${magazine.year}年${Number(magazine.issue)}月号（${magazine.format}）`);
  }
  if (book) {
    notes.push(`書籍分類:${book.classification}`);
  }
  if (sCompany) {
    notes.push(`部門:${sCompany.department} アイテム:${sCompany.itemCode} ${sCompany.round} 期限:${sCompany.deadlineHour}時(${sCompany.weekday})`);
  }
  if (decoded?.discountDate) {
    notes.push(`値引き日:${decoded.discountDate}`);
  }
  if (decoded?.expiry) {
    notes.push(`消費期限:${decoded.expiry}`);
  }
  if (result?.genericName) {
    notes.push(`一般名:${result.genericName}`);
  }
  if (result?.drugPrice) {
    notes.push(drugPriceText(result.drugPrice));
  }

  // Name fallback for non-catalog codes (NON-PLU, book 2nd code, discount labels, CVP, Famima Eco, etc.)
  let name = result?.shortName || result?.name || '';
  if (name && decoded?.isDiscountLabel && discountText) {
    name = `${name}（${discountText}）`;
  } else if (!name) {
    if (book) {
      name = `書籍コード（${book.classification}）`;
    } else if (magazine) {
      name = `雑誌 ${magazine.magazineCode}（${magazine.year}年${Number(magazine.issue)}月号）`;
    } else if (sCompany) {
      name = `${sCompany.department}（セブン&アイ ${sCompany.itemCode}）`;
    } else if (decoded?.isDiscountLabel) {
      name = discountText ? `${cls.kind} ${discountText}` : cls.kind;
    } else if (decoded?.price) {
      name = decoded.priceCdValid ? `${cls.kind}（価格確定）` : cls.kind;
    } else if (!cls.kind.startsWith('通常のJAN')) {
      name = cls.kind;
    }
  }

  // Compact 2-column display name for /sheet/<token>/jan.csv ("商品名,単価")
  const catalogName = result?.shortName || result?.name || '';
  let compactName = name;
  if (decoded?.isDiscountLabel) {
    const baseText = basePrice ? `通常価格${basePrice.toLocaleString('ja-JP')}円` : '';
    let phrase = '';
    if (decoded.discountRate) {
      phrase = baseText ? `${baseText}を${decoded.discountRate}%割引` : `${decoded.discountRate}%割引`;
    } else if (decoded.discountAmount) {
      const yen = `${decoded.discountAmount.toLocaleString('ja-JP')}円`;
      phrase = baseText ? `${baseText}を${yen}値引` : `${yen}値引`;
    } else if (decoded.newPrice != null || decoded.finalPrice != null) {
      phrase = baseText ? `${baseText}から売価変更` : '売価変更';
    } else {
      phrase = cls.kind;
    }
    if (decoded.estimated) phrase += '（推定）';
    if (catalogName) {
      compactName = `${catalogName}（${phrase}）`;
    } else if (cls.kind.includes('エコ割')) {
      compactName = `ファミリーマート エコ割（${phrase}）`;
    } else {
      compactName = phrase;
    }
  } else if (decoded?.price && !catalogName) {
    compactName = decoded.priceCdValid ? 'インストア（NON-PLU）' : 'インストア（NON-PLU・推定）';
  }

  const brand = (result?.maker && result.maker !== '不明' ? result.maker : '') || makerOwner || '';

  return {
    ok: true,
    jan,
    secondJan: parsed.secondJan || '',
    kind: cls.kind,
    checkDigitOk: true,
    checkDigitText,
    name,
    compactName,
    brand,
    amount,
    embeddedPrice: decoded?.price ?? null,
    priceCdValid: decoded?.priceCdValid ?? null,
    priceNote,
    discountText,
    baseJan,
    basePrice,
    detailNote: notes.join(' / '),
    country,
    makerCode,
    makerCodeText,
    source,
    url: result?.url || ''
  };
}
