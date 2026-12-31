import { readFile, writeFile, mkdir} from 'node:fs/promises';
import { dirname } from 'node:path';
import { drugPriceText, findDrugPrice } from './drugPrice.js';

// JAN (EAN) lookup: Yahoo! Shopping API v3 (jan_code direct search) as the
// primary source, Rakuten Ichiba API (keyword=JAN, caption-verified) as a
// fallback. Overseas EAN/UPC codes additionally query the UPCitemdb trial
// API (no key; exact-code product database). Results are cached to a JSON
// file so repeat lookups are instant and the free API quotas are not burned.

const PROMO_PHRASES = [
'送料無料', '送料込み', '期間限定', '数量限定', 'お買い得', 'ポイント消化',
'あす楽', '即日発送', '新品', '未開封', '正規品', '国内正規品'
];

export function normalizeJanInput(text) {
const raw = String(text ?? '')
  .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
  .replace(/（/g, '(')
  .replace(/）/g, ')');
// GS1 element string from a DataBar / GS1-128 scan, e.g. prescription
// drug PTP: (01)14987190500035, optionally followed by (17) expiry
// and (10) lot. Only the GTIN is used for lookup.
const aiMatch = raw.match(/\(01\)\s*(\d{14})/);
if (aiMatch) return aiMatch[1];
// AI (01) with the 14th check digit dropped by a reader (e.g. (01)0498731619118):
// AI 01 always carries a 14-digit GTIN, so restore its GS1 check digit.
const aiTruncMatch = raw.match(/\(01\)\s*(\d{13})(?!\d)/);
if (aiTruncMatch) return aiTruncMatch[1] + gs1CheckDigit(aiTruncMatch[1]);
// Scanner output without parentheses: AI 01 followed by GTIN-14,
// optionally followed by more AIs (17 expiry, 10 lot, ...).
const compact = raw.replace(/[\s\-‐ー]/g, '');
const scannerMatch = compact.match(/^01(\d{14})/);
if (scannerMatch && isValidJanCheckDigit(scannerMatch[1])) return scannerMatch[1];
const scannerTruncMatch = compact.match(/^01([0-2](?:45|49)\d{10})(?:$|17\d{6}|10.+)/);
if (scannerTruncMatch) return scannerTruncMatch[1] + gs1CheckDigit(scannerTruncMatch[1]);
// GTIN-14 with the AI 01 omitted but trailing AIs kept, e.g.
// 0498749730320217270331 (expiry) or ...10LOT123.
const bareGtinMatch = compact.match(/^([0-2]\d{13})(?:17\d{6}|10.+)$/);
if (bareGtinMatch && isValidJanCheckDigit(bareGtinMatch[1])) return bareGtinMatch[1];
const bareGtinTruncMatch = compact.match(/^([0-2]4987\d{8})(?:17\d{6}|10.+)$/);
if (bareGtinTruncMatch) return bareGtinTruncMatch[1] + gs1CheckDigit(bareGtinTruncMatch[1]);
const digits = compact;
if (!/^\d+$/.test(digits)) return null;
// Truncated Japanese pharmaceutical GTIN-14 (indicator 0/1/2 + 4987 + 8 digits)
// with both AI (01) and the 14th check digit dropped by a reader (e.g. 0498731619118).
// Even if the 13 digits happen to pass the EAN-13 check digit by 1-in-10 chance,
// 4987 is Japan's pharmaceutical GS1 block, not a retail NON-PLU prefix.
if (digits.length === 13 && /^[0-2]4987\d{8}$/.test(digits)) {
const looksLikeNonPluA = (digits[0] === '0' || digits[0] === '2')
  && isValidJanCheckDigit(digits)
  && priceCheckDigit4(digits.slice(8, 12)) === Number(digits[7])
  && Number(digits.slice(8, 12)) > 0;
if (!looksLikeNonPluA) {
return digits + gs1CheckDigit(digits);
}
}
// Keyboard-emulator barcode readers sometimes drop the final check
// digit. Restore it when the remaining digits validate on their own:
// 92-form discount labels (21/23 digits, embedded JAN-13 intact),
// 20-digit discount labels (19 digits, head JAN-13 intact; the final
// digit is the GS1 check over the whole code), and the Aeon Hokkaido
// printed form (23 digits, embedded in-store code missing its check).
if ((digits.length === 21 || digits.length === 23) && digits.startsWith('92') && isValidJanCheckDigit(digits.slice(-13))) {
return digits + gs1CheckDigit(digits);
}
if (digits.length === 21 && (isValidJanCheckDigit(digits.slice(0, 13)) || (digits.startsWith('22') && isValidJanCheckDigit(digits.slice(8, 21))) || (digits.startsWith('40') && isValidJanCheckDigit(digits.slice(2, 15))))) {
return digits + gs1CheckDigit(digits);
}
if (digits.length === 19 && (isValidJanCheckDigit(digits.slice(0, 13)) || (digits.startsWith('09') && isValidJanCheckDigit(digits.slice(2, 15))) || digits.startsWith('15'))) {
return digits + gs1CheckDigit(digits);
}
if (digits.length === 23 && digits.startsWith('0000') && isValidJanCheckDigit(digits.slice(4, 17))) {
return digits + gs1CheckDigit(digits);
}
if (digits.length === 25 && isValidJanCheckDigit(digits.slice(0, 13))) {
return digits + gs1CheckDigit(digits);
}
if (digits.length === 23 && !digits.startsWith('92')) {
const month = Number(digits.slice(0, 2));
const day = Number(digits.slice(2, 4));
const base = digits.slice(11) + gs1CheckDigit(digits.slice(11));
if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && classifyJanCode(base).kind.includes('インストア')) {
return digits + gs1CheckDigit(digits.slice(11));
}
}
if (digits.length!== 8 && digits.length!== 12 && digits.length!== 13 && digits.length!== 14 && digits.length!== 18 && digits.length!== 20 && digits.length!== 22 && digits.length!== 24 && digits.length!== 26) return null;
return digits;
}

export function isValidJanCheckDigit(jan) {
if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(jan?? '')) return false;
const digits = [...jan].map(Number);
const check = digits.pop();
// EAN-13: weights 1,3,1,3... from the left. EAN-8: weights 3,1,3,1...
const startWeight = jan.length === 13? 1: 3;
const sum = digits.reduce((total, digit, index) => {
const weight = index % 2 === 0? startWeight: startWeight === 1? 3: 1;
return total + digit * weight;
}, 0);
return (10 - (sum % 10)) % 10 === check;
}

// GS1 check digit for any length: weights 3,1,3,1... from the rightmost
// data digit. The 92-form discount label's final digit checks all 23
// (or 21) preceding digits this way.
export function gs1CheckDigit(dataDigits) {
if (!/^\d+$/.test(dataDigits ?? '')) return null;
const sum = [...dataDigits].reverse().reduce((total, ch, index) => total + Number(ch) * (index % 2 === 0 ? 3 : 1), 0);
return (10 - (sum % 10)) % 10;
}

export function isValidGs1CheckDigit(code) {
if (!/^\d{2,}$/.test(code ?? '')) return false;
return gs1CheckDigit(code.slice(0, -1)) === Number(code.at(-1));
}

// Standard 4-digit price check digit (weights 2-, 2-, 3, 5- -> (sum % 10) * 3 % 10).
// Used in NON-PLU digit 8 (0-based index 7) and AEON 24-digit 92-form digit 4 (index 3).
// A UPC-A (12 digits) is stored/searched as GTIN-13 by prefixing 0, but
// overseas shops and databases usually print the 12-digit UPC form
// (e.g. Shure MV360: GTIN-13 0042406954099 = UPC 042406954099).
// Exact-match checks must accept either spelling of the same code.
export function equivalentCodeForms(jan) {
const code = String(jan ?? '');
if (/^0\d{12}$/.test(code)) return [code, code.slice(1)];
if (/^\d{12}$/.test(code)) return [code, '0' + code];
return [code];
}

export function priceCheckDigit4(p4) {
if (!/^\d{4}$/.test(p4 ?? '')) return null;
const w2m = [0, 2, 4, 6, 8, 9, 1, 3, 5, 7];
const w3  = [0, 3, 6, 9, 2, 5, 8, 1, 4, 7];
const w5m = [0, 5, 9, 4, 8, 3, 7, 2, 6, 1];
const d = [...p4].map(Number);
const s = (w2m[d[0]] + w2m[d[1]] + w3[d[2]] + w5m[d[3]]) % 10;
return (s * 3) % 10;
}

export function isSeiyuCvpCode(code) {
const s = String(code ?? '');
if (/^499\d{9}$/.test(s) && isValidJanCheckDigit(s)) return true;
if (/^0499\d{9}$/.test(s) && isValidJanCheckDigit(s)) return true;
return false;
}

export function decodeFamimaEcoCode(code) {
const s = String(code ?? '');
const upc = /^051\d{10}$/.test(s) ? s.slice(1) : /^51\d{10}$/.test(s) ? s : null;
if (!upc || !isValidJanCheckDigit(upc)) return null;
const amount = Number(upc.slice(7, 11));
if (!amount || amount % 10 !== 0) return null;
const expectedMid = String(8028 * (amount / 10)).padStart(5, '0');
if (upc.slice(2, 7) !== expectedMid) return null;
return {
isDiscountLabel: true,
discountKind: 'エコ割（税込値引）',
discountAmount: amount,
baseJan: null,
basePrice: null,
finalPrice: null,
estimated: false
};
}

const TWO_ROW_PREFIX_PAIRS = new Set([
  '10:11', '18:19', '21:22', '21:29', '23:24', '24:25', '24:29', '25:26', '28:29'
]);

export function decodeTwoRowDiscount(codeA, codeB) {
const a = String(codeA ?? '');
const b = String(codeB ?? '');
if (!/^\d{13}$/.test(a) || !/^\d{13}$/.test(b)) return null;
if (!isValidJanCheckDigit(a) || !isValidJanCheckDigit(b)) return null;
const tryCombine = (first, second) => {
if (!TWO_ROW_PREFIX_PAIRS.has(`${first.slice(0, 2)}:${second.slice(0, 2)}`)) return null;
const baseJan = first.slice(2, 12) + second.slice(2, 5);
if (!isValidJanCheckDigit(baseJan)) return null;
const kindCode = second.slice(5, 7);
const value = Number(second.slice(7, 12));
if (!value) return null;
const isPercent = kindCode === '10' || kindCode === '02';
const isYenOff = kindCode === '20';
const isNewPrice = kindCode === '00';
if (!isPercent && !isYenOff && !isNewPrice) return null;
if (isPercent && value > 99) return null;
const basePrice = embeddedBasePrice(baseJan);
const finalPrice = isNewPrice
  ? value
  : basePrice
    ? (isPercent ? Math.round(basePrice * (100 - value) / 100) : Math.max(basePrice - value, 0))
    : null;
return {
isDiscountLabel: true,
twoRow: true,
baseJan,
basePrice,
discountKind: isPercent ? '割引' : isYenOff ? '値引' : '売価変更',
discountRate: isPercent ? value : null,
discountAmount: isYenOff ? value : null,
newPrice: isNewPrice ? value : null,
finalPrice,
estimated: false
};
};
return tryCombine(a, b) ?? tryCombine(b, a);
}

export function expectedCheckDigit(jan) {
if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(jan ?? '')) return null;
const digits = [...jan].map(Number);
const startWeight = jan.length === 13 ? 1 : 3;
const sum = digits.slice(0, -1).reduce((total, digit, index) => {
const weight = index % 2 === 0 ? startWeight : startWeight === 1 ? 3 : 1;
return total + digit * weight;
}, 0);
return (10 - (sum % 10)) % 10;
}

// JAN maker (GS1 company) code: JAN-13 uses the leading 7 digits for the
// classic allocations; JAN-8 uses 4.
export function makerCodeOf(jan) {
const digits = String(jan?? '');
if (digits.length === 13) return digits.slice(0, 7);
// GTIN-14: the first digit is a packaging indicator, not part of the
// GS1 company prefix (e.g. 04987087042740 -> maker code 4987087).
if (digits.length === 14) return digits.slice(1, 8);
if (digits.length === 8) return digits.slice(0, 4);
return '';
}

