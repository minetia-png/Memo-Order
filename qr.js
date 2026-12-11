// Memo Order (Issue #156): QR code generator. Byte mode only, versions 1-40, error correction L or M.
// Written for this app from the public QR Code specification (ISO/IEC 18004). No network, no DOM.
// MOQR.encode(text, "L" | "M") -> { size, modules[y][x] (true = dark), version }. MOQR.svg(qr, border) -> SVG markup.
(function (root) {
  "use strict";

  // Error-correction codewords per block, and number of blocks, by version (index 0 unused)
  const ECC_PER_BLOCK = {
    L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28]
  };
  const NUM_BLOCKS = {
    L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49]
  };
  const FORMAT_BITS = { L: 1, M: 0 };
  const MAX_VERSION = 40;

  function utf8(text) {
    if (typeof TextEncoder === "function") return Array.from(new TextEncoder().encode(String(text)));
    const s = unescape(encodeURIComponent(String(text)));
    const out = [];
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  // Number of data + error-correction bits that fit in a version (function patterns excluded)
  function rawModules(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const n = Math.floor(ver / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }

  function dataCodewords(ver, ecl) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver] * NUM_BLOCKS[ecl][ver];
  }

  // Largest text (in UTF-8 bytes) that fits at this level
  function capacity(ecl, maxVersion) {
    const v = Math.min(MAX_VERSION, maxVersion || MAX_VERSION);
    return dataCodewords(v, ecl) - (v < 10 ? 2 : 3);
  }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    const size = ver * 4 + 17;
    const n = Math.floor(ver / 7) + 2;
    const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    const out = [6];
    for (let pos = size - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
    return out;
  }

  // Reed-Solomon over GF(2^8) with polynomial 0x11D
  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xFF;
  }

  function rsDivisor(degree) {
    const out = [];
    for (let i = 0; i < degree - 1; i++) out.push(0);
    out.push(1);
    let rootv = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < out.length; j++) {
        out[j] = gfMul(out[j], rootv);
        if (j + 1 < out.length) out[j] ^= out[j + 1];
      }
      rootv = gfMul(rootv, 2);
    }
    return out;
  }

  function rsRemainder(data, divisor) {
    const out = divisor.map(() => 0);
    for (const b of data) {
      const factor = b ^ out.shift();
      out.push(0);
      for (let i = 0; i < divisor.length; i++) out[i] ^= gfMul(divisor[i], factor);
    }
    return out;
  }

  // Data codewords -> data + error correction, interleaved by block
  function addEcc(data, ver, ecl) {
    const numBlocks = NUM_BLOCKS[ecl][ver];
    const eccLen = ECC_PER_BLOCK[ecl][ver];
    const rawCodewords = Math.floor(rawModules(ver) / 8);
    const numShort = numBlocks - (rawCodewords % numBlocks);
    const shortLen = Math.floor(rawCodewords / numBlocks);
    const divisor = rsDivisor(eccLen);
    const blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i++) {
      const dat = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1));
      k += dat.length;
      const ecc = rsRemainder(dat, divisor);
      if (i < numShort) dat.push(0);   // placeholder so every block has the same length
      blocks.push(dat.concat(ecc));
    }
    const out = [];
    for (let i = 0; i < blocks[0].length; i++) {
      for (let j = 0; j < blocks.length; j++) {
        if (i !== shortLen - eccLen || j >= numShort) out.push(blocks[j][i]);
      }
    }
    return out;
  }

  // Text -> data codewords (byte mode, terminator, padding)
  function dataBytes(bytes, ver, ecl) {
    const capBits = dataCodewords(ver, ecl) * 8;
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    put(0, Math.min(4, capBits - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xEC; bits.length < capBits; pad ^= 0xEC ^ 0x11) put(pad, 8);
    const out = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      out.push(v);
    }
    return out;
  }

  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x, y) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  ];

  function penalty(m) {
    const size = m.length;
    let score = 0;
    let dark = 0;
    const lines = [];
    for (let y = 0; y < size; y++) {
      let row = "";
      let col = "";
      for (let x = 0; x < size; x++) {
        row += m[y][x] ? "1" : "0";
        col += m[x][y] ? "1" : "0";
        if (m[y][x]) dark++;
        if (x + 1 < size && y + 1 < size && m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) score += 3;
      }
      lines.push(row, col);
    }
    for (const line of lines) {
      const runs = line.match(/0+|1+/g) || [];
      for (const r of runs) if (r.length >= 5) score += r.length - 2;
      for (const pat of ["10111010000", "00001011101"]) {
        for (let i = line.indexOf(pat); i >= 0; i = line.indexOf(pat, i + 1)) score += 40;
      }
    }
    const total = size * size;
    score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
    return score;
  }

  function build(codewords, ver, ecl, mask) {
    const size = ver * 4 + 17;
    const m = [];
    const fn = [];
    for (let y = 0; y < size; y++) { m.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
    const setFn = (x, y, dark) => { m[y][x] = !!dark; fn[y][x] = true; };

    for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          const x = cx + dx;
          const y = cy + dy;
          if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, dist !== 2 && dist !== 4);
        }
      }
    }
    const align = alignmentPositions(ver);
    const n = align.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) setFn(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }

    // Format information (error correction level + mask), two copies
    const fdata = (FORMAT_BITS[ecl] << 3) | mask;
    let rem = fdata;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fbits = ((fdata << 10) | rem) ^ 0x5412;
    const fbit = (i) => ((fbits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) setFn(8, i, fbit(i));
    setFn(8, 7, fbit(6));
    setFn(8, 8, fbit(7));
    setFn(7, 8, fbit(8));
    for (let i = 9; i < 15; i++) setFn(14 - i, 8, fbit(i));
    for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, fbit(i));
    for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, fbit(i));
    setFn(8, size - 8, true);

    // Version information (version 7 and up), two copies
    if (ver >= 7) {
      let vrem = ver;
      for (let i = 0; i < 12; i++) vrem = (vrem << 1) ^ ((vrem >>> 11) * 0x1F25);
      const vbits = (ver << 12) | vrem;
      for (let i = 0; i < 18; i++) {
        const bit = ((vbits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFn(a, b, bit);
        setFn(b, a, bit);
      }
    }

    // Codewords in the zigzag order, then the mask
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!fn[y][x] && i < codewords.length * 8) {
            m[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
    }
    return m;
  }

  function encode(text, level) {
    const ecl = level === "M" ? "M" : "L";
    const bytes = utf8(text);
    let ver = 1;
    for (;; ver++) {
      if (ver > MAX_VERSION) throw new Error("QR: text too long (" + bytes.length + " bytes)");
      if (4 + (ver < 10 ? 8 : 16) + bytes.length * 8 <= dataCodewords(ver, ecl) * 8) break;
    }
    const codewords = addEcc(dataBytes(bytes, ver, ecl), ver, ecl);
    let best = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const m = build(codewords, ver, ecl, mask);
      const s = penalty(m);
      if (s < bestScore) { best = m; bestScore = s; }
    }
    return { size: best.length, modules: best, version: ver, level: ecl };
  }

  // SVG markup: one path, light background, `border` quiet modules (4 by the specification)
  function svg(qr, border) {
    const b = border == null ? 4 : border;
    const parts = [];
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) if (qr.modules[y][x]) parts.push("M" + (x + b) + "," + (y + b) + "h1v1h-1z");
    }
    const dim = qr.size + b * 2;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + " " + dim + '" shape-rendering="crispEdges" role="img" aria-label="QR code">' +
      '<rect width="100%" height="100%" fill="#ffffff"/><path d="' + parts.join("") + '" fill="#000000"/></svg>';
  }

  const api = { encode, svg, capacity, dataCodewords, rawModules, alignmentPositions, gfMul, rsDivisor, rsRemainder, MAX_VERSION };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MOQR = api;
})(typeof window !== "undefined" ? window : globalThis);
