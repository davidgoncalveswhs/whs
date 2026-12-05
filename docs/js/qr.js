// WHS WebView: a small QR code maker for the one-time setup code a student shows to staff.
// Version 1 (21 x 21), error correction M, alphanumeric mode: up to 20 characters from
// 0-9, A-Z, space and $%*+-./: which is all the setup code needs. No network, no library.
const QR_ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const QR_SETUP_PREFIX = "WHSSETUP:";
function qrSetupText(code) {
  return QR_SETUP_PREFIX + String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
// Returns rows of booleans (true = dark), or null when the text doesn't fit.
function qrMatrix(text) {
  const value = String(text || "");
  if (!value || value.length > 20 || [...value].some((ch) => QR_ALNUM.indexOf(ch) < 0)) return null;
  const size = 21, dataWords = 16, eccWords = 10;
  const bits = [];
  const push = (number, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((number >>> i) & 1); };
  push(2, 4);
  push(value.length, 9);
  for (let i = 0; i + 1 < value.length; i += 2) push(QR_ALNUM.indexOf(value[i]) * 45 + QR_ALNUM.indexOf(value[i + 1]), 11);
  if (value.length % 2) push(QR_ALNUM.indexOf(value[value.length - 1]), 6);
  push(0, Math.min(4, dataWords * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((sum, bit) => (sum << 1) | bit, 0));
  for (let pad = 0xEC; data.length < dataWords; pad ^= 0xEC ^ 0x11) data.push(pad);

  // Reed-Solomon over GF(256), polynomial 0x11D.
  const times = (x, y) => { let z = 0; for (let i = 7; i >= 0; i -= 1) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };
  const divisor = new Array(eccWords).fill(0);
  divisor[eccWords - 1] = 1;
  let root = 1;
  for (let i = 0; i < eccWords; i += 1) {
    for (let j = 0; j < eccWords; j += 1) {
      divisor[j] = times(divisor[j], root);
      if (j + 1 < eccWords) divisor[j] ^= divisor[j + 1];
    }
    root = times(root, 2);
  }
  const ecc = new Array(eccWords).fill(0);
  data.forEach((byte) => {
    const factor = byte ^ ecc.shift();
    ecc.push(0);
    divisor.forEach((coefficient, i) => { ecc[i] ^= times(coefficient, factor); });
  });
  const words = data.concat(ecc);

  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, on) => { dark[y][x] = !!on; fixed[y][x] = true; };
  for (let i = 0; i < size; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  [[3, 3], [size - 4, 3], [3, size - 4]].forEach(([cx, cy]) => {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      set(x, y, ring !== 2 && ring !== 4);
    }
  });
  const format = (mask) => {
    const info = mask;                       // level M is 00, then the three mask bits
    let rest = info;
    for (let i = 0; i < 10; i += 1) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
    const code = ((info << 10) | rest) ^ 0x5412;
    const bit = (i) => ((code >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (fixed[y][x] || index >= words.length * 8) continue;
        dark[y][x] = ((words[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
        index += 1;
      }
    }
  }
  const masks = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0
  ];
  const applyMask = (mask) => {
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (!fixed[y][x] && masks[mask](x, y)) dark[y][x] = !dark[y][x];
  };
  // Lower is better: long runs, 2 x 2 blocks, finder look-alikes, and an uneven dark share.
  const penalty = () => {
    let score = 0;
    const line = (cells) => {
      let run = 1;
      for (let i = 1; i <= cells.length; i += 1) {
        if (i < cells.length && cells[i] === cells[i - 1]) { run += 1; continue; }
        if (run >= 5) score += run - 2;
        run = 1;
      }
      const text = cells.map((cell) => (cell ? "1" : "0")).join("");
      for (const pattern of ["10111010000", "00001011101"]) {
        for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) score += 40;
      }
    };
    for (let i = 0; i < size; i += 1) { line(dark[i]); line(dark.map((row) => row[i])); }
    for (let y = 0; y + 1 < size; y += 1) for (let x = 0; x + 1 < size; x += 1) {
      if (dark[y][x] === dark[y][x + 1] && dark[y][x] === dark[y + 1][x] && dark[y][x] === dark[y + 1][x + 1]) score += 3;
    }
    const share = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0) / (size * size);
    return score + Math.floor(Math.abs(share * 100 - 50) / 5) * 10;
  };
  let best = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(mask); format(mask);
    const score = penalty();
    if (score < bestScore) { bestScore = score; best = mask; }
    applyMask(mask);
  }
  applyMask(best); format(best);
  return dark;
}
// Black on white whatever the page's colours, with the quiet border scanners need.
function qrSVG(text, label) {
  const rows = qrMatrix(text);
  if (!rows) return "";
  const edge = rows.length + 8;
  let path = "";
  rows.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${edge} ${edge}" role="img" aria-label="${String(label || "").replace(/[&<>"]/g, "")}" shape-rendering="crispEdges"><rect width="${edge}" height="${edge}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
if (typeof module !== "undefined") module.exports = { qrMatrix, qrSVG, qrSetupText };