// Owner of a maker code from Brave search results for the prefix. Only
// explicit evidence counts: a "メーカー: X" / "製造元：X" style label (or
// a legal company name leading the title) in a result that also shows a
// JAN starting with the maker code. Product names leading a title are
// never taken as the owner (that misread e.g. 水槽クリーナースポイト,
// a product on a wholesaler page, as the owner of 4965534). Candidates
// are voted across results; returns '' when nothing is backed.
export function parseMakerOwnerResults(json, makerCode = '') {
const results = Array.isArray(json?.web?.results)? json.web.results: [];
const votes = new Map();
const addVote = (rawName, weight) => {
const name = String(rawName ?? '')
.replace(/[（(【].*$/, '')
.replace(/JAN.*$/i, '')
.replace(/(です|である)$/, '')
.trim();
if (name.length < 2 || name.length > 24) return;
if (/^(不明|その他|各社|メーカー|ブランド)$/.test(name)) return;
if (/サーチ|検索|データベース|通販|一覧|公式サイト|コード表|価格表/.test(name)) return;
if (!/[ぁ-んァ-ヶ一-龥A-Za-z]/.test(name)) return;
votes.set(name, (votes.get(name) ?? 0) + weight);
};
for (const result of results) {
const title = String(result.title ?? '').replace(/<[^>]+>/g, '');
const description = String(result.description ?? '').replace(/<[^>]+>/g, '');
const text = title + ' ' + description;
if (makerCode && !text.replace(/[\s　]/g, '').includes(makerCode)) continue;
for (const match of text.matchAll(/(?:メーカー名?|製造販売元|製造元|発売元|販売元|輸入元)\s*[:：]\s*([^\s·・|｜/、。]{2,24})/g)) {
addVote(match[1], 2);
}
for (const match of text.matchAll(/(?:製造元|メーカー)は\s*([^\s、。]{2,24}?)(?:です|である)/g)) {
addVote(match[1], 2);
}
const firstSegment = title.split(/[|｜]/)[0].trim();
if (/(株式会社|有限会社|合同会社|合資会社)$/.test(firstSegment)) addVote(firstSegment, 1);
}
const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
return ranked.length > 0 ? ranked[0][0] : '';
}

const BRAVE_COOLDOWN_MS = 30 * 60 * 1000;
let braveCooldownUntil = 0;
export function braveCooldownRemainingMs(now = Date.now()) {
return Math.max(0, braveCooldownUntil - now);
}
function noteBraveError(error) {
if (/HTTP (402|403|429)/.test(String(error?.message ?? error))) {
braveCooldownUntil = Date.now() + BRAVE_COOLDOWN_MS;
}
}
async function fetchBraveSearch(url, token, fetchJsonFn) {
if (braveCooldownRemainingMs() > 0) throw new Error('brave cooling down after a quota/rate failure');
try {
return fetchJsonFn
? await fetchJsonFn(url.toString())
: await fetch(url, {
headers: { Accept: 'application/json', 'X-Subscription-Token': token },
signal: AbortSignal.timeout(8000)
}).then(async (response) => {
if (!response.ok) throw new Error('HTTP ' + response.status + ' for api.search.brave.com');
return response.json();
});
} catch (error) {
noteBraveError(error);
throw error;
}
}

export async function fetchMakerOwner(makerCode, token, fetchJsonFn = null) {
if (!makerCode ||!token) return '';
const url = new URL('https://api.search.brave.com/res/v1/web/search');
url.searchParams.set('q', '"' + makerCode + '" JAN メーカー');
url.searchParams.set('country', 'JP');
url.searchParams.set('search_lang', 'ja');
url.searchParams.set('count', '10');
const json = await fetchBraveSearch(url, token, fetchJsonFn);
return parseMakerOwnerResults(json, makerCode);
}

// GS1 prefix (first three digits) to the issuing country/region.
// Ranges are [from, to, name]; null when the prefix is not a country
// allocation (in-store, books, magazines, coupons, ...).
const GS1_COUNTRIES = [
[0, 139, 'アメリカ・カナダ'], [300, 379, 'フランス'], [380, 380, 'ブルガリア'],
[383, 383, 'スロベニア'], [385, 385, 'クロアチア'], [387, 387, 'ボスニア・ヘルツェゴビナ'],
[389, 389, 'モンテネグロ'], [400, 440, 'ドイツ'], [450, 459, '日本'],
[460, 469, 'ロシア'], [470, 470, 'キルギス'], [471, 471, '台湾'],
[474, 474, 'エストニア'], [475, 475, 'ラトビア'], [476, 476, 'アゼルバイジャン'],
[477, 477, 'リトアニア'], [478, 478, 'ウズベキスタン'], [479, 479, 'スリランカ'],
[480, 480, 'フィリピン'], [481, 481, 'ベラルーシ'], [482, 482, 'ウクライナ'],
[483, 483, 'トルクメニスタン'], [484, 484, 'モルドバ'], [485, 485, 'アルメニア'],
[486, 486, 'ジョージア'], [487, 487, 'カザフスタン'], [488, 488, 'タジキスタン'],
[489, 489, '香港'], [490, 499, '日本'], [500, 509, 'イギリス'],
[520, 521, 'ギリシャ'], [528, 528, 'レバノン'], [529, 529, 'キプロス'],
[530, 530, 'アルバニア'], [531, 531, '北マケドニア'], [535, 535, 'マルタ'],
[539, 539, 'アイルランド'], [540, 549, 'ベルギー・ルクセンブルク'], [560, 560, 'ポルトガル'],
[569, 569, 'アイスランド'], [570, 579, 'デンマーク'], [590, 590, 'ポーランド'],
[594, 594, 'ルーマニア'], [599, 599, 'ハンガリー'], [600, 601, '南アフリカ'],
[603, 603, 'ガーナ'], [604, 604, 'セネガル'], [608, 608, 'バーレーン'],
[609, 609, 'モーリシャス'], [611, 611, 'モロッコ'], [613, 613, 'アルジェリア'],
[615, 615, 'ナイジェリア'], [616, 616, 'ケニア'], [617, 617, 'カメルーン'],
[618, 618, 'コートジボワール'], [619, 619, 'チュニジア'], [621, 621, 'シリア'],
[622, 622, 'エジプト'], [623, 623, 'ブルネイ'], [624, 624, 'リビア'],
[625, 625, 'ヨルダン'], [626, 626, 'イラン'], [627, 627, 'クウェート'],
[628, 628, 'サウジアラビア'], [629, 629, 'アラブ首長国連邦'], [640, 649, 'フィンランド'],
[690, 699, '中国'], [700, 709, 'ノルウェー'], [729, 729, 'イスラエル'],
[730, 739, 'スウェーデン'], [740, 740, 'グアテマラ'], [741, 741, 'エルサルバドル'],
[742, 742, 'ホンジュラス'], [743, 743, 'ニカラグア'], [744, 744, 'コスタリカ'],
[745, 745, 'パナマ'], [746, 746, 'ドミニカ共和国'], [750, 750, 'メキシコ'],
[754, 755, 'カナダ'], [759, 759, 'ベネズエラ'], [760, 769, 'スイス'],
[770, 771, 'コロンビア'], [773, 773, 'ウルグアイ'], [775, 775, 'ペルー'],
[777, 777, 'ボリビア'], [778, 779, 'アルゼンチン'], [780, 780, 'チリ'],
[784, 784, 'パラグアイ'], [786, 786, 'エクアドル'], [789, 790, 'ブラジル'],
[800, 839, 'イタリア'], [840, 849, 'スペイン'], [850, 850, 'キューバ'],
[858, 858, 'スロバキア'], [859, 859, 'チェコ'], [860, 860, 'セルビア'],
[865, 865, 'モンゴル'], [867, 867, '北朝鮮'], [868, 869, 'トルコ'],
[870, 879, 'オランダ'], [880, 880, '韓国'], [884, 884, 'カンボジア'],
[885, 885, 'タイ'], [888, 888, 'シンガポール'], [890, 890, 'インド'],
[893, 893, 'ベトナム'], [896, 896, 'パキスタン'], [899, 899, 'インドネシア'],
[900, 919, 'オーストリア'], [930, 939, 'オーストラリア'], [940, 949, 'ニュージーランド'],
[955, 955, 'マレーシア'], [958, 958, 'マカオ']
];

export function gs1Country(code) {
const text = String(code ?? '');
if (!/^\d{3}/.test(text)) return null;
// GTIN-14 carries a packaging indicator first; the GS1 prefix follows it.
// Reading 04987087042740 as prefix 049 misreported a Japanese drug as
// US/Canada (2026-12-29).
const prefix = Number(text.length === 14 ? text.slice(1, 4) : text.slice(0, 3));
for (const [from, to, name] of GS1_COUNTRIES) {
if (prefix >= from && prefix <= to) return name;
}
return null;
}

// GS1 DataBar report, company S (Seven & i) sales-deadline JAN-13:
// fixed 2 + department 2 + item 4 + delivery round 1 (1=F, 2=N, 3=Y)
// + vendor 1 + sales deadline hour 2 + delivery weekday 1 (1=Mon..7=Sun)
// + CD. Departments beyond the known six may exist, so the department
// is not a constraint; round 1-3, hour, and weekday 1-7 in digit 12
// distinguish it from a generic in-store code probabilistically.
const S_DEPARTMENTS = { '04': '米飯', '05': '冷蔵サンドイッチ', '09': '麺類・グラタン他', '10': 'サラダ・野菜鍋・麻婆豆腐ほか', '11': 'スイーツ', '29': 'パン・食パン', '30': '常温パン' };
export function decodeSCompanyCode(jan) {
const code = String(jan ?? '');
if (!/^2\d{12}$/.test(code) || !isValidJanCheckDigit(code)) return null;
// Avoid false positives on standard NON-PLU codes with valid 4-digit price CD
if (priceCheckDigit4(code.slice(8, 12)) === Number(code[7]) && Number(code.slice(8, 12)) > 0) return null;
const departmentCode = code.slice(1, 3);
const department = S_DEPARTMENTS[departmentCode] ?? null;
if (!department) return null;
const round = code[7];
const deadlineHour = Number(code.slice(9, 11));
const weekday = Number(code[11]);
if (!'123'.includes(round) || deadlineHour > 24 || weekday < 1 || weekday > 7) return null;
return {
department,
departmentCode,
itemCode: code.slice(3, 7),
round: { '1': '1便(F)', '2': '2便(N)', '3': '3便(Y)' }[round],
vendorCode: code[8],
deadlineHour,
weekday: '月火水木金土日'[weekday - 1] + '曜日'
};
}

// 22-digit discount label:
// (A) Postfix: JAN-13 + kind 2 (01/81 = new price, 02 = yen off, 03/83 = percent off) + value 6 + GS1 CD
// (B) Prefix 22: 22 + kind 1 (1/2 = % or yen off, 3 = new price) + value 5 + JAN-13 + GS1 CD
// (C) Prefix 40: 40 + JAN-13 + kind 1 (2 = % off) + value 5 + GS1 CD
export function isJanPlusDiscount22(code) {
const s = String(code ?? '');
if (!/^\d{22}$/.test(s) || !isValidGs1CheckDigit(s)) return false;
if (isValidJanCheckDigit(s.slice(0, 13)) && ['01', '02', '03', '81', '83'].includes(s.slice(13, 15)) && Number(s.slice(15, 21)) > 0) return true;
if (s.startsWith('22') && '123'.includes(s[2]) && Number(s.slice(3, 8)) > 0 && isValidJanCheckDigit(s.slice(8, 21))) return true;
if (s.startsWith('40') && isValidJanCheckDigit(s.slice(2, 15)) && s[15] === '2' && Number(s.slice(16, 21)) > 0) return true;
return false;
}

// 8-digit Code 128 discount code: 99 + kind 1 + 000 + rate 2
// (99200040 = 40% off, estimated from 7 real samples; no check digit).
export function isDiscountCode8(code) {
return /^99[12]000(10|20|30|40|50)$/.test(code ?? '');
}

export function classifyJanCode(jan) {
const code = String(jan ?? '');
if (code.length === 18) {
const head = code.slice(0, 13);
if (head.startsWith('491') && code[13] === '0') return { kind: '雑誌コード（価格アドオン付き）', detail: '定期刊行物（雑誌）のコードに、本体価格のアドオンコードが続いた形式です。' };
if (isValidJanCheckDigit(head) && (head.startsWith('880') || head.startsWith('270')) && '124'.includes(code[13])) {
return { kind: '韓国コンビニ タイムバーコード（18桁）', detail: 'EAN-13＋管理区分＋消費期限（時・日）の18桁コードです。' };
}
if (isValidJanCheckDigit(head) && /^(45|49)/.test(head) && code[13] === '8') {
return { kind: '値引きコード（18桁）', detail: '元JAN13桁＋税区分＋値引後税込売価4桁の形式です。' };
}
return { kind: '18桁コード', detail: '' };
}
if ((code.length === 22 || code.length === 24) && code.startsWith('92')) {
return { kind: '値引きコード（92形式・Code 128）', detail: 'イオングループ92形式。区分2（%引）・区分3（売価変更）と4桁目プライスCDを検証します。' };
}
if (isJanPlusDiscount22(code)) {
return { kind: '値引きコード（22桁）', detail: '22桁値引きコード（後置型 01/81=売価変更・02=円引・03/83=%引、または前置22/40型）。' };
}
if (code.length === 26) {
if (code.slice(19, 25) === '100000') {
return { kind: '生鮮インストアコード（26桁・消費期限付き）', detail: 'インストアコード13桁＋消費期限MMDDHH＋見切り識別フラグ10＋見切り価格0000＋C/Dの形式です。見切り（値引き）は入っておらず、商品名・単価・重量はコード内にありません。' };
}
return { kind: '見切り・値引きコード（26桁）', detail: '元13桁＋期限MMDDHH（999999=無期限）＋種別2桁（1の位: 1=%引, 2=円引, 3=売価変更）＋値4桁＋C/D。' };
}
if (code.length === 24) {
if (code.startsWith('27') && code[15] === '2' && isValidJanCheckDigit(code.slice(2, 15))) {
return { kind: '値引きコード（24桁・ドラッグコスモス形式）', detail: '27＋元JAN13桁＋2(%引)＋割引率2桁＋期限YYMMDD（991231=無期限）。' };
}
if (code.startsWith('0000') && isValidJanCheckDigit(code.slice(4, 17))) {
return { kind: '値引きコード（24桁・0000前置形式）', detail: '0000＋元JAN13桁＋種別1桁＋値5桁＋C/D。' };
}
const tail = classifyJanCode(code.slice(11));
if (tail.kind.includes('インストア')) return { kind: '値引きコード（24桁）', detail: 'イオン北海道の値引きラベルで、値引き日（4桁）・値引き処理種別コード（7桁）・元のインストアコード13桁を組み合わせた形式です。' };
return { kind: '24桁コード', detail: '' };
}
if (code.length === 20) {
if (code.startsWith('09') && isValidJanCheckDigit(code.slice(2, 15))) {
return { kind: '値引きコード（20桁・09前置形式）', detail: '09＋元JAN13桁＋種別（3=売価変更, 0=%引）＋値3桁＋C/D（クスリのアオキ等）。' };
}
if (code.startsWith('15') && isValidGs1CheckDigit(code)) {
return { kind: '値引きコード（20桁・15前置形式）', detail: '15＋部門コード＋税込売価5桁＋区分＋C/D（ローソン等）。' };
}
const head = classifyJanCode(code.slice(0, 13));
if (head.kind.includes('インストア')) return { kind: '値引きコード（上貼りシール）', detail: '元のインストアコードに値引き種別（1/5=%引, 2=円引, 6/7=売価変更、3は店により%引の区切り／売価変更の両方）を組み合わせた20桁コードです。' };
if (head.kind.startsWith('通常のJAN')) return { kind: '値引きコード（上貼りシール）', detail: '元のJANに値引き種別（1/5=%引, 2=円引, 6/7=売価変更、3は店により%引の区切り／売価変更の両方）を組み合わせた20桁コードです。' };
return { kind: '20桁コード', detail: '' };
}
if (code.length === 14) {
const indicator = code[0];
if (indicator === '0' && !/^0(45|49)/.test(code)) {
return { kind: 'ITF-14（産直・独自インストア）', detail: '先頭0＋13桁インストアコード（わくわく広場・タカヨシ産直等）のITF-14形式です。' };
}
if (indicator === '9') {
return { kind: 'GTIN-14（不定貫商品）', detail: 'インジケータ9は不定貫商品（重量・長さ等の単位あたりで取引される量り売り等）用で、ケース等の集合包装には使いません。数量は不定です。' };
}
if (indicator === '0') {
if (code.startsWith('04987')) return { kind: 'GTIN-14（調剤包装単位）', detail: '医療用医薬品のPTPシート等の調剤包装単位で、GTIN-13に先頭0を付けた14桁です。PMDAの医薬品情報で照会します。' };
return { kind: 'ITF-14（0＋ケース販売用JAN）', detail: 'ケース単位で消費者に販売する商品には単品とは別のGTIN-13（JANコード）が設定され、ITFシンボルではその先頭に0を付けて14桁にします。先頭の0はインジケータではないため、0を除いた13桁で通常のJAN検索を行います。' };
}
const unit = indicator === '1' ? '販売包装単位' : indicator === '2' ? '元梱包装単位' : '集合包装';
return { kind: 'GTIN-14（' + unit + '）', detail: '医療用医薬品ではPTPシート等の調剤包装単位にGTIN-13へ先頭0を付けた14桁、外箱等の販売包装単位に先頭1、元梱包装単位に先頭2を使います。PMDAの医薬品情報で照会します。' };
}
if (code.length === 13) {
if (isSeiyuCvpCode(code)) return { kind: '西友/サニー CVPマークダウン（UPC-A）', detail: '499＋ユニーク連番8桁＋C/D。POSデータベースで売価を紐づける方式で、バーコード内に売価は含まれません。' };
if (decodeFamimaEcoCode(code)) return { kind: 'ファミリーマート エコ割（UPC-A）', detail: '51＋管理値(8028×値引額/10)＋税込値引額4桁＋C/D。' };
const p3 = code.slice(0, 3);
const n2 = Number(code.slice(0, 2));
if (n2 === 98) return { kind: 'クーポン・値引きシール（98始まり）', detail: 'GS1クーポン領域（980-999）を使った店舗値引きシール（NewDays等）です。' };
if (p3 === '278') return { kind: 'ISDN（国際標準同人誌番号）', detail: '同人作品向けの番号です。同人誌DB（isdn.jp）の登録情報で照会します。' };
if (p3 === '491') return { kind: '雑誌コード', detail: '定期刊行物（雑誌）のコードです。号ごとの商品名は通常の商品データベースでは引けません。' };
if (p3 === '192') return { kind: '書籍コード（2段目）', detail: '書籍JANの2段目のコードです。C分類コードと本体価格が数字の中に入っています（1段目はISBNです）。' };
if (p3 === '978' || p3 === '979') return { kind: 'ISBN（書籍）', detail: '書籍のコードです。' };
if (p3 === '977') return { kind: 'ISSN（定期刊行物）', detail: '雑誌・新聞などの定期刊行物のコードです。' };
if (n2 >= 20 && n2 <= 29) {
const sCompany = decodeSCompanyCode(code);
if (sCompany) return { kind: 'インストアコード（セブン&アイ販売期限形式の可能性）', detail: '部門：' + (sCompany.department ?? 'コード' + sCompany.departmentCode + '（未知）') + '、アイテム：' + sCompany.itemCode + '、' + sCompany.round + '、ベンダー：' + sCompany.vendorCode + '、販売期限：' + sCompany.deadlineHour + '時、納品曜日：' + sCompany.weekday + '（GS1データバー報告書のS社形式。実物未確認）' };
if (n2 >= 21 && n2 <= 27) {
return { kind: 'インストアコード（NON-PLU）', detail: '多分、生鮮・計量商品にお店側が付けたコードです。価格や量目が数字の中に埋め込まれている形式で、メーカー商品ではないため商品名は引けません。' };
}
return { kind: 'インストアコード', detail: '多分、お店が独自に付けたコード（単品管理・クーポン等）です。メーカー商品ではないため商品名は引けません。' };
}
if (n2 === 2 || n2 === 3 || n2 === 4 || n2 === 11) return { kind: 'インストアコード（NON-PLU/独自）', detail: '店舗独自のインストアコードです。標準プライスCD一致時は埋め込み売価を抽出します。' };
if (n2 === 45 || n2 === 49) return { kind: '通常のJAN（13桁）', detail: '日本の事業者が登録した商品コードです。' };
const country = gs1Country(code);
return { kind: country ? 'EAN（' + country + '）' : 'EAN（海外等）', detail: country ? country + 'のGS1事業者が登録した商品コードです。' : '日本のJAN（45/49始まり）以外の国・地域で登録された商品コードの可能性があります。' };
}
if (code.length === 12) {
if (isSeiyuCvpCode(code)) return { kind: '西友/サニー CVPマークダウン（UPC-A）', detail: '499＋ユニーク連番8桁＋C/D。POSデータベースで売価を紐づける方式で、バーコード内に売価は含まれません。' };
if (decodeFamimaEcoCode(code)) return { kind: 'ファミリーマート エコ割（UPC-A）', detail: '51＋管理値(8028×値引額/10)＋税込値引額4桁＋C/D。' };
// A 12-digit code starting with the Japanese 45/49 allocation is far
// more likely a JAN-13 that lost a digit (or a typo) than a UPC
// in-store code: prefixing 0 would turn 49... into the 04 in-store
// range and invent an embedded price.
if (code.startsWith('45') || code.startsWith('49')) return { kind: '12桁コード（JAN-13の桁落ち？）', detail: '45/49始まりの12桁です。日本のJAN-13から1桁落ちているか、打ち間違いの可能性があります。元の13桁を確認してください。' };
const inner = classifyJanCode('0' + code);
if (inner.kind.includes('インストア')) return { kind: 'インストアコード（UPC）', detail: '多分、UPC形式（12桁）のインストアコードです。価格が数字の中に埋め込まれている形式で、メーカー商品ではないため商品名は引けません。' };
return { kind: 'UPC-A（海外商品）', detail: '北米の商品コード（UPC-A）の可能性があります。' };
}
if (code.length === 8) {
if (isDiscountCode8(code)) return { kind: '割引コード（8桁）', detail: '99＋区分＋000＋率2桁の単独割引コードです。' };
const n2 = Number(code.slice(0, 2));
if (n2 === 45 || n2 === 49) return { kind: '通常のJAN（8桁）', detail: '主に小型商品に付ける短い商品コードです。' };
if (code[0] === '0' || code[0] === '2') return { kind: 'RCN（制限流通番号・インストアコード）', detail: '0または2で始まる8桁GTINはRCN（Restricted Circulation Number）で、採番した会社の管理下で内部流通専用に使う番号です。20〜29始まりでは4〜7桁目に売価（JAN-8 NON-PLU）が埋め込まれることもあります。' };
return { kind: '8桁コード', detail: '店舗独自のインストアコード等の可能性があります。' };
}
return { kind: '不明', detail: '' };
}

// Single source of truth for check-digit validation and expected trailing digit
// used by both parseJanCode() and Discord embed rendering.
export function inspectCheckDigit(jan) {
const code = String(jan ?? '');
if ((code.length === 22 || code.length === 24) && code.startsWith('92')) {
const wholeOk = isValidGs1CheckDigit(code);
const baseOk = isValidJanCheckDigit(code.slice(-14, -1));
const pcdOk = code.length === 24 ? priceCheckDigit4(code.slice(6, 10)) === Number(code[3]) : true;
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk && baseOk && pcdOk, expected: wholeOk ? null : expected };
}
if (code.length === 26) {
const wholeOk = isValidGs1CheckDigit(code);
const baseOk = isValidJanCheckDigit(code.slice(0, 13));
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk && baseOk, expected: wholeOk ? null : expected };
}
if (code.length === 22) {
if (isJanPlusDiscount22(code)) return { ok: true, expected: null };
// Unknown 22-digit format: the GS1 check digit can still be correct;
// do not report it as a check-digit mismatch.
const wholeOk = isValidGs1CheckDigit(code);
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk, expected: wholeOk ? null : expected };
}
if (isDiscountCode8(code)) return { ok: true, expected: null };
if (code.length === 24 && code.startsWith('27')) {
return { ok: code[15] === '2' && isValidJanCheckDigit(code.slice(2, 15)), expected: null };
}
if (code.length === 24 && code.startsWith('0000')) {
const wholeOk = isValidGs1CheckDigit(code);
const baseOk = isValidJanCheckDigit(code.slice(4, 17));
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk && baseOk, expected: wholeOk ? null : expected };
}
if (code.length === 24) {
const base = code.slice(11);
const ok = isValidJanCheckDigit(base);
return { ok, expected: ok ? null : expectedCheckDigit(base) };
}
if (code.length === 20 && code.startsWith('09')) {
const wholeOk = isValidGs1CheckDigit(code);
const baseOk = isValidJanCheckDigit(code.slice(2, 15));
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk && baseOk, expected: wholeOk ? null : expected };
}
if (code.length === 20 && code.startsWith('15')) {
const wholeOk = isValidGs1CheckDigit(code);
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk, expected: wholeOk ? null : expected };
}
if (code.length === 20) {
const wholeOk = isValidGs1CheckDigit(code);
const baseOk = isValidJanCheckDigit(code.slice(0, 13));
const expected = gs1CheckDigit(code.slice(0, -1));
return { ok: wholeOk && baseOk, expected: wholeOk ? null : expected };
}
if (code.length === 18) {
return { ok: isValidJanCheckDigit(code.slice(0, 13)), expected: null };
}
const ok = isValidJanCheckDigit(code);
return { ok, expected: ok ? null : expectedCheckDigit(code) };
}

export function parseJanCode(text) {
const jan = normalizeJanInput(text);
if (!jan) return null;
return { jan, checkDigitOk: inspectCheckDigit(jan).ok };
}

export function parseJanCodes(text) {
const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
if (lines.length === 0) return [];
const parsed = lines.map((line) => parseJanCode(line));
if (!parsed.every(Boolean)) return [];
// Merge adjacent 2-row EAN-13 split-JAN discount pairs (e.g. 10+11, 18+19, 21+29, 23+24, 24+25)
const merged = [];
for (let i = 0; i < parsed.length; i++) {
if (i + 1 < parsed.length && parsed[i].jan.length === 13 && parsed[i + 1].jan.length === 13) {
const twoRow = decodeTwoRowDiscount(parsed[i].jan, parsed[i + 1].jan);
if (twoRow) {
merged.push({ jan: parsed[i].jan, secondJan: parsed[i + 1].jan, checkDigitOk: true, twoRowDiscount: twoRow });
i++;
continue;
}
}
merged.push(parsed[i]);
}
return merged;
}

// In-store (NON-PLU) codes embed a price in digits 9-12. The 20-digit
// discount-label form appends a separator digit, a 5-digit block whose
// value is the discount rate (00040 = 40 percent off), and a final digit.
// Magazine JAN layout (both systems share 491 + magazine code in the
// same place; the old system fixes digit 4 to 0 and puts a one-digit
// year last, the 2026 system splits the two-digit year around the
// magazine code and issue number). An 18-digit input appends the
// add-on code: 0 + four-digit base price.
export function decodeMagazineCode(jan) {
const code = String(jan ?? '');
if (code.length !== 13 && code.length !== 18) return null;
const head = code.slice(0, 13);
if (!head.startsWith('491')) return null;
const magazineCode = head.slice(4, 9);
const issue = head.slice(9, 11);
let format;
let year;
if (head[3] === '0') {
format = '旧体系';
year = 2020 + Number(head[11]);
} else {
format = '新体系';
year = 2000 + Number(head[3] + head[11]);
}
let price = null;
if (code.length === 18 && code[13] === '0') {
price = Number(code.slice(14, 18)) || null;
}
return { magazineCode, issue, year, format, price };
}

export function decodeBookCode(jan) {
const code = String(jan ?? '');
if (code.length !== 13 || !code.startsWith('192')) return null;
const price = Number(code.slice(7, 12));
if (!price) return null;
return { classification: 'C' + code.slice(3, 7), price };
}

// Embedded NON-PLU price (digits 9-12) of an in-store base code. S-company
// and FamilyMart FF codes are also in-store classified, but those digits
// are vendor/deadline/item fields there, not a price, so never read them.
export function embeddedBasePrice(baseJan) {
const base = String(baseJan ?? '');
if (base.length !== 13) return null;
if (!classifyJanCode(base).kind.includes('インストア')) return null;
if (decodeSCompanyCode(base) || decodeFamimaFfCode(base)) return null;
return Number(base.slice(8, 12)) || null;
}

export function decodeInstoreCode(jan) {
const code = String(jan ?? '');
if (isSeiyuCvpCode(code)) return null;
const famima = decodeFamimaEcoCode(code);
if (famima) return famima;
if (isDiscountCode8(code)) {
return { isDiscountLabel: true, discountKind: '割引', estimated: true, baseJan: null, basePrice: null, discountRate: Number(code.slice(6, 8)), finalPrice: null };
}
if (code.length === 8 && /^2\d{7}$/.test(code) && isValidJanCheckDigit(code)) {
const price = Number(code.slice(3, 7));
return price > 0 ? { price, priceCdValid: false } : null;
}
if (code.length === 18) {
const head = code.slice(0, 13);
if (!isValidJanCheckDigit(head)) return null;
if ((head.startsWith('880') || head.startsWith('270')) && '124'.includes(code[13])) {
const hh = code.slice(14, 16);
const dd = code.slice(16, 18);
return { isTimeBarcode: true, baseJan: head, expiry: code[13] === '1' ? `${hh}月${dd}日` : `${dd}日 ${hh}時` };
}
if (/^(45|49)/.test(head) && code[13] === '8') {
const price = Number(code.slice(14, 18));
if (price > 0) return { isDiscountLabel: true, discountKind: '売価変更（税込）', baseJan: head, basePrice: null, newPrice: price, finalPrice: price, estimated: false };
}
return null;
}
const isGs1Discount = (code.length === 22 || code.length === 24) && code.startsWith('92');
if (isGs1Discount) {
const baseJan = code.slice(-14, -1);
if (!isValidJanCheckDigit(baseJan)) return null;
const kindDigit = code[2];
const value = Number(code.slice(4, code.length - 14));
const baseKind = classifyJanCode(baseJan).kind;
const basePrice = embeddedBasePrice(baseJan);
const discountKind = kindDigit === '1' ? '値引' : kindDigit === '2' ? '割引' : kindDigit === '3' ? '価格変更' : null;
if (!discountKind || !value) return null;
let finalPrice = null;
if (kindDigit === '3') finalPrice = value;
else if (basePrice) {
if (kindDigit === '2' && value < 100) finalPrice = Math.round(basePrice * (100 - value) / 100);
else if (kindDigit === '1') finalPrice = Math.max(basePrice - value, 0);
}
return {
isDiscountLabel: true,
gs1Discount: true,
discountKind,
discountRate: kindDigit === '2' ? value : null,
discountAmount: kindDigit === '1' ? value : null,
newPrice: kindDigit === '3' ? value : null,
estimated: kindDigit === '1',
baseJan,
basePrice,
finalPrice
};
}
if (isJanPlusDiscount22(code)) {
if (code.startsWith('22') && isValidJanCheckDigit(code.slice(8, 21))) {
const baseJan = code.slice(8, 21);
const kind = code[2];
const value = Number(code.slice(3, 8));
const isNewPrice = kind === '3';
const isPercent = kind === '1' || kind === '2';
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: isNewPrice ? '売価変更' : '割引',
estimated: !isNewPrice,
baseJan,
basePrice,
discountRate: isPercent ? value : null,
newPrice: isNewPrice ? value : null,
finalPrice: isNewPrice ? value : (basePrice && value < 100 ? Math.round(basePrice * (100 - value) / 100) : null)
};
}
if (code.startsWith('40') && isValidJanCheckDigit(code.slice(2, 15))) {
const baseJan = code.slice(2, 15);
const value = Number(code.slice(16, 21));
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: '割引',
estimated: false,
baseJan,
basePrice,
discountRate: value,
finalPrice: basePrice && value < 100 ? Math.round(basePrice * (100 - value) / 100) : null
};
}
const baseJan = code.slice(0, 13);
const kind = code.slice(13, 15);
const value = Number(code.slice(15, 21));
const isPercent = kind === '03' || kind === '83';
const isYenOff = kind === '02';
const isNewPrice = kind === '01' || kind === '81';
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: isPercent ? '割引' : isYenOff ? '値引' : '売価変更',
estimated: false,
baseJan,
basePrice,
discountRate: isPercent ? value : null,
discountAmount: isYenOff ? value : null,
newPrice: isNewPrice ? value : null,
finalPrice: isNewPrice ? value : basePrice ? (isPercent ? (value < 100 ? Math.round(basePrice * (100 - value) / 100) : null) : Math.max(basePrice - value, 0)) : null
};
}
if (code.length === 26) {
if (!isValidJanCheckDigit(code.slice(0, 13)) || !isValidGs1CheckDigit(code)) return null;
const baseJan = code.slice(0, 13);
const basePrice = embeddedBasePrice(baseJan);
const rawExpiry = code.slice(13, 19);
const expiry = rawExpiry === '999999' ? null : `${code.slice(13, 15)}/${code.slice(15, 17)} ${code.slice(17, 19)}時`;
const flag = code.slice(19, 21);
const value = Number(code.slice(21, 25)) || null;
// Fresh-food labels are issued in this same 26-digit form before any
// markdown: flag 10 with a 0000 markdown value means "no markdown yet"
// (real Valor label: NON-PLU price 652, expiry 12/28 23:00). It is not
// a discount label, so surface the embedded NON-PLU price and expiry.
if (flag === '10' && value === null) {
return {
isFreshInstoreCode: true,
baseJan,
basePrice,
price: basePrice,
priceCdValid: basePrice ? priceCheckDigit4(baseJan.slice(8, 12)) === Number(baseJan[7]) : null,
expiry,
markdownFlag: flag,
markdownPrice: 0
};
}
const unit = flag[1];
const isPercent = unit === '1';
const isYenOff = unit === '2';
const isNewPrice = unit === '3';
return {
isDiscountLabel: true,
discountKind: isPercent ? '割引' : isYenOff ? '値引' : isNewPrice ? '売価変更' : '種別不明',
estimated: !isPercent && !isYenOff && !isNewPrice,
baseJan,
basePrice,
discountRate: isPercent ? value : null,
discountAmount: isYenOff ? value : null,
newPrice: isNewPrice ? value : null,
finalPrice: isNewPrice ? value : (basePrice && value ? (isPercent ? (value < 100 ? Math.round(basePrice * (100 - value) / 100) : null) : isYenOff ? Math.max(basePrice - value, 0) : null) : null),
expiry,
markdownFlag: flag
};
}
if (code.length === 24) {
if (code.startsWith('27') && code[15] === '2' && isValidJanCheckDigit(code.slice(2, 15))) {
const baseJan = code.slice(2, 15);
const rate = Number(code.slice(16, 18));
if (!rate || rate >= 100) return null;
const exp = code.slice(18, 24);
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: '割引',
estimated: false,
baseJan,
basePrice,
discountRate: rate,
finalPrice: basePrice && rate < 100 ? Math.round(basePrice * (100 - rate) / 100) : null,
expiry: exp === '991231' ? null : exp
};
}
if (code.startsWith('0000') && code[17] === '2' && isValidJanCheckDigit(code.slice(4, 17)) && isValidGs1CheckDigit(code)) {
const baseJan = code.slice(4, 17);
const rate = Number(code.slice(18, 23));
if (!rate || rate >= 100) return null;
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: '割引',
estimated: false,
baseJan,
basePrice,
discountRate: rate,
finalPrice: basePrice && rate < 100 ? Math.round(basePrice * (100 - rate) / 100) : null
};
}
const baseJan = code.slice(11);
if (!isValidJanCheckDigit(baseJan) || !classifyJanCode(baseJan).kind.includes('インストア')) return null;
const basePrice = embeddedBasePrice(baseJan);
if (!basePrice) return null;
const discountTypeCode = code.slice(4, 11);
const discountRate = discountTypeCode === '3896715' ? 20 : null;
return {
isDiscountLabel: true,
baseJan,
basePrice,
discountRate,
finalPrice: discountRate ? Math.floor(basePrice * (100 - discountRate) / 100) : null,
discountDate: code.slice(0, 2) + '/' + code.slice(2, 4),
discountTypeCode
};
}
if (code.length === 20) {
if (code.startsWith('09') && isValidJanCheckDigit(code.slice(2, 15)) && isValidGs1CheckDigit(code)) {
const baseJan = code.slice(2, 15);
const kind = code[15];
const val = Number(code.slice(16, 19));
if (!val) return null;
const isPercent = kind === '0';
const isNewPrice = kind === '3';
if (isPercent && val >= 100) return null;
const basePrice = embeddedBasePrice(baseJan);
return {
isDiscountLabel: true,
discountKind: isPercent ? '割引' : isNewPrice ? '売価変更' : '種別不明',
estimated: !isPercent && !isNewPrice,
baseJan,
basePrice,
discountRate: isPercent ? val : null,
newPrice: isNewPrice ? val : null,
finalPrice: isNewPrice ? val : (isPercent && basePrice && val < 100 ? Math.round(basePrice * (100 - val) / 100) : null)
};
}
if (code.startsWith('15') && isValidGs1CheckDigit(code)) {
const price = Number(code.slice(8, 13));
if (!price) return null;
return { isDiscountLabel: true, discountKind: '売価変更（税込）', estimated: false, baseJan: null, basePrice: null, newPrice: price, finalPrice: price };
}
const head = code.slice(0, 13);
if (!isValidJanCheckDigit(head) || !isValidGs1CheckDigit(code)) return null;
const headKind = classifyJanCode(head).kind;
const kindDigit = code[13];
const value = Number(code.slice(14, 19));
if (!value) return null;
// Kind digit meaning is store-specific: some chains use 3 as a separator
// before a percent rate (3 + 00030 = 30% off, seen on Kyoto Coop labels),
// others as new-price. A value under 100 cannot be distinguished from a
// percent rate by digits alone, so treat 3+000xx (xx a typical rate) as
// percent-off and mark it estimated; a genuine sub-100-yen new price on
// such a label would be misread, but a 30-yen price on an 820-yen item is
// far less plausible than 30% off.
const isPercent = kindDigit === '1' || kindDigit === '5'
  || (kindDigit === '3' && value < 100 && value % 5 === 0);
const isYenOff = kindDigit === '2';
const isNewPrice = (kindDigit === '3' && !isPercent) || kindDigit === '6' || kindDigit === '7';
if (!isPercent && !isYenOff && !isNewPrice) return null;
if (isPercent && value >= 100) return null;
const basePrice = embeddedBasePrice(head);
const finalPrice = isNewPrice ? value : basePrice ? (isPercent ? Math.round(basePrice * (100 - value) / 100) : Math.max(basePrice - value, 0)) : null;
return {
isDiscountLabel: true,
discountKind: isPercent ? '割引' : isYenOff ? '値引' : '売価変更',
estimated: kindDigit === '3' && isPercent,
baseJan: head,
basePrice,
discountRate: isPercent ? value : null,
discountAmount: isYenOff ? value : null,
newPrice: isNewPrice ? value : null,
finalPrice
};
}
if (code.length === 12) {
if (!isValidJanCheckDigit(code)) return null;
if (!classifyJanCode(code).kind.includes('インストア')) return null;
return decodeInstoreCode('0' + code);
}
if (code.length === 14 && code[0] === '0' && !/^0(45|49)/.test(code)) {
// ITF-14 wrapping a 13-digit in-store code: the leading zero does not
// change the GS1 check digit, so the inner code decodes as-is.
return decodeInstoreCode(code.slice(1));
}
if (code.length !== 13 || !isValidJanCheckDigit(code)) return null;
if (decodeSCompanyCode(code) || decodeFamimaFfCode(code)) return null;
if (!classifyJanCode(code).kind.includes('インストア')) return null;
const pcdValid = priceCheckDigit4(code.slice(8, 12)) === Number(code[7]);
const price = Number(code.slice(8, 12));
if (!price) return null;
return { price, priceCdValid: pcdValid };
}

