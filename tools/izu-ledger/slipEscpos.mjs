// Minimal ESC/POS slip builder for izu-ledger (CP932 text, QR code, rotate180, cut).
// Kept self-contained so discord-barcode-bot stays free of native image dependencies.
import iconv from 'iconv-lite';

const ESC = 0x1b;
const GS = 0x1d;
const FS = 0x1c;
const LF = 0x0a;

const PRINTER_CHAR_FALLBACKS = new Map([
  ['\u00A5', '\\'], ['\u203C', '!!'], ['\u2049', '!?'], ['\uFE0E', ''], ['\uFE0F', ''],
  ['\u301C', '~'], ['\uFF5E', '~'], ['\u2212', '-'], ['\u2010', '-'], ['\u2011', '-'],
  ['\u2012', '-'], ['\u2013', '-'], ['\u2014', '-'], ['\u2015', '-'], ['\uFE58', '-'],
  ['\uFE63', '-'], ['\uFF0D', '-'], ['\u2500', '-'], ['\u2501', '-'], ['\u2502', '|'],
  ['\u2503', '|'], ['\u2514', '+'], ['\u2518', '+'], ['\u251C', '+'], ['\u2524', '+'],
  ['\u2534', '+'], ['\u252C', '+'], ['\u253C', '+']
]);

function isSupportedPrinterChar(char) {
  const encoded = iconv.encode(char, 'cp932');
  if (iconv.decode(encoded, 'cp932') !== char) return false;
  if (encoded.length === 1) {
    const code = encoded[0];
    return (code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xdf);
  }
  if (encoded.length === 2) {
    const code = (encoded[0] << 8) | encoded[1];
    return (code >= 0x8140 && code <= 0xeaad) ||
      (code >= 0xed40 && code <= 0xeefc) ||
      (code >= 0xfa40 && code <= 0xfc4e);
  }
  return false;
}

function normalizePrinterText(value) {
  return Array.from(String(value), (char) => {
    if (char === '\r' || char === '\n' || char === '\t') return char;
    if (char === '\u00A0' || /[\u2000-\u200B\u202F\u205F]/.test(char)) return ' ';
    if (isSupportedPrinterChar(char)) return char;
    return PRINTER_CHAR_FALLBACKS.get(char) ?? '?';
  }).join('');
}

function modalState(lineSpacing) {
  return {
    font: 0, bold: 0, underline: 0, invert: 0, rotate90: 0,
    smoothing: 0, charSpacing: 0, align: 0, lineSpacing, sizeMagW: 1, sizeMagH: 1
  };
}

function updateModalState(state, buffer) {
  if (buffer.length === 3 && buffer[0] === ESC) {
    if (buffer[1] === 0x45) state.bold = buffer[2];
    if (buffer[1] === 0x61) state.align = buffer[2];
  } else if (buffer.length === 3 && buffer[0] === GS && buffer[1] === 0x21) {
    state.sizeMagW = ((buffer[2] >> 4) & 7) + 1;
    state.sizeMagH = (buffer[2] & 7) + 1;
  }
}

function modalPreamble(state) {
  return [
    state.lineSpacing === 'default' ? Buffer.from([ESC, 0x32]) : Buffer.from([ESC, 0x33, state.lineSpacing]),
    Buffer.from([ESC, 0x20, state.charSpacing]),
    Buffer.from([ESC, 0x61, state.align]),
    Buffer.from([ESC, 0x4d, state.font]),
    Buffer.from([ESC, 0x45, state.bold]),
    Buffer.from([ESC, 0x2d, state.underline]),
    Buffer.from([GS, 0x42, state.invert]),
    Buffer.from([ESC, 0x56, state.rotate90]),
    Buffer.from([GS, 0x62, state.smoothing]),
    Buffer.from([GS, 0x21, ((state.sizeMagW - 1) << 4) | (state.sizeMagH - 1)])
  ];
}

export class SlipEscPosBuilder {
  constructor({ rotate180 = false } = {}) {
    this.rotate180 = rotate180;
    this.currentAlign = 'left';
    this.parts = [];
    if (rotate180) {
      this.head = [
        Buffer.from([ESC, 0x40]),
        Buffer.from([ESC, 0x33, 24]),
        Buffer.from([ESC, 0x52, 8]),
        Buffer.from([FS, 0x43, 1]),
        Buffer.from([FS, 0x26])
      ];
      this.groups = [{ segments: [], states: [], cut: null, preCutFeed: 0 }];
      this.pending = [];
      this.modalState = modalState(24);
      this.pendingState = modalState(24);
    } else {
      this.raw(Buffer.from([ESC, 0x40]));
      this.raw(Buffer.from([ESC, 0x33, 24]));
      this.raw(Buffer.from([ESC, 0x52, 8]));
      this.raw(Buffer.from([FS, 0x43, 1]));
      this.raw(Buffer.from([FS, 0x26]));
    }
  }