export function toFullWidth(text) {
return String(text?? '')
.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0))
.replace(/ /g, '　');
}

export function fullWidthLength(text) {
return [...String(text?? '')].length;
}

export function stripInventoryStatus(name) {
return String(name ?? '')
.replace(/(?:目安在庫|在庫状況)\s*[=＝:：]\s*\S+/g, ' ')
.replace(/在庫\s*[=＝:：]\s*[○◯△▲×✕xX\-－]+/g, ' ')
.replace(/\s+/g, ' ')
.trim();
}

export function shortenProductName(name, brand = '') {
let cleaned = stripInventoryStatus(name);
const brands = Array.isArray(brand)? brand: [brand];
for (const entry of brands) {
if (!entry) continue;
for (const variant of [String(entry), String(entry).normalize('NFKC'), toFullWidth(String(entry).normalize('NFKC'))]) {
if (variant) cleaned = cleaned.split(variant).join(' ');
}
}
cleaned = cleaned
.replace(/【[^】]*】/g, ' ')
.replace(/\[[^\]]*\]/g, ' ')
.replace(/（[^）]*×[^）]*）/g, ' ')
.replace(/\([^)]*×[^)]*\)/g, ' ')
.replace(/(公式ショップ|公式|オフィシャル)\s*$/g, ' ');
for (const phrase of PROMO_PHRASES) {
cleaned = cleaned.split(phrase).join(' ');
}
cleaned = cleaned.replace(/\s*[\d０-９]+(?:[.．][\d０-９]+)?\s*(?:ml|ｍｌ|L|Ｌ|g|ｇ|kg|ｋｇ)?\s*[×xXｘ]\s*[\d０-９]+\s*(?:本|個|袋|缶|箱|枚|パック)?(?:入り?|セット)?\s*$/i, (match) => {
const capacity = match.match(/[\d０-９]+(?:[.．][\d０-９]+)?\s*(?:ml|ｍｌ|L|Ｌ|g|ｇ|kg|ｋｇ)/i);
return capacity? ' ' + capacity[0]: ' ';
});
cleaned = cleaned.replace(/\s+/g, ' ').trim().replace(/^[\s\/／・\-－—_]+/, '').replace(/[\s\/／・\-－—_]+$/, '');
// Drop spaces for a compact label, but keep one where removing it would
// merge two numbers (e.g. product code 1072301 + 6個 -> 10723016個).
return cleaned.replace(/ /g, (m, offset, str) =>
  /[0-9０-９]/.test(str[offset - 1] || '') && /[0-9０-９]/.test(str[offset + 1] || '') ? ' ' : '');
}

// Pack / lot detection (audited 2026-12-29 after JAN 4901046963037 showed
// a 12-bag case total as the single price). Two different things share
// count-like names and must not be conflated:
// - a LOT sells several of the JAN unit itself (x12袋, 12袋セット, 2セット,
//   12個組, 1ダース, pack of 12, ...): its total is never the single
//   price, so it is labelled as a case with a per-unit figure.
// - a CONTENTS pack is the JAN sales unit itself (10本入, 6缶パック,
//   100枚入, 5g×32袋のティーバッグ): its total is the price, labelled
//   with what pack it buys.
// Candidates are tiered (3 = explicit lot, 2 = contents/bare pack) so an
// explicit lot count beats a contents count in the same name
// (10本入×6箱 is 6 boxes, not 60 sticks; 32パック×12袋 is 12 bags,
// not 384 packs).

const LOT_UNIT_PATTERN = '本|缶|袋|箱|食|個|枚|包|巻|冊|点|組|パック|つ|錠|粒|杯|玉|束|連|ロール|セット';

function kanjiNumeralToNumber(text) {
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (!text.includes('十')) return digits[text] ?? null;
  const [tens, ones] = text.split('十');
  const tensValue = tens === '' ? 1 : digits[tens];
  const onesValue = ones === '' ? 0 : digits[ones];
  if (tensValue == null || onesValue == null) return null;
  return tensValue * 10 + onesValue;
}

function normalizePackName(name) {
  let text = String(name ?? '').normalize('NFKC');
  // Kanji numerals in lot counts (二個セット, 十二袋セット) -> digits.
  text = text.replace(
    new RegExp(`([一二三四五六七八九十]+)(?=\\s*(?:${LOT_UNIT_PATTERN})(?:セット|組|入り?|パック))`, 'g'),
    (match) => String(kanjiNumeralToNumber(match) ?? match)
  );
  // Purchase conditions are not lot counts (24本以上で送料無料 is a
  // single-bottle price with a free-shipping threshold, not a 24 case).
  text = text.replace(
    /\d+\s*(?:本|缶|袋|箱|食|個|枚|パック)?\s*(?:以上|から|未満)(?:で|の)?(?:送料無料|送料|購入|割引|お得|ポイント)/g,
    ' '
  );
  text = text.replace(/\d+\s*(?:個|本|袋|缶|箱)\s*(?:買うと|購入で)/g, ' ');
  // Small sachets inside one JAN unit (5g×32袋 tea bags, 2g×30本 sticks)
  // are contents, not a 32-bag lot. Larger capacity x count (272g×7個,
  // 500ml×24本) stays a lot.
  text = text.replace(
    /(\d+(?:\.\d+)?)\s*(?:g|ml)\s*[×xX]\s*\d+\s*(?:P|袋|本|個|包|枚|缶)?(?!\s*(?:セット|ケース))/gi,
    (match, capacity) => (Number(capacity) <= 10 ? ' ' : match)
  );
  text = text.replace(
    new RegExp(`(\\d+)\\s*[〜~～-]\\s*\\d+\\s*(${LOT_UNIT_PATTERN})`, 'g'),
    '$1$2'
  );
  return text;
}

function packInfoInternal(name) {
  const text = normalizePackName(name);
  const candidates = [];
  const add = (count, unit, tier) => {
    const value = Number(count);
    if (Number.isFinite(value) && value > 1) candidates.push({ count: value, unit: unit || '個', tier });
  };

  // Multiplication: contents x lot (10本入×6箱, 32パック×12袋, 5食×4袋)
  // counts the lot side; JAN-unit x container/bare (6缶パック×4,
  // 12袋×2箱) counts total JAN units.
  for (const match of text.matchAll(
    new RegExp(`(\\d+)\\s*(${LOT_UNIT_PATTERN})\\s*(パック|入り?|セット|組)?\\s*[×xX]\\s*(\\d+)\\s*(${LOT_UNIT_PATTERN}|ケース)?`, 'g')
  )) {
    const [, firstCount, firstUnit, suffix, secondCount, secondUnit] = match;
    const contentsFirst = Boolean(suffix && suffix.startsWith('入'))
      || ['パック', '食', '枚', '包', '組', '錠', '粒', '巻', '冊', '点', 'つ', '杯', '玉', '束', '連', 'ロール'].includes(firstUnit);
    if (contentsFirst) {
      add(secondCount, secondUnit && secondUnit !== 'ケース' ? secondUnit : '個', 3);
    } else {
      add(Number(firstCount) * Number(secondCount), firstUnit, 3);
    }
  }
  // Explicit lot forms.
  for (const match of text.matchAll(new RegExp(`[×xX]\\s*(\\d+)\\s*(${LOT_UNIT_PATTERN})(?!\\s*入)`, 'g'))) {
    add(match[1], match[2], 3);
  }
  for (const match of text.matchAll(/[×xX]\s*(\d+)(?!\d)(?!\s*(?:ml|g|kg|cc|cm|mm|L|P|本|缶|袋|箱|食|個|枚|包|巻|冊|点|組|パック|つ|錠|粒|杯|玉|束|連|ロール))/gi)) {
    add(match[1], '個', 3); // bare multiplier: 商品 ×12, 500ml×24
  }
  for (const match of text.matchAll(new RegExp(`(\\d+)\\s*(${LOT_UNIT_PATTERN})\\s*(?:セット|組)`, 'g'))) {
    add(match[1], match[2], 3);
  }
  for (const match of text.matchAll(/(\d+)\s*セット/g)) add(match[1], 'セット', 3);
  for (const match of text.matchAll(/(?<![本缶袋箱食個枚包])(\d+)\s*パック(?!\s*[×xX])/g)) {
    add(match[1], 'パック', 3); // お得な3パック (but not 6缶パック)
  }
  if (/半ダース/.test(text)) add(6, '個', 3);
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*ダース/g)) add(Number(match[1]) * 12, '個', 3);
  for (const match of text.matchAll(/(?:pack|case|set)\s+of\s+(\d+)/gi)) add(match[1], '個', 3);
  for (const match of text.matchAll(/(\d+)\s*-\s*pack\b/gi)) add(match[1], '個', 3);
  for (const match of text.matchAll(/(\d+)\s+pack\b/gi)) add(match[1], '個', 3);
  for (const match of text.matchAll(/(?:選べる|よりどり|選り取り)\s*(\d+)\s*(個|本|袋|缶|箱|点)/g)) {
    add(match[1], match[2], 3);
  }
  for (const match of text.matchAll(/(\d+)\s*(個|点|本)\s*(?:選べる|よりどり)/g)) add(match[1], match[2], 3);
  for (const match of text.matchAll(new RegExp(`入数\\s*[:：]?\\s*(\\d+)\\s*(${LOT_UNIT_PATTERN})?`, 'g'))) {
    add(match[1], match[2] || '個', 3);
  }
  for (const match of text.matchAll(/(\d+)\s*入り?\s*(?:ケース|箱)/g)) add(match[1], '個', 3);
  for (const match of text.matchAll(/(?:ケース|箱)\s*[（(]\s*(\d+)\s*入り?/g)) add(match[1], '個', 3);
  for (const match of text.matchAll(/(\d+)\s*(本|缶|袋|個)\s*[/／]\s*(?:箱|ケース)/g)) {
    add(match[1], match[2], 3);
  }

  // Contents packs and bare counts (10本入, 6缶パック, 24本, 100枚入).
  for (const match of text.matchAll(/(\d+)\s*(本|缶|袋|箱|パック|食)\s*(?:パック|入り?)?(?!\s*(?:以上|から|未満))/g)) {
    add(match[1], match[2], 2);
  }
  for (const match of text.matchAll(/(\d+)\s*個\s*入り?/g)) add(match[1], '個', 2);
  for (const match of text.matchAll(/(\d+)\s*(枚|巻|冊)\s*入り?/g)) add(match[1], match[2], 2);

  if (candidates.length === 0) return { count: 1, unit: '本', tier: 0 };
  candidates.sort((a, b) => b.tier - a.tier || b.count - a.count);
  return candidates[0];
}

export function extractPackInfo(name) {
  const { count, unit } = packInfoInternal(name);
  return { count, unit };
}

export function extractPackCount(name) {
  return extractPackInfo(name).count;
}

// Lot markers that carry no count of their own. Plain ケース is not one:
// スマホケース is a single product, not a case sale.
const COUNTLESS_LOT_PATTERN =
  /(?:まとめ買い|ケース\s*(?:販売|単位|売り|入り)|1\s*ケース|\d+\s*(?:本|缶|袋|箱|個)\s*入り?\s*ケース|ケース\s*[（(]\s*\d+|(?:ml|g|kg|L)\s*ケース(?=[\s　（(]|$))/i;

export function isLotSaleName(name) {
  const text = normalizePackName(name);
  if (packInfoInternal(name).tier >= 3) return true;
  if (COUNTLESS_LOT_PATTERN.test(text)) return true;
  // 業務用12本 is a lot; 業務用1kg alone is just a big single pack.
  if (/業務用/.test(text) && packInfoInternal(name).count > 1) return true;
  return false;
}

export function isCaseSaleName(name) {
  // Any counted pack/lot (contents or lot) is not a bare single, and
  // countless lot markers (ケース販売, まとめ買い) are not singles either.
  return packInfoInternal(name).count > 1 || isLotSaleName(name);
}

function lotUnitPrice(hits, packCount, total, packUnit = '') {
  if (!(packCount > 1) || !Number.isFinite(total)) return null;
  if (hits.some((hit) => isLotSaleName(hit.name))) return Math.round(total / packCount);
  // 24+ drink/food packs were already treated as a case even without a
  // lot marker (24本入); contents units like 100枚入 must not divide.
  if (packCount >= 24 && ['本', '缶', '袋', '箱', '個', '食', 'パック'].includes(packUnit)) {
    return Math.round(total / packCount);
  }
  return null;
}

// The price of one JAN unit: for a lot-only result that is the derived
// per-unit figure, never the lot total. A lot whose count is unknown
// (ケース販売 with no 入数) has no derivable unit price: return null
// rather than letting the lot total into CSV amounts / discount bases.
export function singleUnitPrice(price) {
  if (!price) return null;
  if (!price.singleOnly && Number.isFinite(price.unitPrice) && price.unitPrice > 0) return price.unitPrice;
  if (price.lotUnknown) return null;
  return Number.isFinite(price.median) ? price.median : null;
}

const USED_ITEM_PATTERN = /(?:中古|\bUSED\b|ジャンク|再生品|リファービッシュ|訳あり中古)/i;

export function isUsedItemName(name) {
return USED_ITEM_PATTERN.test(String(name ?? ''));
}

export function isUsedHit(hit) {
if (!hit) return false;
if (hit.isUsed === true) return true;
if (String(hit.condition ?? '').toLowerCase() === 'used') return true;
return isUsedItemName(hit.name);
}

// Infer Japanese consumption tax rate (8% reduced vs 10% standard) only when
// an unambiguous pair of tax-excluded and tax-included prices is observed.
export function inferTaxRateFromPair(priceExclTax, priceInclTax) {
const excl = Number(priceExclTax);
const incl = Number(priceInclTax);
if (!Number.isFinite(excl) || !Number.isFinite(incl) || excl <= 0 || incl <= excl) return null;
const calc8 = [Math.floor(excl * 1.08), Math.round(excl * 1.08), Math.ceil(excl * 1.08)];
const calc10 = [Math.floor(excl * 1.10), Math.round(excl * 1.10), Math.ceil(excl * 1.10)];
const match8 = calc8.includes(incl);
const match10 = calc10.includes(incl);
if (match8 && !match10) return 8;
if (match10 && !match8) return 10;
return null;
}

// 100-yen shops price items in clean 100-yen (or 150-yen) tax-excluded steps,
// so tax-included amounts like 108/216/324 vs 110/220/330 uniquely reveal tax.
export function infer100YenShopTaxInfo(priceInclTax) {
const incl = Number(priceInclTax);
if (!Number.isFinite(incl) || incl <= 0 || incl > 2200) return { taxRate: null, priceExclTax: null };
if (incl % 108 === 0) return { taxRate: 8, priceExclTax: (incl / 108) * 100 };
if (incl % 110 === 0) return { taxRate: 10, priceExclTax: (incl / 110) * 100 };
if (incl === 162) return { taxRate: 8, priceExclTax: 150 };
if (incl === 165) return { taxRate: 10, priceExclTax: 150 };
return { taxRate: null, priceExclTax: null };
}

export function extractPageTaxInfo(html, priceInclTax = null) {
const text = htmlToText(html).normalize('NFKC');
let priceExclTax = null;
const exclPatterns = [
/(?:本体価格|税抜価格|税別価格|税抜|税別)\s*[:：]?\s*(?:¥|￥)?\s*(?<![0-9.])([0-9,]+)(?!\.[0-9])\s*円?/,
/(?:¥|￥)?\s*(?<![0-9.])([0-9,]+)(?!\.[0-9])\s*円\s*[（(]\s*(?:税抜|税別|本体)\s*[）)]/
];
for (const pattern of exclPatterns) {
const match = text.match(pattern);
if (match) {
const candidate = validRetailPrice(match[1].replace(/,/g, ''));
if (candidate && (!priceInclTax || candidate < priceInclTax)) {
priceExclTax = candidate;
break;
}
}
}
let taxRate = null;
if (priceExclTax && priceInclTax) {
taxRate = inferTaxRateFromPair(priceExclTax, priceInclTax);
}
if (!taxRate) {
const has8 = /(?:軽減税率対象|消費税\s*[:：]?\s*8%|税率\s*[:：]?\s*8%|税込\s*[（(]\s*8%\s*[）)]|8%\s*税込)/.test(text);
const has10 = /(?:消費税\s*[:：]?\s*10%|税率\s*[:：]?\s*10%|税込\s*[（(]\s*10%\s*[）)]|10%\s*税込)/.test(text);
if (has8 && !has10) taxRate = 8;
else if (has10 && !has8) taxRate = 10;
}
if (taxRate && !priceExclTax && Number.isFinite(priceInclTax) && priceInclTax > 0) {
priceExclTax = Math.round(priceInclTax / (1 + taxRate / 100));
}
return { taxRate, priceExclTax };
}

function roundTo10Yen(value) {
return Math.round(value / 10) * 10;
}

function medianOf(values) {
const sorted = [...values].sort((a, b) => a - b);
const mid = Math.floor(sorted.length / 2);
return sorted.length % 2 === 1? sorted[mid]: Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

// Smallest pack group wins (a 6-can pack JAN keeps its price over the
// 24-can case); contents packs beat lots at the same count, and groups
// are split by unit so 6缶パック and ×6箱 never mix into one median.
function dominantPackGroup(hits) {
  const groups = new Map();
  for (const hit of hits) {
    const packInfo = packInfoInternal(hit.name);
    const key = `${packInfo.count}:${packInfo.unit}`;
    const group = groups.get(key) || { packInfo, hits: [], tier: packInfo.tier };
    group.tier = Math.min(group.tier, packInfo.tier);
    group.hits.push(hit);
    groups.set(key, group);
  }
  return [...groups.values()].sort(
    (a, b) => a.packInfo.count - b.packInfo.count || a.tier - b.tier
  )[0];
}

export function summarizePrices(hits) {
const all = hits.filter((hit) => validRetailPrice(hit.price) !== null);
if (all.length === 0) return null;
const singles = all.filter((hit) =>!isCaseSaleName(hit.name));
if (singles.length >= 1) {
const prices = singles.map((hit) => hit.price);
return {
median: medianOf(prices),
min: Math.min(...prices),
max: Math.max(...prices),
count: singles.length,
singleOnly: true,
packCount: 1,
packUnit: '本',
unitPrice: null
};
}
const dominant = dominantPackGroup(all);
const prices = dominant.hits.map((hit) => hit.price);
const packCount = dominant.packInfo.count;
const packUnit = dominant.packInfo.unit || '本';
const median = medianOf(prices);
const unitPrice = lotUnitPrice(dominant.hits, packCount, median, packUnit);
return {
median,
min: Math.min(...prices),
max: Math.max(...prices),
count: dominant.hits.length,
singleOnly: false,
packCount,
packUnit,
unitPrice,
...(packCount <= 1 && !unitPrice && dominant.hits.some((hit) => isLotSaleName(hit.name))
  ? { lotUnknown: true }
  : {})
};
}

export function parseYahooHits(json, jan, strictJanMatch = false) {
const hits = Array.isArray(json?.hits)? json.hits: [];
return hits
.filter((hit) => (strictJanMatch ? String(hit.janCode ?? '') === jan : !hit.janCode || equivalentCodeForms(jan).includes(String(hit.janCode))))
.map((hit) => {
const parents = (Array.isArray(hit.parentBrands)? hit.parentBrands: [])
.map((entry) => String(entry?.name?? ''))
.filter((name) => name && name!== 'ブランド');
const maker = parents.length > 0? parents[parents.length - 1]: String(hit.brand?.name?? '');
const name = String(hit.name?? '');
const condition = String(hit.condition ?? '');
return {
name,
price: validRetailPrice(hit.price) ?? NaN,
brand: maker,
productBrand: String(hit.brand?.name ?? ''),
condition,
isUsed: condition.toLowerCase() === 'used' || isUsedItemName(name),
imageUrl: String(hit.image?.medium ?? hit.image?.small ?? ''),
url: String(hit.url ?? '')
};
})
.filter((hit) => hit.name);
}

export function parseRakutenHits(json, jan) {
const items = Array.isArray(json?.Items)? json.Items: [];
return items
.map((entry) => entry.Item?? entry)
.filter((item) => equivalentCodeForms(jan).some((form) => String(item.itemCaption?? '').includes(form) || String(item.itemName?? '').includes(form)))
.map((item) => {
const name = String(item.itemName?? '');
return {
name,
price: validRetailPrice(item.itemPrice) ?? NaN,
brand: '',
productBrand: '',
isUsed: isUsedItemName(name),
imageUrl: String(item.mediumImageUrls?.[0]?.imageUrl ?? item.smallImageUrls?.[0]?.imageUrl ?? '').replace('_ex=128x128', '_ex=300x300'),
url: String(item.itemUrl ?? '')
};
})
.filter((hit) => hit.name);
}

export function createThrottle(minIntervalMs) {
let queue = Promise.resolve();
let lastStartedAt = 0;
return function waitSlot() {
const run = queue.then(async () => {
const wait = Math.max(0, lastStartedAt + minIntervalMs - Date.now());
if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
lastStartedAt = Date.now();
});
queue = run.catch(() => {});
return run;
};
}

// Yahoo! and Rakuten both cap usage at 1 query/second per application ID.
const waitYahooSlot = createThrottle(1000);
const waitRakutenSlot = createThrottle(1000);
const waitAeonSlot = createThrottle(1000);
const waitPmdaSlot = createThrottle(1000);
const waitRetailSlots = {
  cando: createThrottle(1000),
  daiso: createThrottle(1000),
  watts: createThrottle(1000),
  askul: createThrottle(1000),
  monotaro: createThrottle(1000),
  sundrug: createThrottle(1000),
  tsuruha: createThrottle(1000),
  cainz: createThrottle(1000),
  aeonShop: createThrottle(1000),
  seiyu: createThrottle(1000),
  izumi: createThrottle(1000),
  sevenEleven: createThrottle(1000),
  famima: createThrottle(1000),
  bravePage: createThrottle(1000)
};

async function fetchJson(url, timeoutMs = 8000) {
const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs)});
if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).hostname}`);
return response.json();
}

export async function fetchYahooJan(jan, appId, fetchJsonFn = fetchJson) {
await waitYahooSlot();
const url = new URL('https://shopping.yahooapis.jp/ShoppingWebService/V3/itemSearch');
url.searchParams.set('appid', appId);
url.searchParams.set('jan_code', jan);
url.searchParams.set('results', '30');
const json = await fetchJsonFn(url.toString());
return parseYahooHits(json, jan, jan.startsWith('491'));
}


// --- Retail page price extraction ---
// A set/lot total must never be adopted as the unit price. Explicit
// per-unit spellings (¥110 / 1個, 110円/個, 1個あたり110円) win; a page
// that only shows a set total yields no price.
function validRetailPrice(value) {
  const price = Number(value);
  // A decimal amount (￥19.55 per piece) is not a yen price: rounding it
  // to 20 invents one. Only whole-yen amounts count (782.00 is fine).
  return Number.isInteger(price) && price >= 10 && price <= 1000000 ? price : null;
}
export function extractExplicitUnitPrice(text) {
  const normalized = String(text ?? '').replace(/&yen;/g, '¥').normalize('NFKC').replace(/,/g, '');
  // Capture decimals too: truncating ￥19.55 to 19 invents a price.
  const patterns = [
    /(?:¥|￥)\s*(\d+(?:\.\d+)?)\s*\/\s*1\s*(?:個|本|袋|枚|箱|パック|セット)(?![0-9])/,
    /(?:¥|￥)\s*(\d+(?:\.\d+)?)\s*\/\s*1(?![0-9A-Za-z個本袋枚箱パックセットgGｍlL])/,
    /(\d+(?:\.\d+)?)\s*円\s*\/\s*1?\s*(?:個|本|袋|枚|箱|パック)/,
    /1\s*(?:個|本|袋|枚|箱|パック)あたり\s*(?:¥|￥)?\s*(\d+(?:\.\d+)?)\s*円?/,
    /単価\s*[:：]?\s*(?:¥|￥)?\s*(?<![0-9.])(\d+(?:\.\d+)?)\s*円?/
  ];
  for (const pattern of patterns) {
    const price = validRetailPrice(normalized.match(pattern)?.[1]);
    if (price) return price;
  }
  return null;
}
export function extractSnippetPrice(text) {
  const explicit = extractExplicitUnitPrice(text);
  if (explicit) return explicit;
  const normalized = String(text ?? '').normalize('NFKC');
  // Set/lot context without an explicit per-unit price: the visible
  // amount is the lot total, not the JAN item's price.
  if (/1セット\s*\d+\s*(?:個|本|袋|枚)入|セット価格|ケース販売|まとめ買い/.test(normalized)) return null;
  // Scan amounts in order, capturing decimals whole so 19.55円 is
  // rejected as a decimal amount instead of matching its 55円 tail,
  // and skipping amounts that are not the product price (shipping,
  // list/reference price, coupon/discount, points) when they appear
  // before the real price in the snippet.
  for (const match of normalized.matchAll(/(?:[¥￥]\s*)?([0-9][0-9,]*(?:\.[0-9]+)?)\s*円|[¥￥]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/g)) {
    let before = normalized.slice(Math.max(0, match.index - 24), match.index);
    const after = normalized.slice(match.index + match[0].length, match.index + match[0].length + 16);
    // "送料無料 782円" states the real price; only the shipping phrase
    // itself must not make the amount look like a shipping fee.
    before = before.replace(/送料無料\s*で?\s*$/, '');
    // Non-price labels, allowing a few intervening words (送料は全国一律550円,
    // 希望小売価格（税込）1,320円, 参考価格：税込1,320円, 通常価格より500円お得).
    const isFinalPriceLabel = /(?:後価格|込み価格|込価格)\s*[:：]?\s*$/.test(before);
    // A label right after a previous amount (500円値引き 782円) belongs to
    // that amount, not to this one.
    const labelBelongsToPrevious = /円[^0-9円]{0,6}(?:値引き|割引|クーポン|還元|キャッシュバック)[^0-9円]{0,4}$/.test(before);
    if (!isFinalPriceLabel && !labelBelongsToPrevious && (
      /(?:送料|配送料|手数料|希望小売価格|参考小売価格|参考価格|通常販売価格|通常価格|メーカー価格|小売価格|定価|旧価格|改定前価格|クーポン額|割引額|値引き額|還元額|クーポン|値引き|割引|あたり)\s*(?:[:：]\s*)?(?:は[^0-9円]{0,5}|が|別|より|税込|無料まであと|まであと|（税込）|\(税込\))?\s*$/.test(before) ||
      /単価\s*(?:[（(][^）)]*[）)])?\s*[:：]?\s*$/.test(before)
    )) continue;
    if (/^\s*(?:OFF|off|引き|割引|値引き|クーポン|分ポイント|分のクーポン|分のポイント|相当|還元|キャッシュバック|ポイント|お得|以上で送料無料|購入で|\/\s*[0-9]+\s*(?:g|kg|ml|mL|L))/.test(after)) continue;
    const price = validRetailPrice((match[1] ?? match[2]).replace(/,/g, ''));
    if (price) return price;
  }
  return null;
}
function decodeHtmlEntities(text) {
  return String(text ?? '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&yen;/g, '¥').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
function htmlToText(html) {
  return decodeHtmlEntities(String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}
function metaContent(html, property) {
  const pattern = new RegExp('<meta[^>]+(?:property|name)=["\']' + property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\'][^>]+content=["\']([^"\']+)["\']', 'i');
  const reverse = new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']', 'i');
  return decodeHtmlEntities(String(html ?? '').match(pattern)?.[1] ?? String(html ?? '').match(reverse)?.[1] ?? '');
}
// First structured "price" that is not a list price or a foreign-currency
// amount. schema.org writes list prices as priceSpecification with
// priceType .../ListPrice, which can precede the selling price.
export function extractStructuredPrice(html) {
  const source = String(html ?? '');
  for (const match of source.matchAll(/"price"\s*:\s*"?([0-9][0-9,]*(?:\.[0-9]+)?)"?/g)) {
    // Only the enclosing object segment decides: a ListPrice specification
    // or a foreign currency in a neighbouring object must not taint (or
    // legitimise) this amount.
    const segStart = Math.max(source.lastIndexOf('{', match.index), source.lastIndexOf('}', match.index));
    const segEnd = source.indexOf('}', match.index + match[0].length);
    const segment = source.slice(segStart + 1, segEnd === -1 ? match.index + match[0].length + 160 : segEnd);
    if (/ListPrice/.test(segment)) continue;
    const currency = segment.match(/"priceCurrency"\s*:\s*"([A-Za-z]{3})"/)?.[1];
    if (currency && currency.toUpperCase() !== 'JPY') continue;
    const price = validRetailPrice(match[1].replace(/,/g, ''));
    if (price) return price;
  }
  return null;
}
export function extractPageUnitPrice(html, jan) {
  const text = htmlToText(html);
  if (jan && !String(html ?? '').includes(jan) && !text.includes(jan)) return null;
  const explicit = extractExplicitUnitPrice(text);
  if (explicit) return explicit;
  if (/1セット\s*\d+\s*(?:個|本|袋|枚)入|セット価格|ケース販売|まとめ買い/.test(text)) return null;
  const metaCurrency = metaContent(html, 'product:price:currency');
  const metaPrice = !metaCurrency || metaCurrency.toUpperCase() === 'JPY'
    ? validRetailPrice(metaContent(html, 'product:price:amount'))
    : null;
  if (metaPrice) return metaPrice;
  const jsonLdPrice = extractStructuredPrice(html);
  if (jsonLdPrice) return jsonLdPrice;
  const normalized = text.normalize('NFKC');
  const notListPrice = '(?<!希望小売\\s*|参考小売\\s*|参考\\s*|通常販売\\s*|通常\\s*|メーカー\\s*|小売\\s*|旧\\s*|改定前\\s*)';
  const labelled = normalized.match(new RegExp(notListPrice + '価格\\s*[:：]?\\s*(?:¥|￥)\\s*([0-9,]+)\\s*(?:円)?\\s*[（(]税込[）)]'))
    || normalized.match(new RegExp('(?:税込価格|(?<!通常)販売価格|' + notListPrice + '価格|売価)\\s*[:：]?\\s*([0-9,]+)\\s*円'));
  return labelled ? validRetailPrice(labelled[1].replace(/,/g, '')) : null;
}
// Monotaro's CDN rejects non-browser user agents with HTTP 403 (verified
// 2026-12-26 from GCP), and Askul started returning 403 from GCP on
// 2026-12-29 while the same code worked from CT100, so both fetchers send
// a browser UA like the other personal-use helpers. Request volume stays
// at one search per lookup.
// 2026-12-31: Askul also 403s from CT100 (same home line where the user's
// PC browser opens it fine), so the block is on the bot's request shape,
// not the line IP. The old UA was Chrome 131 while stable is 159 — a
// two-year-old browser is itself a bot signal — and the request carried
// no Sec-Fetch-*, Referer, or Cookie headers. Keep the UA near current
// stable and send a full browser navigation header set.
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
export function browserNavigationHeaders({ referer = null, cookie = null } = {}) {
  const headers = {
    'User-Agent': BROWSER_USER_AGENT,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
    'Sec-CH-UA': '"Google Chrome";v="159", "Chromium";v="159", "Not?A_Brand";v="24"',
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': '"Windows"',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': referer ? 'same-origin' : 'none',
    'Sec-Fetch-User': '?1',
    'Upgrade-Insecure-Requests': '1'
  };
  if (referer) headers.Referer = referer;
  if (cookie) headers.Cookie = cookie;
  return headers;
}

// Observability + 403 cooldown for the preferred retailers (2026-12-31).
// Before this, a source failure was swallowed with no record of whether it
// was HTTP 403, a timeout, or a parse miss, and every lookup re-hit a
// blocking site, which can only extend the restriction. On HTTP 403/429
// the source is rested for a cooldown and lookups fail fast (still marked
// transient, so mall prices are not cached as final).
export const RETAIL_COOLDOWN_MS = 30 * 60 * 1000;
const retailCooldownUntil = new Map();
export function classifySourceError(error) {
  const message = String(error?.message ?? error ?? '');
  const http = message.match(/HTTP (\d{3})/);
  if (http) return 'http-' + http[1];
  if (/cooldown/i.test(message)) return 'cooldown';
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || /timed? ?out|aborted/i.test(message)) return 'timeout';
  if (/too large|cross-host|unsupported protocol/i.test(message)) return 'fetch-error';
  return 'error';
}
export function retailCooldownRemainingMs(source, now = Date.now()) {
  return Math.max(0, (retailCooldownUntil.get(source) ?? 0) - now);
}
export function noteRetailSourceError(source, error, now = Date.now()) {
  const status = classifySourceError(error);
  if (status === 'http-403' || status === 'http-429') {
    retailCooldownUntil.set(source, now + RETAIL_COOLDOWN_MS);
  }
  return status;
}
export function assertRetailNotCoolingDown(source, now = Date.now()) {
  const remaining = retailCooldownRemainingMs(source, now);
  if (remaining > 0) {
    throw new Error(source + ' cooldown (' + Math.ceil(remaining / 60000) + ' min left)');
  }
}
export function resetRetailCooldownForTests() {
  retailCooldownUntil.clear();
}
async function fetchTextLimited(url, fetchTextFn = null, maxBytes = 1000000, extraHeaders = {}, options = {}) {
  if (fetchTextFn) {
    const text = await fetchTextFn(url, extraHeaders);
    return String(text ?? '').slice(0, maxBytes);
  }
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
  const response = await fetch(url, {
    headers: { Accept: 'text/html,application/json,*/*', 'User-Agent': 'discord-printer-bot-jan/1.0 (personal use)', ...extraHeaders },
    redirect: 'follow',
    signal: AbortSignal.timeout(8000)
  });
  // Let callers keep session cookies like a browser would (Set-Cookie on
  // the search response carried into the product page request).
  options.onResponseHeaders?.(response.headers);
  if (!response.ok) {
    // Keep the WAF's fingerprint (Server header + body head) on the error
    // so a 403 can be told apart by which layer issued it, instead of
    // being swallowed as a bare status (2026-12-31 Askul diagnosis).
    const error = new Error('HTTP ' + response.status + ' for ' + parsed.hostname);
    error.httpStatus = response.status;
    error.serverHeader = response.headers.get('server') ?? '';
    error.bodySnippet = htmlToText((await response.text().catch(() => '')).slice(0, 4000)).slice(0, 300);
    throw error;
  }
  const finalHost = new URL(response.url || url).hostname;
  if (finalHost !== parsed.hostname) throw new Error('cross-host redirect for ' + parsed.hostname);
  if (!response.body) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel(); throw new Error('response too large for ' + parsed.hostname); }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
}
function isBlockedRetailHost(url) {
  try {
    const host = new URL(url).hostname;
    return host.endsWith('.go.jp') || host === 'go.jp' || host === 'monolog.r-n-i.jp' ||
      host === 'barcode.xyz' || host.endsWith('.barcode.xyz');
  } catch { return true; }
}
export async function enrichBraveHitPrice(hit, jan, fetchTextFn = null) {
  if (!hit || hit.price || !hit.url || isBlockedRetailHost(hit.url)) return hit;
  await waitRetailSlots.bravePage();
  const html = await fetchTextLimited(hit.url, fetchTextFn);
  const price = extractPageUnitPrice(html, jan);
  if (!price) return hit;
  const taxInfo = extractPageTaxInfo(html, price);
  return { ...hit, price, priceExclTax: taxInfo.priceExclTax, taxRate: taxInfo.taxRate };
}
export function parseShopifyProductJson(json, jan, url) {
  if (!json || typeof json !== 'object') return [];
  const body = String(json.body_html ?? '');
  const variants = Array.isArray(json.variants) ? json.variants : [];
  const barcodeVariant = variants.find((entry) => String(entry?.barcode ?? '') === jan);
  // A JAN that only appears in the body does not say which variant it is;
  // adopting the first variant's price would invent the JAN item's price.
  const variant = barcodeVariant ??
    (String(json.handle ?? '') === jan || variants.length === 1 ? variants[0] : null);
  const identified = String(json.handle ?? '') === jan || body.includes(jan) || Boolean(barcodeVariant);
  if (!identified || !json.title || variants.length === 0) return [];
  // Shopify Ajax product JSON prices are in the currency subunit (sen).
  const price = variant ? validRetailPrice(Number(variant.price) / 100) : null;
  const image = String(json.featured_image ?? json.images?.[0] ?? '');
  const is100YenShop = /daisonet\.com|watts-online\.jp|cando-web\.co\.jp/i.test(String(url ?? ''));
  const taxInfo = is100YenShop ? infer100YenShopTaxInfo(price) : extractPageTaxInfo(body, price);
  return [{
    name: String(json.title),
    price,
    priceExclTax: taxInfo.priceExclTax,
    taxRate: taxInfo.taxRate,
    brand: String(json.vendor ?? ''),
    productBrand: '',
    imageUrl: image.startsWith('//') ? 'https:' + image : image,
    url
  }];
}
export function parseCanDoHtml(html, jan, url) {
  const text = htmlToText(html);
  if (!text.includes(jan) && !String(html ?? '').includes(jan)) return [];
  let name = metaContent(html, 'og:title') ||
    decodeHtmlEntities(String(html ?? '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '') ?? '') ||
    decodeHtmlEntities(String(html ?? '').match(/<title>([^<]+)<\/title>/i)?.[1] ?? '');
  name = name.split(/[|｜]/)[0].replace(/\s+/g, ' ').trim();
  if (!name) return [];
  const price = extractPageUnitPrice(html, jan);
  const pageTax = extractPageTaxInfo(html, price);
  const shopTax = pageTax.taxRate ? pageTax : infer100YenShopTaxInfo(price);
  return [{
    name,
    price,
    priceExclTax: shopTax.priceExclTax,
    taxRate: shopTax.taxRate,
    brand: 'Can★Do',
    productBrand: '',
    imageUrl: metaContent(html, 'og:image'),
    url
  }];
}
export function parseAskulSearchHtml(html) {
  const codes = [];
  for (const match of String(html ?? '').matchAll(/"itemIdList":\[([^\]]*)\]/g)) {
    for (const code of match[1].matchAll(/"([A-Za-z0-9]+)"/g)) {
      if (!codes.includes(code[1])) codes.push(code[1]);
      if (codes.length >= 5) break;
    }
  }
  for (const match of String(html ?? '').matchAll(/href=["'](?:https?:\/\/[^"']*)?\/p\/([A-Za-z0-9]+)\/?(?:\?[^"']*)?["']/g)) {
    if (!codes.includes(match[1])) codes.push(match[1]);
    if (codes.length >= 5) break;
  }
  return codes;
}
export function parseAskulProductHtml(html, jan, url) {
  const text = htmlToText(html);
  // When the page states a JANコード label, it must match exactly; a JAN
  // that only appears in related-product areas is not this product.
  const labelledJan = text.match(/JANコード\s*[:：]\s*(\d{8,14})/)?.[1];
  if (labelledJan ? labelledJan !== jan : (!text.includes(jan) && !String(html ?? '').includes(jan))) return [];
  let name = '';
  const jsonLdName = String(html ?? '').match(/"@type"\s*:\s*"Product"[\s\S]*?"name"\s*:\s*"([^"]+)"/)?.[1];
  name = decodeHtmlEntities(jsonLdName || metaContent(html, 'og:title') ||
    String(html ?? '').match(/<title>([^<]+)<\/title>/i)?.[1] || '');
  name = name.split(/\s*[-–—]\s*アスクル/)[0].replace(/\s+/g, ' ').trim();
  if (!name) return [];
  const salesUnit = text.match(/販売単位\s*[:：]?\s*([^\s]+(?:（[^）]+）)?)/)?.[1] ?? '';
  const lotMatch = (salesUnit + ' ' + name).match(/1(?:箱|ケース|セット)\s*[（(]\s*(\d+)\s*(?:本|個|袋|枚)入/);
  let price = null;
  if (lotMatch && Number(lotMatch[1]) > 1) {
    // The JAN item is sold here only as a box/set lot: only an explicit
    // per-item price counts, never the lot total.
    price = extractExplicitUnitPrice(text);
  } else {
    // The sales unit itself is the JAN item (e.g. 1袋（40個入）), so its
    // total is the price. The page's 1個あたり amount is per piece inside
    // the pack and must not win (￥19.55/個 vs ￥782/袋).
    // Spec table: 販売単位 1袋（40個入） サイズ 12oz 価格 ￥782（税込）
    // (希望小売価格 earlier on the page must not match, hence the
    // 販売単位 anchor with no ￥ in between.)
    price = validRetailPrice(
      text.match(/販売単位[^￥]{0,80}?(?<!希望小売|参考|通常|メーカー)価格\s*￥\s*([0-9,]+)\s*[（(]税込[）)]/)?.[1]?.replace(/,/g, ''));
    if (!price) {
      price = validRetailPrice(
        String(html ?? '').match(/"@type"\s*:\s*"Product"[\s\S]*?"price"\s*:\s*"?([0-9]+(?:\.[0-9]+)?)"?/)?.[1]);
    }
    if (!price) {
      // 販売単位：1袋（40個入） ￥334 （税込） — the first tax-included
      // amount after the sales unit, before any bulk-discount tiers.
      const unitIndex = text.indexOf('販売単位');
      const afterUnit = unitIndex >= 0 ? text.slice(unitIndex, unitIndex + 160) : '';
      for (const match of afterUnit.matchAll(/￥\s*([0-9,]+)\s*[（(]税込[）)]/g)) {
        const beforeAmount = afterUnit.slice(Math.max(0, match.index - 14), match.index);
        if (/(?:希望小売価格|参考価格|通常価格|送料)\s*$/.test(beforeAmount)) continue;
        price = validRetailPrice(match[1].replace(/,/g, ''));
        if (price) break;
      }
    }
  }
  const taxInfo = price ? extractPageTaxInfo(html, price) : { taxRate: null, priceExclTax: null };
  // Only an explicit メーカー label counts as the maker; never infer it
  // from the product-name surface.
  const brand = text.match(/メーカー\s*[:：]\s*([^\s／]+)\s*／\s*型番/)?.[1] ?? '';
  return [{
    name,
    price,
    priceExclTax: taxInfo.priceExclTax,
    taxRate: taxInfo.taxRate,
    brand,
    productBrand: '',
    imageUrl: metaContent(html, 'og:image'),
    url
  }];
}
async function fetchShopifyJan(url, jan, fetchTextFn) {
  const text = await fetchTextLimited(url, fetchTextFn);
  return parseShopifyProductJson(JSON.parse(text), jan, url.replace(/\.js$/, ''));
}
export async function fetchCanDoJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.cando();
  const url = 'https://ec.cando-web.co.jp/item/' + jan;
  try {
    return parseCanDoHtml(await fetchTextLimited(url, fetchTextFn), jan, url);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}
export async function fetchDaisoJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.daiso();
  try {
    return await fetchShopifyJan('https://jp.daisonet.com/products/' + jan + '.js', jan, fetchTextFn);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}

export function parseWattsSearchHtml(html, jan) {
  const hits = [];
  const source = String(html ?? '');
  let index = 0;
  while ((index = source.indexOf('searchResult.push(', index)) >= 0) {
    const start = source.indexOf('{', index);
    if (start < 0) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}' && --depth === 0) { end = i; break; }
    }
    if (end < 0) break;
    try {
      const product = JSON.parse(source.slice(start, end + 1));
      hits.push(...parseShopifyProductJson(product, jan, `https://watts-online.jp/products/${product.handle ?? ''}`));
    } catch { /* ignore malformed embedded JSON */ }
    index = end + 1;
  }
  return hits;
}