  raw(buffer) {
    const copy = Buffer.from(buffer);
    if (this.rotate180) {
      updateModalState(this.modalState, copy);
      this.pending.push(copy);
    } else {
      this.parts.push(copy);
    }
    return this;
  }

  align(value) {
    const map = { left: 0, center: 1, right: 2 };
    this.currentAlign = Object.hasOwn(map, value) ? value : 'left';
    this.raw(Buffer.from([ESC, 0x61, map[value] ?? 0]));
    return this;
  }

  bold(enabled) {
    this.raw(Buffer.from([ESC, 0x45, enabled ? 1 : 0]));
    return this;
  }

  size(widthMult, heightMult) {
    const n = ((widthMult - 1) << 4) | (heightMult - 1);
    this.raw(Buffer.from([GS, 0x21, n]));
    return this;
  }

  text(value = '') {
    if (!value) return this;
    this.raw(iconv.encode(normalizePrinterText(value), 'cp932'));
    return this;
  }

  line(value = '') {
    this.text(value);
    this.feed(1);
    return this;
  }

  feed(lines = 1) {
    const count = Math.max(0, lines);
    this.raw(Buffer.alloc(count, LF));
    if (this.rotate180 && count >= 1) {
      this.groups.at(-1).segments.push(this.pending);
      this.groups.at(-1).states.push(this.pendingState);
      this.pending = [];
      this.pendingState = { ...this.modalState };
    }
    return this;
  }

  qrCode(value, { moduleSize = 6, errorCorrection = 'M' } = {}) {
    const data = Buffer.from(value, 'utf8');
    if (data.length === 0 || data.length > 7089) return this;
    const safeModuleSize = Math.min(Math.max(moduleSize, 1), 16);
    const errorMap = { L: 48, M: 49, Q: 50, H: 51 };
    const errorValue = errorMap[String(errorCorrection).toUpperCase()] ?? errorMap.M;
    const storeLength = data.length + 3;
    const previousAlign = this.currentAlign;
    this.align('center');
    this.raw(Buffer.from([GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]));
    this.raw(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, safeModuleSize]));
    this.raw(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, errorValue]));
    this.raw(Buffer.from([GS, 0x28, 0x6b, storeLength & 0xff, (storeLength >> 8) & 0xff, 0x31, 0x50, 0x30]));
    this.raw(data);
    this.raw(Buffer.from([GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30]));
    this.feed(1);
    this.align(previousAlign);
    return this;
  }

  cut(mode = 'partial') {
    if (mode === 'none') {
      this.feed(2);
      return this;
    }
    const command = mode === 'full'
      ? Buffer.from([GS, 0x56, 0x41, 0])
      : mode === 'partial3'
        ? Buffer.from([ESC, 0x6d])
        : Buffer.from([ESC, 0x69]);
    if (this.rotate180) {
      this.groups.at(-1).preCutFeed = 4;
      if (this.pending.length > 0) {
        this.groups.at(-1).segments.push(this.pending);
        this.groups.at(-1).states.push(this.pendingState);
        this.pending = [];
        this.pendingState = { ...this.modalState };
      }
      this.groups.at(-1).cut = command;
      this.groups.push({ segments: [], states: [], cut: null, preCutFeed: 0 });
      return this;
    }
    this.feed(4);
    this.raw(command);
    return this;
  }

  build() {
    if (this.rotate180) {
      const groups = this.groups.map(({ segments, states, cut, preCutFeed }) => ({
        segments: [...segments], states: [...states], cut, preCutFeed
      }));
      if (this.pending.length > 0) {
        groups.at(-1).segments.push(this.pending);
        groups.at(-1).states.push(this.pendingState);
      }
      return Buffer.concat([
        ...this.head,
        Buffer.from([ESC, 0x7b, 1]),
        ...groups.flatMap(({ segments, states, cut, preCutFeed }) => [
          ...segments.slice().reverse().flatMap((segment, index) => [
            ...modalPreamble(states[segments.length - 1 - index]),
            ...segment
          ]),
          ...(preCutFeed ? [Buffer.alloc(preCutFeed, LF)] : []),
          ...(cut ? [cut] : [])
        ])
      ]);
    }
    return Buffer.concat(this.parts);
  }
}