export async function fetchWattsJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.watts();
  const searchUrl = 'https://watts-online.jp/search?type=product&q=' + encodeURIComponent(jan);
  const html = await fetchTextLimited(searchUrl, fetchTextFn);
  const embedded = parseWattsSearchHtml(html, jan);
  if (embedded.length) return embedded;
  const handles = [];
  for (const match of html.matchAll(/\/products\/([0-9]+)/g)) {
    if (!handles.includes(match[1])) handles.push(match[1]);
    if (handles.length >= 5) break;
  }
  for (const handle of handles) {
    try {
      const hits = await fetchShopifyJan('https://watts-online.jp/products/' + handle + '.js', jan, fetchTextFn);
      if (hits.length) return hits;
    } catch (error) {
      if (!/HTTP 404/.test(String(error?.message ?? error))) throw error;
    }
  }
  return [];
}
// Session cookies Askul sets, carried across lookups like a returning
// browser. A cookieless client that only ever deep-links search and
// product pages is exactly the shape WAF bot rules flag (2026-12-31).
const askulCookieJar = new Map();
export function noteAskulResponseHeaders(headers) {
  const setCookies = typeof headers?.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers?.get?.('set-cookie')].filter(Boolean);
  for (const entry of setCookies) {
    const pair = String(entry).split(';')[0];
    const eq = pair.indexOf('=');
    if (eq > 0) askulCookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}
export function askulCookieHeader() {
  return [...askulCookieJar].map(([name, value]) => name + '=' + value).join('; ') || null;
}
export function resetAskulCookiesForTests() {
  askulCookieJar.clear();
}
export async function fetchAskulJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  assertRetailNotCoolingDown('アスクル');
  await waitRetailSlots.askul();
  const searchUrl = 'https://www.askul.co.jp/ksearch/?fluxSearch=ON&searchWord=' + encodeURIComponent(jan);
  let codes;
  try {
    codes = parseAskulSearchHtml(await fetchTextLimited(
      searchUrl, fetchTextFn, 1000000,
      browserNavigationHeaders({ cookie: askulCookieHeader() }),
      { onResponseHeaders: noteAskulResponseHeaders }
    )).slice(0, 5);
  } catch (error) {
    noteRetailSourceError('アスクル', error);
    throw error;
  }
  const hits = [];
  let firstError = null;
  for (const code of codes) {
    // Space product fetches like the search slot and stop at the first
    // priced hit: fetching all five candidates back-to-back made one JAN
    // lookup up to six rapid requests (2026-12-31).
    await waitRetailSlots.askul();
    const url = 'https://www.askul.co.jp/p/' + code + '/';
    try {
      hits.push(...parseAskulProductHtml(await fetchTextLimited(
        url, fetchTextFn, 1000000,
        browserNavigationHeaders({ referer: searchUrl, cookie: askulCookieHeader() }),
        { onResponseHeaders: noteAskulResponseHeaders }
      ), jan, url));
    } catch (error) {
      // One failing product page (timeout, oversize, 404) must not discard
      // the hits already collected from the other candidates. A 403/429
      // still starts the cooldown and stops further product fetches.
      firstError ??= error;
      const status = noteRetailSourceError('アスクル', error);
      if (status === 'http-403' || status === 'http-429') break;
      continue;
    }
    if (hits.some((hit) => hit.price)) break;
  }
  if (!hits.length && firstError) throw firstError;
  hits.sort((a, b) => Number(Boolean(b.price)) - Number(Boolean(a.price)));
  return hits.length ? [hits[0]] : [];
}

export function parseMonotaroSearchHtml(html) {
  const paths = [];
  for (const match of String(html ?? '').matchAll(/href=["'](?:https?:\/\/www\.monotaro\.com)?\/(g\/[0-9]+\/|p\/[0-9]+\/[0-9]+\/)(?:\?[^"']*)?["']/g)) {
    if (!paths.includes(match[1])) paths.push(match[1]);
    if (paths.length >= 5) break;
  }
  return paths;
}
export function parseMonotaroProductHtml(html, jan, url) {
  const text = htmlToText(html);
  // Adopt only when the page's explicit JANコード label matches; a JAN in
  // related products or recommendations is not this product.
  const labelledJan = text.match(/JANコード\s*[:：]?\s*(\d{8,14})/)?.[1];
  if (labelledJan !== jan) return [];
  let name = decodeHtmlEntities(metaContent(html, 'og:title') ||
    String(html ?? '').match(/<title>([^<]+)<\/title>/i)?.[1] || '');
  name = name.replace(/\s*【通販モノタロウ】\s*$/, '').replace(/\s+/g, ' ').trim();
  if (!name) return [];
  // Price table rows read: 参考基準価格 ￥<税別> ￥<税込> (税込). Adopt the
  // tax-included amount only when every row agrees; with several variants
  // at different prices the JAN's row cannot be identified from text alone.
  const pricePairs = [...text.matchAll(/￥\s*([0-9,]+)\s*￥\s*([0-9,]+)\s*\(税込\)/g)]
    .map((match) => ({
      excl: validRetailPrice(match[1].replace(/,/g, '')),
      incl: validRetailPrice(match[2].replace(/,/g, ''))
    }))
    .filter((pair) => pair.excl && pair.incl && pair.excl < pair.incl);
  const uniquePrices = [...new Set(pricePairs.map((pair) => pair.incl))];
  const price = uniquePrices.length === 1 ? uniquePrices[0] : null;
  // Tax info comes only from the same price pair, never from unrelated
  // 税別 amounts elsewhere on the page (e.g. the free-shipping threshold).
  const pair = price ? pricePairs.find((entry) => entry.incl === price) : null;
  const taxRate = pair ? inferTaxRateFromPair(pair.excl, pair.incl) : null;
  const taxInfo = { taxRate, priceExclTax: taxRate ? pair.excl : null };
  // Only explicit ブランド／メーカー labels count as the maker.
  const brand = text.match(/ブランド\s*[:：]\s*([^・\s]+)/)?.[1]
    ?? text.match(/メーカー\s*[:：]\s*([^\s／・]+)/)?.[1] ?? '';
  return [{
    name,
    price,
    priceExclTax: taxInfo.priceExclTax,
    taxRate: taxInfo.taxRate,
    brand,
    productBrand: '',
    imageUrl: metaContent(html, 'og:image'),
    url
  }];
}
export async function fetchMonotaroJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  assertRetailNotCoolingDown('モノタロウ');
  await waitRetailSlots.monotaro();
  const headers = { 'User-Agent': BROWSER_USER_AGENT, 'Accept-Language': 'ja' };
  const searchUrl = 'https://www.monotaro.com/s/q-' + encodeURIComponent(jan) + '/';
  let paths;
  try {
    paths = parseMonotaroSearchHtml(await fetchTextLimited(searchUrl, fetchTextFn, 1000000, headers));
  } catch (error) {
    noteRetailSourceError('モノタロウ', error);
    throw error;
  }
  const hits = [];
  let firstError = null;
  for (const path of paths) {
    const url = 'https://www.monotaro.com/' + path;
    try {
      hits.push(...parseMonotaroProductHtml(await fetchTextLimited(url, fetchTextFn, 1000000, headers), jan, url));
    } catch (error) {
      firstError ??= error;
      const status = noteRetailSourceError('モノタロウ', error);
      if (status === 'http-403' || status === 'http-429') break;
      continue;
    }
  }
  if (!hits.length && firstError) throw firstError;
  hits.sort((a, b) => Number(Boolean(b.price)) - Number(Boolean(a.price)));
  return hits.length ? [hits[0]] : [];
}

// Retail sites whose product URL is the JAN itself (verified 2026-12-07).
export async function fetchSundrugJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.sundrug();
  try {
    return await fetchShopifyJan('https://sundrug-online.com/products/' + jan + '.js', jan, fetchTextFn);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}
const GENERIC_SITE_TITLE_PATTERN = /^(?:楽天全国スーパー|楽天西友ネットスーパー|西友ネットスーパー|おうちでイオン|イオンネットスーパー|カインズホーム?|ツルハドラッグ|サンドラッグ|アスクル|ダイソーネットストア|キャンドゥ|ワッツオンライン|エラー|ページが見つかりません|お探しのページ|ご指定のページ|Not Found|404|ログイン|メンテナンス)(?:[\s　|｜\-–—]|$)/i;

export function parseOgProductHtml(html, jan, url) {
  const text = String(html ?? '');
  if (!text.includes(jan)) return [];
  let name = decodeHtmlEntities(metaContent(html, 'og:title') ||
    text.match(/itemprop="name"[^>]*>([^<]+)/)?.[1] ||
    text.match(/<title>([^<]+)<\/title>/i)?.[1] || '');
  if (/ゆめデリバリー/.test(name)) {
    name = decodeHtmlEntities(text.match(/<title>([^<]+)<\/title>/i)?.[1] || '')
      .replace(/^.*?ネットスーパー/, '').replace(/:\s*[^:]+$/, '');
  }
  name = name.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
  name = name.replace(/^【カインズ】/, '').split(/\s*[-–—|｜]\s*(?:メーカー別|通販|ホームセンター|西友|楽天)/)[0].replace(/\s+/g, ' ').trim();
  if (!name || GENERIC_SITE_TITLE_PATTERN.test(name) || /身近なスーパーがネットスーパーで便利に/.test(name)) return [];
  let finalPrice = null;
  for (const match of text.matchAll(/"final_price"\s*:\s*"?([0-9][0-9,]*(?:\.[0-9]+)?)/g)) {
    const beforeAmount = text.slice(Math.max(0, match.index - 48), match.index);
    if (/(?:shipping|送料)[^}]*$/i.test(beforeAmount)) continue;
    finalPrice = validRetailPrice(match[1].replace(/,/g, ''));
    if (finalPrice) break;
  }
  const itempropCurrency = text.match(/itemprop="priceCurrency"[^>]*content="([A-Za-z]{3})"/)?.[1];
  const itempropPrice = !itempropCurrency || itempropCurrency.toUpperCase() === 'JPY'
    ? validRetailPrice(text.match(/itemprop="price"[^>]*content="([0-9,]+(?:\.[0-9]+)?)"/)?.[1]?.replace(/,/g, ''))
    : null;
  const price = finalPrice || extractStructuredPrice(html) || itempropPrice || extractPageUnitPrice(html, jan);
  const imageUrl = metaContent(html, 'og:image');
  // SPA/soft-404 shells echo the JAN in og:url/canonical while serving a generic
  // site OGP banner and no product price or Product schema.
  if (!price && /\/img\/ogp\.(?:png|jpe?g)$/i.test(imageUrl) && !/"@type"\s*:\s*"Product"|itemprop="name"/i.test(text)) {
    return [];
  }
  const taxInfo = price ? extractPageTaxInfo(html, price) : { taxRate: null, priceExclTax: null };
  return [{ name, price, priceExclTax: taxInfo.priceExclTax, taxRate: taxInfo.taxRate, brand: '', productBrand: '', imageUrl, url }];
}
export async function fetchTsuruhaJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.tsuruha();
  const url = 'https://shop.tsuruha.co.jp/catalogsearch/result/?q=' + jan;
  const html = await fetchTextLimited(url, fetchTextFn);
  // A hit redirects to the product page; a miss stays on search results.
  if (!/itemprop="name"/.test(html)) return [];
  return parseOgProductHtml(html, jan, url);
}
export async function fetchCainzJan(jan, fetchTextFn = null) {
  if (jan.length !== 13) return [];
  await waitRetailSlots.cainz();
  const url = 'https://www.cainz.com/g/' + jan + '.html';
  try {
    return parseOgProductHtml(await fetchTextLimited(url, fetchTextFn), jan, url);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}
async function fetchOgRetailJan(jan, fetchTextFn, slot, url) {
  if (jan.length !== 13) return [];
  await slot();
  try {
    return parseOgProductHtml(await fetchTextLimited(url, fetchTextFn), jan, url);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}
// おうちでイオン: product URL is <14-digit store code><JAN>.html
export function fetchAeonShopJan(jan, fetchTextFn = null) {
  const store = '01050000017340';
  return fetchOgRetailJan(jan, fetchTextFn, waitRetailSlots.aeonShop,
    'https://shop.aeon.com/netsuper/' + store + '/' + store + jan + '.html');
}
export function fetchSeiyuJan(jan, fetchTextFn = null) {
  return fetchOgRetailJan(jan, fetchTextFn, waitRetailSlots.seiyu,
    'https://netsuper.rakuten.co.jp/seiyu/item/' + jan + '/');
}

// Seven-Eleven Japan (sej.co.jp): product pages for FF/daily items are addressed
// by the 6-digit code (<dept2><item4>), matching digits 2-7 of S-company JAN-13.
export function parseSevenElevenHtml(html, itemCode, url) {
  const text = String(html ?? '');
  if (!text || /ページが見つかりません/.test(text)) return [];
  const rawName = decodeHtmlEntities(
    metaContent(html, 'og:title') ||
    text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '') ||
    ''
  ).replace(/\s*[|｜]\s*セブン[‐\-]イレブン.*$/, '').replace(/\s+/g, ' ').trim();
  if (!rawName || GENERIC_SITE_TITLE_PATTERN.test(rawName)) return [];
  const plain = htmlToText(text).normalize('NFKC');
  const priceMatch = plain.match(/(?<![0-9.])([0-9,]+)\s*円\s*[（(]\s*税込\s*([0-9,]+(?:\.[0-9]+)?)\s*円\s*[）)]/);
  let priceExclTax = null;
  let price = null;
  let taxRate = null;
  if (priceMatch) {
    priceExclTax = validRetailPrice(priceMatch[1].replace(/,/g, ''));
    const inclFloat = Number(priceMatch[2].replace(/,/g, ''));
    price = Number.isFinite(inclFloat) && inclFloat >= 10 && inclFloat <= 1000000 ? Math.floor(inclFloat) : null;
    if (priceExclTax && Number.isFinite(inclFloat)) {
      const ratio = inclFloat / priceExclTax;
      if (Math.abs(ratio - 1.08) < 0.005) taxRate = 8;
      else if (Math.abs(ratio - 1.10) < 0.005) taxRate = 10;
      else if (price) taxRate = inferTaxRateFromPair(priceExclTax, price);
    }
  }
  if (!price) price = extractPageUnitPrice(html, null);
  const imageMatch = text.match(new RegExp(`https://[^"'\\s>]+/item-image/${itemCode}/[^"'\\s>]+`, 'i'))
    || text.match(/https:\/\/[^"'\s>]+\/item-image\/\d{6}\/[^"'\s>]+/i);
  const imageUrl = imageMatch ? imageMatch[0] : '';
  return [{
    name: rawName,
    price: price ?? NaN,
    priceExclTax,
    taxRate,
    brand: 'セブン-イレブン',
    productBrand: '',
    imageUrl,
    url
  }];
}

export async function fetchSevenElevenJan(jan, fetchTextFn = null) {
  const sCompany = decodeSCompanyCode(jan);
  if (!sCompany) return [];
  const itemCode = sCompany.departmentCode + sCompany.itemCode;
  await waitRetailSlots.sevenEleven();
  const url = 'https://www.sej.co.jp/products/a/item/' + itemCode + '/';
  try {
    return parseSevenElevenHtml(await fetchTextLimited(url, fetchTextFn), itemCode, url);
  } catch (error) {
    if (/HTTP 404/.test(String(error?.message ?? error))) return [];
    throw error;
  }
}

// FamilyMart Japan (family.co.jp): FF/daily in-store barcodes use
// 20 + 7-digit item code + 3-digit expiry/batch + CD, and product pages live at
// https://www.family.co.jp/goods/<category>/<7-digit-item-code>.html.
const FAMIMA_FF_CATEGORIES = {
  '041': ['omusubi'],
  '042': ['omusubi'],
  '051': ['sushi'],
  '061': ['obento'],
  '073': ['obento'],
  '081': ['noodle'],
  '082': ['pasta', 'noodle'],
  '084': ['noodle'],
  '091': ['sandwich'],
  '092': ['sandwich'],
  '097': ['sandwich'],
  '113': ['sidedishes'],
  '114': ['sidedishes'],
  '115': ['sidedishes'],
  '116': ['sidedishes'],
  '117': ['sidedishes'],
  '121': ['salad'],
  '122': ['salad'],
  '125': ['salad'],
  '151': ['bread'],
  '152': ['bread'],
  '153': ['bread'],
  '191': ['dessert'],
  '194': ['dessert'],
  '195': ['dessert']
};

export function decodeFamimaFfCode(jan) {
  const code = String(jan ?? '');
  if (!/^20\d{11}$/.test(code) || !isValidJanCheckDigit(code)) return null;
  if (priceCheckDigit4(code.slice(8, 12)) === Number(code[7]) && Number(code.slice(8, 12)) > 0) return null;
  const itemCode = code.slice(2, 9);
  const categories = FAMIMA_FF_CATEGORIES[itemCode.slice(0, 3)];
  if (!categories) return null;
  return { itemCode, categories };
}

export function parseFamimaFfHtml(html, itemCode, url) {
  const text = String(html ?? '');
  if (!text || /お探しのページは見つかりませんでした|ページが見つかりません/.test(text)) return [];
  const rawName = decodeHtmlEntities(
    metaContent(html, 'og:title') ||
    text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '') ||
    ''
  ).replace(/\s*[|｜]\s*商品情報.*$/, '').replace(/\s+/g, ' ').trim();
  if (!rawName || GENERIC_SITE_TITLE_PATTERN.test(rawName)) return [];
  const plain = htmlToText(text).normalize('NFKC');
  const priceMatch = plain.match(/(?<![0-9.])([0-9,]+)\s*円\s*[（(]\s*税込\s*([0-9,]+)\s*円\s*[）)]/);
  let priceExclTax = null;
  let price = null;
  let taxRate = null;
  if (priceMatch) {
    priceExclTax = validRetailPrice(priceMatch[1].replace(/,/g, ''));
    price = validRetailPrice(priceMatch[2].replace(/,/g, ''));
    if (priceExclTax && price) taxRate = inferTaxRateFromPair(priceExclTax, price);
  }
  if (!price) price = extractPageUnitPrice(html, null);
  const ogImage = metaContent(html, 'og:image');
  const imageUrl = ogImage && ogImage.includes(itemCode) ? ogImage : (ogImage || '');
  return [{
    name: rawName,
    price: price ?? NaN,
    priceExclTax,
    taxRate,
    brand: 'ファミリーマート',
    productBrand: '',
    imageUrl,
    url
  }];
}

export async function fetchFamimaFfJan(jan, fetchTextFn = null) {
  const famima = decodeFamimaFfCode(jan);
  if (!famima) return [];
  for (const category of famima.categories) {
    await waitRetailSlots.famima();
    const url = `https://www.family.co.jp/goods/${category}/${famima.itemCode}.html`;
    try {
      const hits = parseFamimaFfHtml(await fetchTextLimited(url, fetchTextFn), famima.itemCode, url);
      if (hits.length) return hits;
    } catch (error) {
      if (!/HTTP 404/.test(String(error?.message ?? error))) throw error;
    }
  }
  return [];
}

export function parseBraveResults(json, jan) {
const results = Array.isArray(json?.web?.results) ? json.web.results : [];
const blockedHost = (url) => {
try {
const host = new URL(url).hostname;
return host.endsWith('.go.jp') || host === 'go.jp' || host === 'monolog.r-n-i.jp' ||
host === 'barcode.xyz' || host.endsWith('.barcode.xyz') || host === 'matome-search.com' || /file-download/.test(url);
} catch {
return true;
}
};
const storePrefixes = [
'おうちでイオン イオンネットスーパー', 'イオンネットスーパー', 'おうちでイオン',
'楽天市場', 'Yahoo!ショッピング', 'Amazon.co.jp', 'ヨドバシ.com', 'ビックカメラ.com',
'セブンネットショッピング', 'LOHACO', 'アスクル', 'イトーヨーカドーネットスーパー', 'コストコ'
];
const candidates = [];
for (const [index, result] of results.entries()) {
const url = String(result.url ?? '');
if (!url || blockedHost(url)) continue;
const rawTitle = String(result.title ?? '').replace(/<[^>]+>/g, '');
const description = String(result.description ?? '').replace(/<[^>]+>/g, '');
const text = rawTitle + ' ' + description;
const codeForms = equivalentCodeForms(jan);
const exactInText = codeForms.some((form) => text.includes(form));
const exactInUrl = codeForms.some((form) => url.includes(form));
if (!exactInText && !exactInUrl) continue;
let price = extractSnippetPrice(text);
const titleParts = rawTitle.split(/\s*[|｜]\s*/).filter(Boolean);
// Some shops put their own name first: "楽天ビック | バンダイ｜BANDAI ...".
let shopFirst = false;
while (titleParts.length > 1 && /^(楽天ビック|楽天市場|ビックカメラ(\.com)?|ヨドバシ\.com|Amazon(\.co\.jp)?|Yahoo!ショッピング|アスクル|ダイソー|セリア|キャンドゥ|ワッツ|イオンネットスーパー|ネットで楽宅便)$/i.test(titleParts[0].trim())) { titleParts.shift(); shopFirst = true; }
let name = (shopFirst ? titleParts.join(' ') : (titleParts[0] ?? ''))
.replace(/^Amazon\.co\.jp\s*[:：]\s*/i, '')
.replace(/\s*[-–—]\s*(楽天市場|Yahoo!ショッピング|Amazon|ヨドバシ\.com|ビックカメラ\.com).*$/i, '')
.replace(/\s*[:：]\s*(食品・飲料・お酒|Food, Beverages & Alcohol)\s*$/i, '')
.replace(/\s*[:：]\s*[^:：]*(ショップ|通販|Yahoo!ショッピング).*$/i, '')
.replace(/【\s*】/g, ' ')
.replace(/^【[^】]*】\s*/g, '')
.replace(/\s+/g, ' ')
.trim();
for (const prefix of storePrefixes) {
if (name.startsWith(prefix)) name = name.slice(prefix.length).trim();
}
if (!name || name.length < 3) continue;
if (GENERIC_SITE_TITLE_PATTERN.test(name) || /身近なスーパーがネットスーパーで便利に/.test(name)) continue;
// Japanese JAN (45/49): a title in another language with diacritics
// (e.g. a Hungarian shop's machine-translated listing) is not a usable
// product name. ASCII-only English names stay allowed.
if ((jan.startsWith('45') || jan.startsWith('49')) && !/[ぁ-んァ-ヶ一-龥]/.test(name) && /[À-ÖØ-öø-ÿĀ-ž]/.test(name)) continue;
let brand = '';
for (const part of titleParts.slice(1)) {
const company = part.replace(/^(商品情報|製品情報)\s*[-–—]\s*/, '').trim();
if (/(株式会社|有限会社|合同会社)$/.test(company)) {
brand = company;
break;
}
}
let score = (exactInText ? 30 : 0) + (exactInUrl ? 20 : 0) + (price ? 10 : 0) - index;
if (/商品情報|製品情報/.test(rawTitle)) score += 15;
if (/[ぁ-んァ-ヶ一-龥]/.test(name)) score += 15;
if (url.includes('/-/en/') || /Food, Beverages & Alcohol/.test(rawTitle)) score -= 25;
if (brand) score += 10;
if (/(新発売|お知らせ|プレスリリース|口コミ|レビュー|評判|ブログ|特売)/.test(rawTitle)) score -= 25;
if (/(発売日カレンダー|リリースカレンダー)/.test(rawTitle)) continue;
if (/(ケース|まとめ買い|業務用)/.test(name) || /[×xX]\s*\d+/.test(name)) score -= 8;
if (/^(イオン北海道|ネットで楽宅便)/.test(name)) score -= 30;
candidates.push({
score,
hit: {
name,
price,
brand,
productBrand: '',
imageUrl: String(result.thumbnail?.src ?? ''),
url
}
});
}
candidates.sort((a, b) => b.score - a.score);
return candidates.length ? [candidates[0].hit] : [];
}

export async function fetchBraveJan(jan, token, fetchJsonFn = null) {
const url = new URL('https://api.search.brave.com/res/v1/web/search');
const braveForms = equivalentCodeForms(jan);
url.searchParams.set('q', braveForms.length > 1 ? braveForms.map((form) => '"' + form + '"').join(' OR ') : jan);
url.searchParams.set('country', 'JP');
url.searchParams.set('search_lang', 'ja');
url.searchParams.set('count', '10');
const json = await fetchBraveSearch(url, token, fetchJsonFn);
return parseBraveResults(json, jan);
}

export async function fetchRakutenJan(jan, appId, fetchJsonFn = fetchJson) {
await waitRakutenSlot();
const url = new URL('https://app.rakuten.co.jp/services/api/IchibaItem/Search/20220601');
url.searchParams.set('applicationId', appId);
url.searchParams.set('keyword', jan);
url.searchParams.set('hits', '30');
const json = await fetchJsonFn(url.toString());
return parseRakutenHits(json, jan);
}

// Aeon Hokkaido net supermarket (ネットで楽宅便): the item detail page is
// addressed directly by JAN (no=<jan>) for a fixed store (tcd=6336), and
// carries the product name, tax-included price and photo.
export function parseAeonHokkaidoHtml(html, jan, url) {
const text = String(html ?? '');
if (!text.includes('no=' + jan) && !text.includes('/' + jan + '.jpg')) return [];
const name = text.match(/id="ContentPlaceHolder1_LblItem"[^>]*>([^<]+)/)?.[1]
?.replace(/&amp;/g, '&').replace(/[\s　]+/g, ' ').trim();
if (!name) return [];
const priceWhole = text.match(/id="ContentPlaceHolder1_LblBaika"[^>]*>([0-9,]+)/)?.[1];
const priceDecimal = text.match(/id="ContentPlaceHolder1_LblBaikaDec"[^>]*>(\.[0-9]+)/)?.[1] ?? '';
const price = priceWhole ? Math.round(Number(priceWhole.replace(/,/g, '') + priceDecimal)) : null;
const validPrice = validRetailPrice(price);
const hontaiRaw = text.match(/id="ContentPlaceHolder1_LblHontai"[^>]*>([0-9,]+)/)?.[1];
let taxInfo = validPrice ? extractPageTaxInfo(html, validPrice) : { taxRate: null, priceExclTax: null };
if (validPrice && hontaiRaw && !taxInfo.taxRate) {
  const excl = validRetailPrice(hontaiRaw.replace(/,/g, ''));
  const rate = excl ? inferTaxRateFromPair(excl, validPrice) : null;
  if (rate) taxInfo = { taxRate: rate, priceExclTax: excl };
}
const imageUrl = text.match(/<img[^>]+id="js_detailPhoto"[^>]+src="([^"]+)"/i)?.[1] ?? '';
return [{
name,
price: validPrice,
priceExclTax: taxInfo.priceExclTax,
taxRate: taxInfo.taxRate,
brand: '',
productBrand: '',
imageUrl: /NoImage/i.test(imageUrl) ? '' : imageUrl,
url
}];
}

export async function fetchAeonHokkaidoJan(jan, fetchTextFn = null) {
if (jan.length !== 8 && jan.length !== 13) return [];
// Regional Aeon net supermarkets share the same JAN-addressed detail
// page system; try Hokkaido, then Tohoku (different assortments).
const stores = [
'https://ec.aeon-hokkaido.jp/rakutaku/item/detail.aspx?tcd=6336&no=',
'https://ns.aeontohoku.net/netsuper/item/detail.aspx?tcd=71320&no='
];
for (const base of stores) {
await waitAeonSlot();
const url = base + jan;
const html = fetchTextFn ? await fetchTextFn(url) : await fetchText(url);
const hits = parseAeonHokkaidoHtml(html, jan, url);
if (hits.length) return hits;
}
return [];
}

// PMDA (医薬品医療機器総合機構) official GTIN redirect: the general
// public page lists the drug's sales name and generic name. Prescription
// drugs carry GTIN-14 on the PTP sheet (indicator 0) and outer box (1).
export function parsePmdaHtml(html, gtin14, url) {
const text = String(html ?? '');
const name = text.match(/<div class="title">([^<]+)<\/div>/)?.[1]?.trim() ?? '';
if (!name) return [];
const genericName = text.match(/一般名／成分名\s*:\s*<\/span>\s*<span>([^<]+)<\/span>/)?.[1]?.trim() ?? '';
return [{ name, price: NaN, brand: '', genericName, productBrand: '', imageUrl: '', url }];
}

export async function fetchPmdaJan(jan, fetchTextFn = null) {
const gtin14 = jan.length === 14 ? jan : jan.length === 13 ? '0' + jan : '';
if (!gtin14) return [];
const url = 'https://www.pmda.go.jp/PmdaSearch/rdSearch/01/' + gtin14 + '?user=2';
// PMDA is the only authoritative source for prescription-drug GTINs and
// its redirect can take several seconds; a single 10s attempt that timed
// out used to surface as "not found" with no second chance
// (2026-12-29, (01)04987087042740). Retry transient failures, and for
// pharmaceutical GTINs (indicator 0/1/2 + 4987) also retry an empty
// result once in case the redirect landed on the selection page.
const isDrugGtin = /^[0-2]4987\d{9}$/.test(gtin14);
let lastError = null;
let emptyRetried = false;
for (let attempt = 0; attempt < 3; attempt++) {
await waitPmdaSlot();
try {
const html = fetchTextFn ? await fetchTextFn(url) : await fetchText(url, 20000);
const hits = parsePmdaHtml(html, gtin14, url);
if (hits.length > 0 || !isDrugGtin || emptyRetried) return hits;
emptyRetried = true;
} catch (error) {
lastError = error;
}
}
if (lastError) throw lastError;
return [];
}

// Fallback maker guess: many Japanese product names start with the maker
// name (e.g. "明治 果汁グミ...", "キユーピー マヨネーズ..."). Used only when
// the source provides no brand (Brave search results, some Rakuten items).
export function guessMakerFromName(name) {
const parts = String(name ?? '').split(/[\s　]/).filter(Boolean);
if (parts.length < 2) return '';
const first = parts[0];
if (first.length < 2 || first.length > 12) return '';
if (/[0-9０-９]/.test(first)) return '';
if (/(円|本|個|枚|袋|箱|ケース|パック|セット|限定|新発売|送料|税込|税別)/.test(first)) return '';
if (!/^[ァ-ヶー・A-Za-zＡ-Ｚａ-ｚ一-龥＆&]+$/.test(first)) return '';
return first;
}

const STORE_BRAND_PATTERN = /^(?:Can★Do|キャンドゥ|DAISO|ダイソー|ダイソーネットストア|ワッツ|ワッツオンライン|Watts|セリア|Seria|アスクル|ASKUL|モノタロウ|MonotaRO|カインズ|CAINZ|イオン|AEON|西友|SEIYU|サンドラッグ|ツルハ|ツルハドラッグ)$/i;

function isStoreNameBrand(brand) {
  return STORE_BRAND_PATTERN.test(String(brand ?? '').trim());
}

function hasJapaneseChars(text) {
  return /[ぁ-んァ-ヶ一-龥]/.test(String(text ?? ''));
}

function cleanUsedPrefix(name) {
  return String(name ?? '')
    .replace(/^(?:\s*(?:【[^】]*(?:中古|USED|美品|ジャンク|訳あり)[^】]*】|\[[^\]]*(?:中古|USED|美品|ジャンク)[^\]]*\]|\([^)]*(?:中古|USED)[^)]*\)|中古\s*[:：]?))+/gi, '')
    .trim();
}

function pickPreferredNameHit(hits) {
  if (!hits || hits.length === 0) return null;
  return [...hits].sort((a, b) => {
    const aCase = isCaseSaleName(a.name) ? 1 : 0;
    const bCase = isCaseSaleName(b.name) ? 1 : 0;
    if (aCase !== bCase) return aCase - bCase;
    return String(a.name ?? '').length - String(b.name ?? '').length;
  })[0];
}

function majorityBrandFromHits(hits) {
  const brandCounts = new Map();
  for (const hit of hits) {
    const b = String(hit.brand ?? '').trim();
    if (b) brandCounts.set(b, (brandCounts.get(b) ?? 0) + 1);
  }
  const topBrand = [...brandCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  return topBrand && (topBrand[1] >= 2 || hits.length <= 2) ? topBrand[0] : '';
}

function summarizeCluster(targetHits, { singleOnly, packCount, packUnit, source = '', defaultTaxRate = null, lotHits = null }) {
  const prices = targetHits.map((hit) => hit.price);
  const med = medianOf(prices);
  const inliers = targetHits.filter((hit) => hit.price >= med * 0.7 && hit.price <= med * 1.3);
  const cluster = inliers.length > 0 ? inliers : targetHits;
  const clusterPrices = cluster.map((hit) => hit.price);
  const min = Math.min(...clusterPrices);
  const max = Math.max(...clusterPrices);
  const rawAvg = clusterPrices.reduce((sum, p) => sum + p, 0) / clusterPrices.length;
  const rounded = clusterPrices.length >= 2 && min !== max;
  const displayPrice = rounded ? roundTo10Yen(rawAvg) : Math.round(rawAvg);

  // Tax rate: only adopt when backed by explicit evidence (never guess).
  const taxCounts = new Map();
  for (const hit of cluster) {
    if (hit.taxRate === 8 || hit.taxRate === 10) {
      taxCounts.set(hit.taxRate, (taxCounts.get(hit.taxRate) ?? 0) + 1);
    }
  }
  let taxRate = null;
  if (taxCounts.size === 1) {
    taxRate = [...taxCounts.keys()][0];
  } else if (taxCounts.size > 1) {
    const sortedTax = [...taxCounts.entries()].sort((a, b) => b[1] - a[1]);
    if (sortedTax[0][1] > sortedTax[1][1]) taxRate = sortedTax[0][0];
  } else if (defaultTaxRate === 8 || defaultTaxRate === 10) {
    taxRate = defaultTaxRate;
  }

  let priceExclTax = null;
  if (taxRate) {
    const exclValues = cluster
      .map((hit) => hit.priceExclTax)
      .filter((val) => Number.isFinite(val) && val > 0);
    if (exclValues.length > 0) {
      const exclMin = Math.min(...exclValues);
      const exclMax = Math.max(...exclValues);
      const exclAvg = exclValues.reduce((sum, p) => sum + p, 0) / exclValues.length;
      priceExclTax = exclValues.length >= 2 && exclMin !== exclMax ? roundTo10Yen(exclAvg) : Math.round(exclAvg);
    } else {
      const rawExcl = displayPrice / (1 + taxRate / 100);
      priceExclTax = rounded ? roundTo10Yen(rawExcl) : Math.round(rawExcl);
    }
  }

  return {
    median: displayPrice,
    average: Math.round(rawAvg),
    rounded,
    min,
    max,
    count: cluster.length,
    singleOnly,
    packCount,
    packUnit,
    unitPrice: lotUnitPrice(lotHits ?? targetHits, packCount, displayPrice, packUnit),
    ...(!singleOnly && packCount <= 1
      && (lotHits ?? targetHits).some((hit) => isLotSaleName(hit.name))
      ? { lotUnknown: true }
      : {}),
    taxRate,
    priceExclTax,
    source
  };
}

export function summarizeIntegratedPrices(hits, options = {}) {
  const { source = '', defaultTaxRate = null, singlesOnly = false, forceSingle = false } = options;
  const all = (hits ?? []).filter((hit) => validRetailPrice(hit.price) !== null);
  if (all.length === 0) return null;
  if (forceSingle) {
    // The price is already the JAN-matched sales unit (e.g. 1袋40個入),
    // so pack contents in the name must not turn it into a case total.
    return summarizeCluster(all, { singleOnly: true, packCount: 1, packUnit: '本', source, defaultTaxRate });
  }
  const singles = all.filter((hit) => !isCaseSaleName(hit.name));
  if (singles.length >= 1) {
    return summarizeCluster(singles, { singleOnly: true, packCount: 1, packUnit: '本', source, defaultTaxRate });
  }
  if (singlesOnly) return null;
  const dominant = dominantPackGroup(all);
  return summarizeCluster(dominant.hits, {
    singleOnly: false,
    packCount: dominant.packInfo.count,
    packUnit: dominant.packInfo.unit || '本',
    source,
    defaultTaxRate,
    lotHits: dominant.hits
  });
}

function formatPriceSourceLabel(entries, prefix = '') {
  const names = [...new Set(entries.map((e) => e.source).filter(Boolean))];
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (prefix) {
    const shown = names.slice(0, 3).join('・');
    return names.length > 3 ? `${prefix}（${shown} 他${names.length - 3}店）` : `${prefix}（${shown}）`;
  }
  return names.join('・');
}

export function mergeSourceResults(jan, sourceEntries, options = {}) {
  const validEntries = (sourceEntries ?? [])
    .filter((entry) => entry && Array.isArray(entry.hits) && entry.hits.length > 0);
  if (validEntries.length === 0) return null;

  const byGroup = (group) => validEntries.filter((entry) => entry.group === group);
  const officialEntries = byGroup('official');
  // Askul and Monotaro outrank Yahoo! and the other malls (user request
  // 2026-12-26) and also lead the retail group; the remaining retail
  // stores keep their existing relative order.
  const RETAIL_PRIORITY = ['アスクル', 'モノタロウ'];
  const retailEntries = byGroup('retail')
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const rank = (e) => {
        const i = RETAIL_PRIORITY.indexOf(e.source);
        return i === -1 ? RETAIL_PRIORITY.length : i;
      };
      return rank(a.entry) - rank(b.entry) || a.index - b.index;
    })
    .map(({ entry }) => entry);
  const mallEntries = byGroup('mall');
  const catalogEntries = byGroup('catalog');
  const searchEntries = byGroup('search');

  // Split mall hits strictly into new vs used so used listings never pollute
  // brand voting, product names, or new retail prices.
  const mallNewEntries = mallEntries
    .map((entry) => ({ ...entry, hits: entry.hits.filter((hit) => !isUsedHit(hit)) }))
    .filter((entry) => entry.hits.length > 0);
  const mallUsedEntries = mallEntries
    .map((entry) => ({ ...entry, hits: entry.hits.filter((hit) => isUsedHit(hit)) }))
    .filter((entry) => entry.hits.length > 0);

  const officialHits = officialEntries.flatMap((e) => e.hits);
  const retailHits = retailEntries.flatMap((e) => e.hits);
  const mallNewHits = mallNewEntries.flatMap((e) => e.hits);
  const mallUsedHits = mallUsedEntries.flatMap((e) => e.hits);
  const catalogHits = catalogEntries.flatMap((e) => e.hits);
  const searchHits = searchEntries.flatMap((e) => e.hits);

  // 1. Product name & primary source:
  //    official > retail > catalog (JP) > mall (new) > catalog (non-JP) > search > mall (used)
  let nameSourceEntry = null;
  let representative = null;
  let usedOnlyFallback = false;

  const pickFromEntries = (entries, predicate = null) => {
    for (const entry of entries) {
      const filtered = predicate ? entry.hits.filter(predicate) : entry.hits;
      const chosen = pickPreferredNameHit(filtered);
      if (chosen) return { entry, hit: chosen };
    }
    return null;
  };

  const nameChoice =
    pickFromEntries(officialEntries) ??
    pickFromEntries(retailEntries.filter((e) => RETAIL_PRIORITY.includes(e.source)),
      (hit) => Number.isFinite(hit.price) && hit.price > 0) ??
    pickFromEntries(retailEntries, (hit) => !isCaseSaleName(hit.name) && Number.isFinite(hit.price) && hit.price > 0) ??
    pickFromEntries(retailEntries, (hit) => !isCaseSaleName(hit.name)) ??
    pickFromEntries(retailEntries) ??
    pickFromEntries(catalogEntries, (hit) => hasJapaneseChars(hit.name)) ??
    pickFromEntries(mallNewEntries) ??
    pickFromEntries(catalogEntries) ??
    pickFromEntries(searchEntries);

  if (nameChoice) {
    nameSourceEntry = nameChoice.entry;
    representative = nameChoice.hit;
  } else {
    const usedChoice = pickFromEntries(mallUsedEntries);
    if (!usedChoice) return null;
    nameSourceEntry = usedChoice.entry;
    representative = { ...usedChoice.hit, name: cleanUsedPrefix(usedChoice.hit.name) || usedChoice.hit.name };
    usedOnlyFallback = true;
  }

  // 2. Determine unambiguous code-level tax rate (books / magazines / PMDA drugs = 10%)
  const isBookOrMagazine = jan.length === 13 && (jan.startsWith('978') || jan.startsWith('979') || jan.startsWith('491'));
  const isPmdaDrug = officialEntries.some((e) => e.source === 'PMDA医薬品情報');
  const codeDefaultTaxRate = isBookOrMagazine || isPmdaDrug ? 10 : null;

  // 3. New price: retail (singles) > official > mall (new singles) > mall (new case) > search (singles)
  const retailSingleEntries = retailEntries
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0 && !isCaseSaleName(h.name)) }))
    .filter((e) => e.hits.length > 0);
  const officialPriceEntries = officialEntries
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0) }))
    .filter((e) => e.hits.length > 0);
  const mallNewSingleEntries = mallNewEntries
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0 && !isCaseSaleName(h.name)) }))
    .filter((e) => e.hits.length > 0);
  const mallNewPriceEntries = mallNewEntries
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0) }))
    .filter((e) => e.hits.length > 0);
  const searchPriceEntries = searchEntries
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0 && !isCaseSaleName(h.name)) }))
    .filter((e) => e.hits.length > 0);

  // Askul/Monotaro prices are the JAN-matched sales unit and outrank
  // Yahoo! etc., so they are adopted as-is instead of being blended into
  // the mall median (which also dropped pack products like 1袋40個入 as
  // "case sales" and left the price unknown).
  const preferredPriceEntries = retailEntries
    .filter((e) => RETAIL_PRIORITY.includes(e.source))
    .map((e) => ({ ...e, hits: e.hits.filter((h) => Number.isFinite(h.price) && h.price > 0) }))
    .filter((e) => e.hits.length > 0);

  let price = null;
  if (preferredPriceEntries.length > 0) {
    price = summarizeIntegratedPrices(
      preferredPriceEntries.flatMap((e) => e.hits),
      { source: formatPriceSourceLabel(preferredPriceEntries), defaultTaxRate: codeDefaultTaxRate, forceSingle: true }
    );
  } else if (retailSingleEntries.length > 0 || mallNewSingleEntries.length > 0) {
    // Reference price combining physical stores and online malls. Each
    // retail store contributes its price; each mall contributes one point
    // (its listing median) so dozens of listings cannot swamp the stores.
    const retailPoints = retailSingleEntries.flatMap((e) => e.hits);
    const mallPoints = mallNewSingleEntries.map((e) => {
      const prices = e.hits.map((h) => h.price).sort((a, b) => a - b);
      const mid = Math.floor(prices.length / 2);
      const median = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
      return { ...e.hits[0], price: median };
    });
    const both = retailPoints.length > 0 && mallPoints.length > 0;
    const label = both
      ? '実店舗＋ネット（' + [...retailSingleEntries, ...mallNewSingleEntries].map((e) => e.source).filter((v, i, a) => a.indexOf(v) === i).slice(0, 4).join('・') + '）'
      : retailPoints.length > 0
        ? formatPriceSourceLabel(retailSingleEntries, '実店舗')
        : formatPriceSourceLabel(mallNewSingleEntries);
    price = summarizeIntegratedPrices(
      [...retailPoints, ...mallPoints],
      { source: label, defaultTaxRate: codeDefaultTaxRate, singlesOnly: true }
    );
  } else if (officialPriceEntries.length > 0) {
    price = summarizeIntegratedPrices(
      officialPriceEntries.flatMap((e) => e.hits),
      { source: formatPriceSourceLabel(officialPriceEntries), defaultTaxRate: codeDefaultTaxRate }
    );
  } else if (mallNewSingleEntries.length > 0) {
    price = summarizeIntegratedPrices(
      mallNewSingleEntries.flatMap((e) => e.hits),
      { source: formatPriceSourceLabel(mallNewSingleEntries), defaultTaxRate: codeDefaultTaxRate, singlesOnly: true }
    );
  } else if (mallNewPriceEntries.length > 0) {
    price = summarizeIntegratedPrices(
      mallNewPriceEntries.flatMap((e) => e.hits),
      { source: formatPriceSourceLabel(mallNewPriceEntries), defaultTaxRate: codeDefaultTaxRate }
    );
  } else if (searchPriceEntries.length > 0) {
    price = summarizeIntegratedPrices(
      searchPriceEntries.flatMap((e) => e.hits),
      { source: formatPriceSourceLabel(searchPriceEntries), defaultTaxRate: codeDefaultTaxRate, singlesOnly: true }
    );
  }

  // 4. Used price: always summarized independently from mall used hits.
  const usedPrice = mallUsedHits.length > 0
    ? summarizeIntegratedPrices(mallUsedHits, { source: formatPriceSourceLabel(mallUsedEntries) })
    : null;

  // 5. Brand / maker:
  //    official > catalog > retail (non-store brand) > mall (new majority vote) > retail (store brand) > search
  //    Used listings are excluded from brand voting.
  const retailNonStoreBrand = retailHits.find((h) => h.brand && !isStoreNameBrand(h.brand))?.brand ?? '';
  const retailStoreBrand = retailHits.find((h) => h.brand && isStoreNameBrand(h.brand))?.brand ?? '';
  const brand =
    officialHits.find((h) => h.brand)?.brand ||
    catalogHits.find((h) => h.brand)?.brand ||
    retailNonStoreBrand ||
    majorityBrandFromHits(mallNewHits) ||
    retailStoreBrand ||
    searchHits.find((h) => h.brand)?.brand ||
    '';

  // 6. Image: retail > mall (new) > official > catalog > search > mall (used)
  const imageUrl =
    retailHits.find((h) => h.imageUrl)?.imageUrl ||
    mallNewHits.find((h) => h.imageUrl)?.imageUrl ||
    officialHits.find((h) => h.imageUrl)?.imageUrl ||
    catalogHits.find((h) => h.imageUrl)?.imageUrl ||
    searchHits.find((h) => h.imageUrl)?.imageUrl ||
    mallUsedHits.find((h) => h.imageUrl)?.imageUrl ||
    '';

  // 7. Generic name & URL
  const genericName = officialHits.find((h) => h.genericName)?.genericName || '';
  const url = representative.url || retailHits.find((h) => h.url)?.url || mallNewHits.find((h) => h.url)?.url || '';

  const cleanedName = stripInventoryStatus(representative.name);
  return {
    jan,
    lookupVersion: 22,
    name: cleanedName,
    shortName: shortenProductName(representative.name, [brand]) || cleanedName,
    maker: brand || '不明',
    genericName,
    price,
    usedPrice,
    source: nameSourceEntry.source,
    usedOnlyFallback,
    imageUrl,
    url,
    foundAt: new Date().toISOString()
  };
}

export function buildResult(jan, hits, source) {
if (!hits || hits.length === 0) return null;
// New and used listings are priced separately; mixing them skews both.
const usedHits = hits.filter((hit) => isUsedHit(hit));
const newHits = hits.filter((hit) => !isUsedHit(hit));
const price = summarizePrices(newHits);
const usedPrice = summarizePrices(usedHits);
// Majority vote from new listings only (or all hits when no new listing exists
// and enough listings agree): prevents a lone used listing's misregistered brand
// from taking over.
const brandPool = newHits.length > 0 ? newHits : hits;
const brand = majorityBrandFromHits(brandPool);
const representative = pickPreferredNameHit(newHits.length ? newHits : hits);
return {
jan,
lookupVersion: 22,
name: stripInventoryStatus(representative.name),
shortName: shortenProductName(representative.name, [brand]) || stripInventoryStatus(representative.name),
maker: brand || '不明',
genericName: hits.find((hit) => hit.genericName)?.genericName || '',
price,
usedPrice,
source,
imageUrl: representative.imageUrl || hits.find((hit) => hit.imageUrl)?.imageUrl || '',
url: representative.url || '',
foundAt: new Date().toISOString()
};
}

// A lookup counts as identified when a product was found, even if its
// price is unknown. Only a missing result (or the ISBN not-found notice)
// is an identification failure.
export function isIdentifiedResult(result) {
  return Boolean(result?.name) && result.name !== '書誌情報で特定できませんでした' && result.name !== '不明';
}

// In-store codes (NON-PLU, fresh-food 26-digit, RCN, markdown labels on an
// in-store base, ...) cannot be identified by product name, but when a
// price can be estimated from the digits embedded in the code itself that
// still counts as a successful lookup for the reaction (user request
// 2026-12-27: インストアとして価格推定できる場合はバツにしない).
// Markdown/discount labels on a normal JAN and in-store codes with no
// embedded price do not count. Book second-row codes (192, base price),
// magazine codes with a price add-on, Lawson 15-prefix labels (tax-included
// selling price) and FamilyMart eco-discount codes (discount amount) also
// count when their embedded price/amount can be read (user request
// 2026-12-27: 書籍・雑誌・15前置・エコ割も価格が読めれば✅).
export function hasEstimatedInstorePrice(jan, decoded = decodeInstoreCode(jan)) {
  if (Number(decodeBookCode(jan)?.price) > 0) return true;
  if (Number(decodeMagazineCode(jan)?.price) > 0) return true;
  if (!decoded) return false;
  const kind = classifyJanCode(jan).kind;
  if (kind.includes('15前置') && Number(decoded.newPrice) > 0) return true;
  if (kind.includes('エコ割') && Number(decoded.discountAmount) > 0) return true;
  // When the label wraps a base code, the base decides: a two-row label
  // whose first segment happens to start with an in-store prefix must not
  // turn a normal-JAN markdown into an in-store success.
  const isInstore = decoded.baseJan
    ? classifyJanCode(decoded.baseJan).kind.includes('インストア')
    : classifyJanCode(jan).kind.includes('インストア');
  if (!isInstore) return false;
  return [decoded.price, decoded.finalPrice, decoded.newPrice, decoded.basePrice]
    .some((price) => Number(price) > 0);
}

// ✅ when every code in the message was identified (or, for in-store codes,
// its price could be estimated), ❌ when any failed
// (user requests 2026-12-26, 2026-12-27).
export function lookupReactionEmoji(identifiedFlags) {
  return identifiedFlags.length > 0 && identifiedFlags.every(Boolean) ? '✅' : '❌';
}

export async function loadJanCache(cachePath) {
if (!cachePath) return {};
try {
return JSON.parse(await readFile(cachePath, 'utf8'));
} catch {
return {};
}
}

export async function saveJanCache(cachePath, cache) {
if (!cachePath) return;
await mkdir(dirname(cachePath), { recursive: true});
await writeFile(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

// Open Food Facts family (food / products / beauty): free public API, no key.
// Returns at most one hit; prices are not available from this source.
export async function fetchOpenFactsJan(jan, fetchJsonFn = null) {
const hosts = ['world.openfoodfacts.org', 'world.openproductsfacts.org', 'world.openbeautyfacts.org'];
for (const host of hosts) {
const url = 'https://' + host + '/api/v2/product/' + jan + '.json';
const json = fetchJsonFn
? await fetchJsonFn(url).catch(() => null)
: await fetch(url, {
headers: { Accept: 'application/json', 'User-Agent': 'discord-printer-bot-jan/1.0 (personal use)' },
signal: AbortSignal.timeout(8000)
}).then(async (response) => (response.ok ? response.json() : null)).catch(() => null);
const product = json?.status === 1 ? json.product : null;
if (!product) continue;
const name = String(product.product_name_ja || product.product_name || '').trim();
if (!name) continue;
const brand = String(product.brand_owner || product.brands || '').split(',')[0].trim();
return [{
name,
price: NaN,
brand,
productBrand: String(product.brands || '').split(',')[0].trim(),
imageUrl: String(product.image_front_url || product.image_url || ''),
url: 'https://' + host + '/product/' + jan
}];
}
return [];
}

// Overseas product codes: 13-digit EANs outside the Japanese 45/49
// allocation (books/magazines/in-store codes classify differently and are
// excluded) plus 12-digit UPC-A. Only these query UPCitemdb, so domestic
// JAN lookups never spend the trial quota.
export function isOverseasEan(jan) {
const code = String(jan ?? '');
if (code.length === 12) return classifyJanCode(code).kind.startsWith('UPC-A');
if (code.length !== 13) return false;
const prefix = Number(code.slice(0, 3));
if ((prefix >= 980 && prefix <= 983) || prefix >= 990) return false;
return classifyJanCode(code).kind.startsWith('EAN');
}

export function parseUpcItemDbHits(json, jan) {
if (json?.code !== 'OK' || !Array.isArray(json.items)) return [];
const ean13 = jan.length === 13 ? jan : '0' + jan;
const upc12 = jan.length === 12 ? jan : (jan.startsWith('0') ? jan.slice(1) : '');
const hits = [];
for (const item of json.items) {
const ean = String(item?.ean ?? '');
const upc = String(item?.upc ?? '');
// A present-but-different EAN means a different product, even if the
// UPC field happens to match.
if (ean && ean !== ean13) continue;
if (!ean && upc !== upc12) continue;
const name = String(item?.title ?? '').trim();
if (!name) continue;
const images = Array.isArray(item.images) ? item.images.map((value) => String(value ?? '')) : [];
hits.push({
name,
// Offers carry stale foreign-currency prices, so no price is reported
// rather than risk showing one as a yen retail price.
price: NaN,
brand: String(item.brand ?? '').trim(),
productBrand: String(item.brand ?? '').trim(),
imageUrl: images.find((value) => {
try {
const parsed = new URL(value);
return parsed.protocol === 'https:' && parsed.hostname.includes('.');
} catch {
return false;
}
}) || '',
url: ''
});
}
return hits;
}

const UPCITEMDB_COOLDOWN_MS = 30 * 60 * 1000;
let upcItemDbCooldownUntil = 0;
export function upcItemDbCooldownRemainingMs(now = Date.now()) {
return Math.max(0, upcItemDbCooldownUntil - now);
}
function noteUpcItemDbError(error) {
if (/EXCEED_LIMIT|HTTP (403|429)/.test(String(error?.message ?? error))) {
upcItemDbCooldownUntil = Date.now() + UPCITEMDB_COOLDOWN_MS;
}
}
// The trial plan allows 6 lookups/minute, a sustained 1 per 10 seconds,
// and a single concurrent connection, so requests run serially with
// spacing instead of the 1/second throttle used for Yahoo/Rakuten.
let upcItemDbQueue = Promise.resolve();
let upcItemDbLastStartedAt = 0;

export async function fetchUpcItemDbJan(jan, fetchJsonFn = null, minIntervalMs = 10000) {
const run = upcItemDbQueue.then(async () => {
if (upcItemDbCooldownRemainingMs() > 0) throw new Error('upcitemdb cooling down after a quota/rate failure');
const wait = Math.max(0, upcItemDbLastStartedAt + minIntervalMs - Date.now());
if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
// A request ahead in the queue may have tripped the cooldown meanwhile.
if (upcItemDbCooldownRemainingMs() > 0) throw new Error('upcitemdb cooling down after a quota/rate failure');
upcItemDbLastStartedAt = Date.now();
const upcForm = /^0\d{12}$/.test(jan) ? jan.slice(1) : jan;
const url = 'https://api.upcitemdb.com/prod/trial/lookup?upc=' + encodeURIComponent(upcForm);
try {
const json = fetchJsonFn
? await fetchJsonFn(url)
: await fetch(url, {
headers: { Accept: 'application/json', 'User-Agent': 'discord-printer-bot-jan/1.0 (personal use)' },
signal: AbortSignal.timeout(8000)
}).then(async (response) => {
if (!response.ok) throw new Error('HTTP ' + response.status + ' for api.upcitemdb.com');
return response.json();
});
if (json?.code === 'EXCEED_LIMIT') throw new Error('EXCEED_LIMIT for api.upcitemdb.com');
return parseUpcItemDbHits(json, jan);
} catch (error) {
noteUpcItemDbError(error);
throw error;
}
});
upcItemDbQueue = run.catch(() => {});
return run;
}

async function fetchText(url, timeoutMs = 10000) {
const response = await fetch(url, {
headers: { Accept: 'text/html, application/xhtml+xml, application/xml, */*', 'User-Agent': 'discord-printer-bot-jan/1.0 (personal use)' },
signal: AbortSignal.timeout(timeoutMs)
});
if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
return response.text();
}

function xmlTag(xml, tag) {
const match = String(xml ?? '').match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>'));
return match ? match[1].trim() : '';
}

// Book prices are whole yen. Parse strictly so a comma, a decimal, or a
// second amount in the same field cannot truncate or concatenate into a
// different price (NDL "1980円（税込2178円）" must stay 1980, not 19802178).
export function parseBookPriceYen(raw) {
const text = String(raw ?? '').trim();
if (!text || /[～〜~]/.test(text)) return null;
const withYen = text.match(/(?<![0-9.])([0-9][0-9,]*)\s*円/);
const bare = text.match(/^([0-9][0-9,]*)(?:\.0+)?$/);
const digits = (withYen?.[1] ?? bare?.[1] ?? '').replace(/,/g, '');
if (!digits) return null;
const price = Number(digits);
return Number.isInteger(price) && price > 0 && price <= 1000000 ? price : null;
}

export async function fetchIsdnJan(code, fetchTextFn = fetchText) {
const xml = await fetchTextFn('https://isdn.jp/xml/' + code).catch(() => '');
const name = xmlTag(xml, 'product-name');
if (!name) return [];
const price = parseBookPriceYen(xmlTag(xml, 'price'));
return [{
name,
price: price ?? NaN,
brand: xmlTag(xml, 'publisher-name'),
productBrand: '',
imageUrl: xmlTag(xml, 'sample-image-uri'),
url: 'https://isdn.jp/' + code
}];
}

export async function fetchOpenBdJan(isbn, fetchJsonFn = fetchJson) {
const json = await fetchJsonFn('https://api.openbd.jp/v1/get?isbn=' + isbn).catch(() => null);
const item = Array.isArray(json) ? json[0] : null;
const summary = item?.summary;
if (!summary?.title) return [];
const priceRaw = item?.onix?.ProductSupply?.SupplyDetail?.Price?.[0]?.PriceAmount;
const priceExclTax = parseBookPriceYen(priceRaw);
const hasPrice = priceExclTax !== null;
return [{
name: String(summary.title),
price: hasPrice ? Math.round(priceExclTax * 1.10) : NaN,
priceExclTax: hasPrice ? priceExclTax : null,
taxRate: hasPrice ? 10 : null,
brand: String(summary.publisher ?? ''),
productBrand: String(summary.author ?? ''),
imageUrl: String(summary.cover ?? ''),
url: ''
}];
}

// ISBN fallback: the National Diet Library (legal deposit coverage).
// NDL restricts concurrent requests (no published numeric cap) and asks
// clients to avoid multiplexed access, so serialize all NDL calls in this
// process and keep at least 1.5s between request starts.
let ndlQueue = Promise.resolve();
let ndlLastStartAt = 0;
function enqueueNdl(task) {
  const run = ndlQueue.then(async () => {
    const waitMs = Math.max(0, ndlLastStartAt + 1500 - Date.now());
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    ndlLastStartAt = Date.now();
    return task();
  });
  ndlQueue = run.catch(() => {});
  return run;
}
export async function fetchNdlIsbnJan(isbn, fetchTextFn = fetchText) {
const url = 'https://ndlsearch.ndl.go.jp/api/opensearch?isbn=' + isbn + '&cnt=1';
let xml = '';
for (const waitMs of [0, 5000, 15000]) {
  if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
  try {
    xml = await enqueueNdl(() => fetchTextFn(url, 25000));
  } catch (error) {
    // Only back off and retry on rate limiting / timeouts; other errors
    // will not heal by retrying and just add load.
    if (!/HTTP 429|timed out|TimeoutError|AbortError/i.test(String(error?.name ?? '') + ' ' + String(error?.message ?? error))) break;
    xml = '';
  }
  if (xml) break;
}
const titles = [...String(xml).matchAll(/<title>([^<]+)<\/title>/g)].map((m) => m[1]).filter((t) => !t.includes('国立国会図書館'));
if (titles.length === 0) return [];
const priceExclTax = parseBookPriceYen(xmlTag(xml, 'dcndl:price'));
const hasPrice = priceExclTax !== null;
return [{
name: titles[0],
price: hasPrice ? Math.round(priceExclTax * 1.10) : NaN,
priceExclTax: hasPrice ? priceExclTax : null,
taxRate: hasPrice ? 10 : null,
brand: xmlTag(xml, 'dc:publisher'),
productBrand: '',
imageUrl: '',
url: ''
}];
}

// Gemini with Google Search grounding is the last resort, after every
// product source above misses. Grounded results are shown with their
// citations and search suggestions and are deliberately not written to
// the JAN cache.
const GEMINI_COOLDOWN_MS = 30 * 60 * 1000;
let geminiCooldownUntil = 0;
export function geminiCooldownRemainingMs(now = Date.now()) {
  return Math.max(0, geminiCooldownUntil - now);
}
function noteGeminiError(error) {
  if (/HTTP (401|403|404|429)/.test(String(error?.message ?? error))) {
    geminiCooldownUntil = Date.now() + GEMINI_COOLDOWN_MS;
  }
}
function codeVariants(jan) {
  const variants = new Set([jan]);
  if (jan.length === 13) variants.add('0' + jan);
  if (jan.length === 12) {
    variants.add('0' + jan);
    variants.add('00' + jan);
  }
  if (jan.length === 8) {
    variants.add('00000' + jan);
    variants.add('000000' + jan);
  }
  return [...variants];
}
function cleanGeminiField(value) {
  return String(value ?? '')
    .replace(/^[\s\-*・]+/, '')
    .replace(/^\*\*(.*)\*\*$/, '$1')
    .trim();
}
function isUnknownGeminiField(value) {
  return !value || /^(不明|unknown|not found|見つかりませんでした?|なし|n\/a)$/i.test(value);
}
function extractGeminiResponse(json) {
  const textParts = [];
  const annotations = [];
  const citations = [];
  const suggestions = [];
  let offset = 0;
  const addText = (text, blockAnnotations = []) => {
    const value = String(text ?? '');
    if (!value) return;
    for (const annotation of blockAnnotations) {
      if (annotation?.type !== 'url_citation' || !annotation.url) continue;
      const citation = {
        title: String(annotation.title ?? ''),
        url: String(annotation.url)
      };
      citations.push(citation);
      annotations.push({
        ...citation,
        startIndex: Number.isFinite(annotation.start_index) ? offset + annotation.start_index : null,
        endIndex: Number.isFinite(annotation.end_index) ? offset + annotation.end_index : null
      });
    }
    textParts.push(value);
    offset += value.length + 1;
  };
  for (const step of Array.isArray(json?.steps) ? json.steps : []) {
    if (step?.type === 'google_search_call') {
      for (const query of step.arguments?.queries ?? []) suggestions.push(String(query));
    }
    if (step?.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block?.type === 'text') addText(block.text, block.annotations ?? []);
      }
    }
  }
  const candidate = json?.candidates?.[0];
  if (candidate) {
    const text = (candidate.content?.parts ?? []).map((part) => part.text ?? '').join('');
    const metadata = candidate.groundingMetadata ?? {};
    const chunks = metadata.groundingChunks ?? [];
    for (const chunk of chunks) {
      if (chunk?.web?.uri) citations.push({ title: String(chunk.web.title ?? ''), url: String(chunk.web.uri) });
    }
    for (const support of metadata.groundingSupports ?? []) {
      const segment = support.segment ?? {};
      for (const index of support.groundingChunkIndices ?? []) {
        const chunk = chunks[index]?.web;
        if (!chunk?.uri) continue;
        annotations.push({
          title: String(chunk.title ?? ''),
          url: String(chunk.uri),
          startIndex: Number.isFinite(segment.startIndex) ? segment.startIndex : null,
          endIndex: Number.isFinite(segment.endIndex) ? segment.endIndex : null
        });
      }
    }
    for (const query of metadata.webSearchQueries ?? []) suggestions.push(String(query));
    addText(text);
  }
  const uniqueCitations = [...new Map(citations.filter((entry) => entry.url).map((entry) => [entry.url, entry])).values()];
  const uniqueSuggestions = [...new Set(suggestions.map((query) => query.trim()).filter(Boolean))].slice(0, 5);
  return {
    text: textParts.join('\n').trim(),
    annotations,
    citations: uniqueCitations,
    suggestions: uniqueSuggestions
  };
}
export function parseGeminiJanResponse(json, jan) {
  const { text, annotations, citations, suggestions } = extractGeminiResponse(json);
  if (!text || citations.length === 0) return null;
  const nameMatch = text.match(/(?:^|\n)\s*(?:[-*・]\s*)?商品名\s*[:：]\s*(.+)/);
  const name = cleanGeminiField(nameMatch?.[1]);
  if (!nameMatch || isUnknownGeminiField(name) || name.length > 200 || name === jan) return null;
  const compactText = text.replace(/[\s\-‐ー]/g, '');
  if (!codeVariants(jan).some((variant) => compactText.includes(variant))) return null;
  const nameIndex = nameMatch.index + nameMatch[0].indexOf(name);
  const productCited = annotations.length === 0 || annotations.some((annotation) =>
    !Number.isFinite(annotation.startIndex) || !Number.isFinite(annotation.endIndex) ||
    (annotation.startIndex < nameIndex + name.length && annotation.endIndex > nameIndex));
  if (!productCited) return null;
  const brand = cleanGeminiField(text.match(/(?:^|\n)\s*(?:[-*・]\s*)?ブランド\s*[:：]\s*(.+)/)?.[1]);
  const maker = isUnknownGeminiField(brand) ? '不明' : brand;
  return {
    jan,
    name: stripInventoryStatus(name),
    shortName: shortenProductName(name, [maker]),
    maker,
    price: null,
    source: 'Gemini（Google検索・推定）',
    imageUrl: '',
    url: citations[0].url,
    foundAt: new Date().toISOString(),
    groundedText: text.slice(0, 1500),
    citations: citations.slice(0, 3),
    searchSuggestions: suggestions,
    doNotCache: true
  };
}
export async function fetchGeminiJan(jan, apiKey, options = {}) {
  if (!apiKey || geminiCooldownRemainingMs() > 0) return null;
  const fetchFn = options.fetchFn ?? fetch;
  const model = options.model || 'gemini-3.5-flash-lite';
  const variants = codeVariants(jan);
  const grouped = jan.length === 13 ? jan[0] + ' ' + jan.slice(1, 7) + ' ' + jan.slice(7) : '';
  const country = gs1Country(jan);
  const prompt = [
    'Identify the retail product for this barcode using Google Search.',
    'Barcode: ' + jan,
    'Search the exact code and these equivalent forms: ' + [...variants, grouped].filter(Boolean).join(', '),
    'Code type: ' + classifyJanCode(jan).kind + (country ? ' (GS1 issuing country/region: ' + country + ')' : ''),
    'Search in the relevant languages. Only identify the product if a cited source explicitly associates the exact code or an equivalent form with that product. Do not infer from the GS1 prefix, manufacturer, a nearby code, or a similar product.',
    'If the exact association is not certain, output exactly: 不明',
    'If identified, output exactly these three lines in Japanese and cite the source for the product identification:',
    '商品名: <product name>',
    'ブランド: <brand or manufacturer, or 不明>',
    '根拠: コード <exact matched code> がこの商品に対応する',
    'Do not include a price or image.'
  ].join('\n');
  try {
    const response = await fetchFn('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
        'Api-Revision': '2026-05-20'
      },
      body: JSON.stringify({
        model,
        input: prompt,
        tools: [{ type: 'google_search' }],
        store: false,
        generation_config: { max_output_tokens: 2048 }
      }),
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' for generativelanguage.googleapis.com');
    return parseGeminiJanResponse(await response.json(), jan);
  } catch (error) {
    noteGeminiError(error);
    throw error;
  }
}

// GTIN-14 indicator (PI): 1-8 only distinguish packaging variants of the
// same item (assigned by the maker, NOT a count); the count for a given
// indicator must be looked up for that exact ITF code. 9 is reserved for
// variable-measure items and is never a case pack. A leading 0 is not an
// indicator at all: a case sold to consumers gets its own GTIN-13, and
// the ITF symbol carries that GTIN-13 with a leading zero, so it goes
// through the ordinary JAN lookup as the 13-digit code.
export function itfIndicatorLabel(indicator) {
if (indicator === '9') return '不定貫商品（量り売り等・数量不定）';
return '荷姿区別（インジケータ' + indicator + '）';
}

export function extractItfPackCount(text) {
const normalized = String(text ?? '').normalize('NFKC');
const patterns = [
/入数\s*[:：]?\s*(\d+)\s*(個|本|缶|袋|箱|パック|枚)?/,
/(\d+)\s*(個|本|缶|袋|箱|パック|枚)\s*入/,
/ケース\s*(\d+)\s*(個|本|缶|袋|箱|パック|枚)/,
/[×xX]\s*(\d+)\s*(個|本|缶|袋|箱|パック|枚)(?!\s*(?:ml|g|kg|L))/i
];
for (const pattern of patterns) {
const match = normalized.match(pattern);
if (match) return match[1] + (match[2] || '個');
}
return '';
}

async function fetchItfPackInfo(jan, options, innerName = '') {
const texts = [];
const { braveToken = '', yahooAppId = '', rakutenAppId = '', fetchJsonFn } = options;
const jobs = [];
if (braveToken) jobs.push((async () => {
const url = new URL('https://api.search.brave.com/res/v1/web/search');
url.searchParams.set('q', jan);
url.searchParams.set('country', 'JP');
url.searchParams.set('search_lang', 'ja');
url.searchParams.set('count', '10');
const json = await fetchBraveSearch(url, braveToken, fetchJsonFn);
for (const r of json?.web?.results ?? []) {
const text = String(r.title ?? '') + ' ' + String(r.description ?? '');
if (text.includes(jan) || String(r.url ?? '').includes(jan)) texts.push(text.replace(/<[^>]+>/g, ''));
}
})().catch(() => {}));
if (yahooAppId) jobs.push(fetchYahooJan(jan, yahooAppId, fetchJsonFn).then((hits) => texts.push(...hits.map((h) => h.name))).catch(() => {}));
if (rakutenAppId) jobs.push(fetchRakutenJan(jan, rakutenAppId, fetchJsonFn).then((hits) => texts.push(...hits.map((h) => h.name))).catch(() => {}));
await Promise.all(jobs);
// The ITF code itself is rarely indexed; manufacturer/retailer pages
// usually state the case count next to the product name instead.
let packSource = 'itf';
if (!texts.some((text) => extractItfPackCount(text)) && braveToken && innerName) {
packSource = 'name';
try {
const url = new URL('https://api.search.brave.com/res/v1/web/search');
url.searchParams.set('q', innerName + ' ケース 入数');
url.searchParams.set('country', 'JP');
url.searchParams.set('search_lang', 'ja');
url.searchParams.set('count', '10');
const json = await fetchBraveSearch(url, braveToken, fetchJsonFn);
for (const r of json?.web?.results ?? []) {
const text = (String(r.title ?? '') + ' ' + String(r.description ?? '')).replace(/<[^>]+>/g, '');
if (/(ケース|1箱|箱買い)/.test(text)) texts.push(text);
}
} catch {}
}
const votes = new Map();
for (const text of texts) {
const pack = extractItfPackCount(text);
if (pack) votes.set(pack, (votes.get(pack) || 0) + 1);
}
const pack = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
return { pack, source: pack ? packSource : '' };
}

export async function lookupJan(jan, options = {}) {
const { yahooAppId = '', rakutenAppId = '', braveToken = '', geminiApiKey = '', geminiModel = 'gemini-3.5-flash-lite', upcItemDbEnabled = true, upcItemDbMinIntervalMs = 10000, cache = null, fetchJsonFn, fetchTextFn, fetchGeminiFn } = options;
const aeonEnabled = options.aeonEnabled ?? Boolean(fetchTextFn);
const retailEnabled = options.retailEnabled ?? false;
const pmdaEnabled = options.pmdaEnabled ?? false;
if (cache && cache[jan]) {
  if (String(cache[jan].source ?? '').startsWith('Gemini')) delete cache[jan];
  else if (cache[jan].lookupVersion !== 22 && cache[jan].source !== '手動登録') delete cache[jan];
  else {
    const cached = { ...cache[jan], fromCache: true };
    if (options.drugPriceIndex && !cached.drugPrice) {
      const entry = findDrugPrice(options.drugPriceIndex, { gtin: jan, name: cached.name });
      if (entry) cached.drugPrice = entry;
    }
    return cached;
  }
}
if (jan.length === 18 || jan.length === 20 || jan.length === 22 || jan.length === 24 || jan.length === 26) {
const decoded = decodeInstoreCode(jan);
// Even when the discount form itself is unknown (unseen kind digit, zero
// value), the wrapped base JAN can still be looked up by product.
const wrappedBase = jan.startsWith('92') ? jan.slice(-14, -1)
  : jan.startsWith('22') && jan.length === 22 ? jan.slice(8, 21)
  : jan.startsWith('40') && jan.length === 22 ? jan.slice(2, 15)
  : jan.startsWith('0000') && jan.length === 24 ? jan.slice(4, 17)
  : (jan.startsWith('09') || jan.startsWith('27')) && (jan.length === 20 || jan.length === 24) ? jan.slice(2, 15)
  : jan.slice(0, 13);
const candidateBase = decoded?.baseJan
  ?? (jan.length === 18 && decodeMagazineCode(jan) ? jan.slice(0, 13) : null)
  ?? (isValidJanCheckDigit(wrappedBase) ? wrappedBase : null);
if (candidateBase && isValidJanCheckDigit(candidateBase)) {
  const baseKind = classifyJanCode(candidateBase).kind;
  if (
    baseKind.startsWith('通常のJAN') ||
    baseKind.startsWith('EAN') ||
    baseKind === '雑誌コード' ||
    baseKind === 'ISBN（書籍）' ||
    baseKind === 'ISDN（国際標準同人誌番号）'
  ) {
    return lookupJan(candidateBase, options);
  }
}
return null;
}

let result = null;
if (jan.length === 13 && jan.startsWith('278')) {
const hits = await fetchIsdnJan(jan, fetchTextFn).catch(() => []);
const isdnResult = mergeSourceResults(jan, [{ source: '同人誌DB（ISDN）', group: 'official', hits }]);
if (isdnResult && cache) cache[jan] = isdnResult;
return isdnResult;
}
// Some readers drop the final digit of a GTIN-14, leaving 13 digits
// starting with 0 (or indicator 0/1/2 + 4987 pharmaceutical prefix).
// Recover the GTIN-14 check digit and try PMDA before treating it as an in-store code.
if (pmdaEnabled && jan.length === 13 && ((jan.startsWith('0') && !isValidJanCheckDigit(jan)) || /^[0-2]4987\d{8}$/.test(jan))) {
const candidate = jan + gs1CheckDigit(jan);
const pmdaHits = await fetchPmdaJan(candidate, fetchTextFn).catch(() => []);
const pmdaResult = mergeSourceResults(jan, [{ source: 'PMDA医薬品情報', group: 'official', hits: pmdaHits }]);
if (pmdaResult) {
if (options.drugPriceIndex) {
const entry = findDrugPrice(options.drugPriceIndex, { gtin: candidate, name: pmdaResult.name });
if (entry) pmdaResult.drugPrice = entry;
}
if (cache) cache[jan] = pmdaResult;
return pmdaResult;
}
}
const sCompany = decodeSCompanyCode(jan);
if (sCompany && retailEnabled) {
  const sejHits = await fetchSevenElevenJan(jan, fetchTextFn).catch(() => []);
  const sejResult = mergeSourceResults(jan, [{ source: 'セブン-イレブン公式（6桁ID照合）', group: 'official', hits: sejHits }]);
  if (sejResult && cache) cache[jan] = sejResult;
  return sejResult;
}
const famimaFf = decodeFamimaFfCode(jan);
if (famimaFf && retailEnabled) {
  const fmHits = await fetchFamimaFfJan(jan, fetchTextFn).catch(() => []);
  const fmResult = mergeSourceResults(jan, [{ source: 'ファミリーマート公式（7桁ID照合）', group: 'official', hits: fmHits }]);
  if (fmResult && cache) cache[jan] = fmResult;
  return fmResult;
}
if (jan.length === 20 || jan.length === 22 || jan.length === 24 || jan.length === 26 || isDiscountCode8(jan) || (jan.length === 13 && jan.startsWith('192')) || classifyJanCode(jan).kind.includes('インストア')) return null;

let retailTransientError = false;
let preferredRetailTransientError = false;
const isIsbn = jan.length === 13 && (jan.startsWith('978') || jan.startsWith('979'));
if (isIsbn) {
const openBdHits = await fetchOpenBdJan(jan, fetchJsonFn).catch(() => []);
result = mergeSourceResults(jan, [{ source: 'openBD（書誌情報）', group: 'official', hits: openBdHits }]);
if (!result) {
const ndlHits = await fetchNdlIsbnJan(jan, fetchTextFn).catch(() => []);
result = mergeSourceResults(jan, [{ source: '国立国会図書館', group: 'official', hits: ndlHits }]);
}
if (!result) {
// ISBNs must not fall through to general product search: a web hit for
// the digits is usually an unrelated foreign listing.
return {
  jan,
  lookupVersion: 22,
  name: '書誌情報で特定できませんでした',
  shortName: '書誌情報で特定できませんでした',
  maker: '不明',
  genericName: '',
  price: null,
  usedPrice: null,
  source: 'ISBN書誌検索（openBD・国立国会図書館）',
  imageUrl: '',
  url: '',
  doNotCache: true,
  foundAt: new Date().toISOString()
};
}
}
if (!result && jan.length === 14) {
if (/^[0-2]4987\d{9}$/.test(jan) && pmdaEnabled) {
// Pharmaceutical GTIN-14 (調剤 0 / 販売 1 / 元梱 2 + 4987 block): PMDA
// first, directly on the GTIN-14. The indicator-0 form also matches
// /^0(45|49)/, so it used to fall into the case-sale JAN path and run
// the full retail/mall search with PMDA as just one parallel source;
// when that single PMDA attempt failed, nothing else could identify a
// prescription drug (2026-12-29, (01)04987087042740 ゾフルーザ).
const pmdaHits = await fetchPmdaJan(jan, fetchTextFn).catch(() => []);
result = mergeSourceResults(jan, [{ source: 'PMDA医薬品情報', group: 'official', hits: pmdaHits }]);
if (result) {
const body = jan.slice(1, 13);
result = { ...result, gtin13: body + gs1CheckDigit(body) };
} else {
// PMDA miss (e.g. a sales-package code PMDA does not carry): fall
// back to the inner GTIN-13 search, which also tries the dispensing
// unit (0 + inner) on PMDA.
// For indicator 0 the inner search's PMDA query would be the exact
// GTIN just tried, so skip it; for 1/2 it queries the dispensing
// unit (0 + inner), which PMDA may carry even when the sales code
// is absent.
result = await lookupJan(jan.slice(1), jan[0] === '0' ? { ...options, pmdaEnabled: false } : options);
if (result && jan[0] !== '0') result = { ...result, jan, gtin13: jan.slice(1) };
}
} else if (/^0(45|49)/.test(jan)) {
// Leading zero is not an indicator: this is a GTIN-13 (e.g. a case
// sold to consumers under its own JAN) shown in an ITF symbol.
// Search it as the ordinary 13-digit JAN, with no case-pack lookup.
result = await lookupJan(jan.slice(1), options);
} else {
const pmdaHits = pmdaEnabled ? await fetchPmdaJan(jan, fetchTextFn).catch(() => []) : [];
result = mergeSourceResults(jan, [{ source: 'PMDA医薬品情報', group: 'official', hits: pmdaHits }]);
if (!result) {
// General-product ITF-14 (not a drug): derive the GTIN-13 by dropping
// the indicator and recomputing its check digit, then search normally.
const body = jan.slice(1, 13);
const gtin13 = body + gs1CheckDigit(body);
if (isValidJanCheckDigit(gtin13)) {
const inner = await lookupJan(gtin13, options);
if (inner) {
if (jan[0] === '9') {
// Indicator 9 is variable-measure: quantity is indefinite, so
// there is no case pack count to look up.
result = { ...inner, jan, gtin13, variableMeasure: true, itfIndicator: '9',
  shortName: inner.shortName + '（不定貫）' };
} else {
const { pack, source: packSource } = await fetchItfPackInfo(jan, options, inner.name);
result = { ...inner, jan, gtin13, casePack: pack, casePackSource: packSource, itfIndicator: jan[0],
  shortName: inner.shortName + '（ケース' + (pack ? '・' + pack + '入' : '') + '）' };
}
}
}
}
}
}
if (!result && jan.length !== 14) {
// Query all enabled structured sources in parallel and merge per field so
// clean names, brick-and-mortar retail prices, tax info, brands, and used
// prices are combined without one source overwriting another's strengths.
const retailFetchers = retailEnabled && jan.length === 13 ? [
  ['アスクル', fetchAskulJan],
  ['モノタロウ', fetchMonotaroJan],
  ['イオンネットスーパー', fetchAeonShopJan],
  ['西友ネットスーパー', fetchSeiyuJan],
  ['サンドラッグ', fetchSundrugJan],
  ['ツルハドラッグ', fetchTsuruhaJan],
  ['カインズ', fetchCainzJan],
  ['ダイソーネットストア', fetchDaisoJan],
  ['キャンドゥ', fetchCanDoJan],
  ['ワッツオンライン', fetchWattsJan]
] : [];

const [
  pmdaHits,
  aeonRegionalHits,
  retailSettled,
  yahooHits,
  rakutenHits,
  offHits,
  upcHits,
  braveHitsRaw
] = await Promise.all([
  pmdaEnabled && jan.length === 13 ? fetchPmdaJan(jan, fetchTextFn).catch(() => []) : [],
  aeonEnabled ? fetchAeonHokkaidoJan(jan, fetchTextFn).catch(() => []) : [],
  Promise.all(retailFetchers.map(async ([source, fetcher]) => {
    try { return { source, group: 'retail', hits: await fetcher(jan, fetchTextFn) }; }
    catch (error) {
      retailTransientError = true;
      // Record why the source failed (403 vs timeout vs cooldown) so a
      // later mall-price display can be told apart from a real miss.
      console.warn('[jan-source] source=' + source + ' jan=' + jan +
        ' status=' + classifySourceError(error) +
        ' message=' + String(error?.message ?? error) +
        (error?.serverHeader ? ' server=' + error.serverHeader : '') +
        (error?.bodySnippet ? ' body=' + JSON.stringify(error.bodySnippet) : ''));
      // Askul/Monotaro outrank the malls; if one of them failed
      // transiently (e.g. Askul HTTP 403 from GCP, 2026-12-29), a mall
      // price adopted in its place must not be cached as final.
      if (source === 'アスクル' || source === 'モノタロウ') preferredRetailTransientError = true;
      return { source, group: 'retail', hits: [] };
    }
  })),
  yahooAppId ? fetchYahooJan(jan, yahooAppId, fetchJsonFn).catch(() => []) : [],
  rakutenAppId ? fetchRakutenJan(jan, rakutenAppId, fetchJsonFn).catch(() => []) : [],
  fetchOpenFactsJan(jan, fetchJsonFn).catch(() => []),
  upcItemDbEnabled && isOverseasEan(jan) ? fetchUpcItemDbJan(jan, fetchJsonFn, upcItemDbMinIntervalMs).catch(() => []) : [],
  braveToken ? fetchBraveJan(jan, braveToken, fetchJsonFn).catch(() => []) : []
]);

const sourceEntries = [
  { source: 'PMDA医薬品情報', group: 'official', hits: pmdaHits },
  { source: 'イオンネットスーパー', group: 'retail', hits: aeonRegionalHits },
  ...retailSettled,
  { source: 'Yahoo!ショッピング', group: 'mall', hits: yahooHits },
  { source: '楽天市場', group: 'mall', hits: rakutenHits },
  { source: 'Open Food Facts', group: 'catalog', hits: offHits },
  { source: 'UPCitemdb', group: 'catalog', hits: upcHits },
  { source: 'Brave検索', group: 'search', hits: braveHitsRaw }
];

result = mergeSourceResults(jan, sourceEntries);

if (!result?.price && retailEnabled && jan.length === 13 && braveHitsRaw.length > 0 && !braveHitsRaw[0].price) {
  try {
    const enriched = await enrichBraveHitPrice(braveHitsRaw[0], jan, fetchTextFn);
    if (enriched.price) {
      const updatedEntries = sourceEntries.map((entry) =>
        entry.source === 'Brave検索' ? { ...entry, hits: [enriched] } : entry
      );
      result = mergeSourceResults(jan, updatedEntries);
    }
  } catch { retailTransientError = true; }
}
}
if (result && retailTransientError && (!result.price
  || (preferredRetailTransientError && /Yahoo|楽天|Brave/.test(result.price?.source ?? '')))) {
  delete result.lookupVersion;
}
if (result && options.drugPriceIndex && !result.drugPrice) {
const entry = findDrugPrice(options.drugPriceIndex, { gtin: jan, name: result.name });
if (entry) result = { ...result, drugPrice: entry };
}
if (!result && geminiApiKey) {
result = await fetchGeminiJan(jan, geminiApiKey, { model: geminiModel, fetchFn: fetchGeminiFn }).catch(() => null);
}
if (result && cache && !result.doNotCache) cache[jan] = result;
return result;
}

function formatSinglePriceBlock(price, fallbackSource, { isUsed = false } = {}) {
const source = price.source || fallbackSource || '';
const range = price.min === price.max
  ? price.min.toLocaleString('ja-JP') + '円'
  : price.min.toLocaleString('ja-JP') + '〜' + price.max.toLocaleString('ja-JP') + '円';
const approx = price.rounded || price.count > 1 ? '約' : (price.taxRate ? '' : '約');
const taxBadge = price.taxRate === 8 ? '軽減税率8%' : price.taxRate === 10 ? '税10%' : '';
const amountText = price.taxRate && Number.isFinite(price.priceExclTax)
  ? `税抜${approx}${price.priceExclTax.toLocaleString('ja-JP')}円 / 税込${approx}${price.median.toLocaleString('ja-JP')}円（${taxBadge}${price.count > 1 ? '・参考' : ''}）`
  : `約${price.median.toLocaleString('ja-JP')}円（税込・参考）`;

// Pack label for a non-single total: a lot shows its per-unit figure, a
// contents pack (10本入, 6缶パック) shows what pack the total buys. A
// non-single total must never be printed bare, or a 12-bag case total
// reads as the single price (2026-12-29, JAN 4901046963037).
const packLabel = price.singleOnly
  ? ''
  : price.unitPrice
    ? `${price.packCount}${price.packUnit || '本'}ケース（1${price.packUnit || '本'}あたり約${price.unitPrice.toLocaleString('ja-JP')}円）`
    : price.packCount > 1
      ? `${price.packCount}${price.packUnit || '本'}入`
      : 'ケース販売';

if (isUsed) {
  const detail = price.count > 1
    ? `${source ? source + ' ' : ''}${packLabel ? packLabel + ' ' : ''}${price.count}件${price.rounded ? '平均' : 'の中央値'}（${range}）`
    : `${source ? source + ' ' : ''}${packLabel ? packLabel + ' ' : ''}1件`;
  return `中古：${amountText} ${detail}`.trim();
}

const statLabel = price.rounded ? '平均' : 'の中央値';
if (price.singleOnly) {
  if (price.count === 1 && price.taxRate) {
    return `${amountText} ${source}`.trim();
  }
  return `${amountText} ${source} 単品${price.count}件${statLabel}（${range}）`.trim();
}
if (price.unitPrice) {
  const unit = price.packUnit || '本';
  return `${amountText} ${source} ${price.packCount}${unit}ケース${price.count}件${statLabel}（1${unit}あたり約${price.unitPrice.toLocaleString('ja-JP')}円）`.trim();
}
return `${amountText} ${source} ${packLabel}${price.count}件${statLabel}（${range}）`.trim();
}

export function priceText(result) {
const used = result?.usedPrice
  ? '\n' + formatSinglePriceBlock(result.usedPrice, result.source, { isUsed: true })
  : '';
if (!result?.price) return (used ? '新品：不明（価格情報なし）' : '不明（価格情報なし）') + used;
return formatSinglePriceBlock(result.price, result.source) + used;
}

function markdownLink(label, url) {
  const safeLabel = String(label ?? '').replace(/[\[\]]/g, '').trim().slice(0, 80) || url;
  return '[' + safeLabel + '](' + url + ')';
}

export function buildEmbedFields(result, makerInfo = null) {
const fields = [
{ name: result.jan.length === 14 ? 'GTIN-14' : 'JAN', value: result.jan, inline: true }
];
if (result.maker && result.maker !== '不明') {
fields.push({ name: 'ブランド', value: result.maker, inline: true });
}
if (result.genericName) {
fields.push({ name: '一般名／成分名', value: result.genericName, inline: false });
}
if (result.drugPrice) {
fields.push({ name: '薬価', value: drugPriceText(result.drugPrice).replace(/^薬価 /, '') + '（薬価基準）', inline: true });
}
if (result.variableMeasure) {
fields.push({ name: '包装', value: '不定貫商品（GTIN-14・インジケータ9）・数量不定（量り売り等）／基本JAN ' + result.gtin13, inline: false });
} else if (result.casePack !== undefined) {
fields.push({ name: '包装', value: 'ケース（ITF-14）・' + itfIndicatorLabel(result.itfIndicator || result.jan[0]) + (result.casePack ? '・入数 ' + result.casePack + (result.casePackSource === 'name' ? '（商品名検索による推定）' : '') : '・入数はこのITFコードの検索では不明') + '／単品JAN ' + result.gtin13, inline: false });
}
fields.push(
{ name: 'チェックデジット', value: isValidJanCheckDigit(result.jan) ? '✓ 一致' : '✗ 不一致', inline: true },
{ name: 'コード種別', value: classifyJanCode(result.jan).kind, inline: true },
{ name: '小売価格', value: priceText(result), inline: false }
);
if (makerInfo?.code) {
fields.push({ name: 'メーカーコード', value: makerInfo.code + (makerInfo.owner ? '（持ち主：' + makerInfo.owner + '）' : ''), inline: false });
}
if (result.citations?.length) {
fields.push({
name: '出典',
value: result.citations.slice(0, 3).map((citation) => markdownLink(citation.title || citation.url, citation.url)).join('\n').slice(0, 1024),
inline: false
});
}
if (result.searchSuggestions?.length) {
fields.push({
name: 'Google検索候補',
value: result.searchSuggestions.slice(0, 5).map((query) => markdownLink(query, 'https://www.google.com/search?q=' + encodeURIComponent(query))).join('\n').slice(0, 1024),
inline: false
});
}
return fields;
}

export function buildJanEmbedData(result, makerInfo = null) {
if (!result) return null;
return {
title: result.shortName,
description: result.groundedText || (result.name && result.name !== result.shortName ? result.name : null),
fields: buildEmbedFields(result, makerInfo),
imageUrl: result.imageUrl || '',
url: result.url || '',
footer: result.source + (result.doNotCache ? ' / 価格・画像は未確認' : ' / ボタンで商品ラベル（情報＋写真＋バーコード）を印刷できます')
};
}

export function formatJanReply(result) {
if (!result) return null;
const lines = [
`${result.jan.length === 14 ? 'GTIN-14' : 'JAN'} ${result.jan}`,
`商品名：${result.shortName}`
];
if (result.maker && result.maker !== '不明') lines.push(`ブランド：${result.maker}`);
lines.push(`小売価格：${priceText(result)}`);
if (result.name && result.name!== result.shortName) {
lines.push(`正式名称：${result.name}`);
}
if (result.citations?.length) {
lines.push('出典：' + result.citations.slice(0, 3).map((citation) => citation.url).join(' '));
}
if (result.searchSuggestions?.length) {
lines.push('Google検索候補：' + result.searchSuggestions.slice(0, 5).join(' / '));
}
return lines.join('\n');
}
