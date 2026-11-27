// Lossless PNG re-encoder for png-squeeze-01.
// PNG codec helpers (CRC-32, Adler-32, chunk writer, filters, decoder) adapted from make.fun's png-squeeze-01 kit png.mjs (MIT).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

// --- PNG Codec (adapted from png-squeeze-01 kit png.mjs, MIT) ---
const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const CH_BY_CT = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

const CRC_T = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_T[n] = c;
}

function crc32(b, s, e) {
  let c = -1;
  for (let i = s; i < e; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function adler32(b) {
  let a = 1, d = 0, n = b.length;
  for (let i = 0; i < n; ) {
    const end = i + 5552 < n ? i + 5552 : n;
    for (; i < end; i++) { a += b[i]; d += a; }
    a %= 65521;
    d %= 65521;
  }
  return ((d << 16) | a) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8, w = 0, h = 0, ct = 0, pal = null, trns = null;
  const idats = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      w = dv.getUint32(0); h = dv.getUint32(4); ct = data[9];
    } else if (type === 'PLTE') pal = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
  }
  const bpp = CH_BY_CT[ct], stride = w * bpp;
  const raw = inflateSync(idats.length === 1 ? idats[0] : Buffer.concat(idats));
  const samples = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride, p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    else if (ft === 2) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    else if (ft === 3) for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    else for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? samples[o + i - bpp] : 0;
      const b = y > 0 ? samples[p + i] : 0;
      const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
      samples[o + i] = raw[src + i] + paeth(a, b, c);
    }
  }
  if (ct === 6) return { width: w, height: h, rgba: samples };
  const n = w * h, rgba = new Uint8Array(n * 4);
  if (ct === 2) {
    const key = trns ? (trns[1] << 16) | (trns[3] << 8) | trns[5] : -1;
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (ct === 0) {
    const key = trns ? trns[1] : -1;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i]; rgba[d] = rgba[d + 1] = rgba[d + 2] = g; rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s]; rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = pal.length / 3, lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = pal[e * 3]; lut[e * 4 + 1] = pal[e * 3 + 1]; lut[e * 4 + 2] = pal[e * 3 + 2];
      lut[e * 4 + 3] = trns && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i] * 4;
      rgba[d] = lut[e]; rgba[d + 1] = lut[e + 1]; rgba[d + 2] = lut[e + 2]; rgba[d + 3] = lut[e + 3];
    }
  }
  return { width: w, height: h, rgba };
}

function pngOfForm(w, h, form, idat) {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = form.ct;
  const chunks = [['IHDR', ihdr]];
  if (form.plte) chunks.push(['PLTE', form.plte]);
  if (form.trns) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat], ['IEND', new Uint8Array(0)]);
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const ov = new DataView(out.buffer);
  out.set(SIG, 0);
  let at = 8;
  for (const [t, d] of chunks) {
    ov.setUint32(at, d.length);
    out[at + 4] = t.charCodeAt(0); out[at + 5] = t.charCodeAt(1);
    out[at + 6] = t.charCodeAt(2); out[at + 7] = t.charCodeAt(3);
    out.set(d, at + 8);
    ov.setUint32(at + 8 + d.length, crc32(out, at + 4, at + 8 + d.length));
    at += 12 + d.length;
  }
  return out;
}

function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
  } else if (type === 1) {
    for (let i = 0; i < bpp; i++) out[i] = cur[i];
    for (let i = bpp; i < n; i++) out[i] = cur[i] - cur[i - bpp];
  } else if (type === 2) {
    if (prev === null) out.set(cur);
    else for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
  } else if (type === 3) {
    if (prev === null) {
      for (let i = 0; i < bpp; i++) out[i] = cur[i];
      for (let i = bpp; i < n; i++) out[i] = cur[i] - (cur[i - bpp] >> 1);
    } else {
      for (let i = 0; i < bpp; i++) out[i] = cur[i] - (prev[i] >> 1);
      for (let i = bpp; i < n; i++) out[i] = cur[i] - ((cur[i - bpp] + prev[i]) >> 1);
    }
  } else {
    if (prev === null) {
      for (let i = 0; i < bpp; i++) out[i] = cur[i];
      for (let i = bpp; i < n; i++) out[i] = cur[i] - cur[i - bpp];
    } else {
      for (let i = 0; i < bpp; i++) out[i] = cur[i] - prev[i];
      for (let i = bpp; i < n; i++) {
        const a = cur[i - bpp], b = prev[i], c = prev[i - bpp];
        const p = a + b - c;
        const pa = p > a ? p - a : a - p;
        const pb = p > b ? p - b : b - p;
        const pc = p > c ? p - c : c - p;
        out[i] = cur[i] - (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
      }
    }
  }
}

// --- Image Analysis & Colour Forms ---
function wordsOf(rgba) {
  const buf = (rgba.byteOffset & 3) === 0 ? rgba : rgba.slice();
  return new Uint32Array(buf.buffer, buf.byteOffset, buf.length >>> 2);
}

function analyse(rgba) {
  const n = rgba.length >>> 2, u32 = wordsOf(rgba);
  let opaque = true, grey = true, many = false;
  const counts = new Map();
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i], k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many ? null : [...counts.keys()].map((w) => {
    const b = new Uint8Array(Uint32Array.of(w).buffer);
    return { r: b[0], g: b[1], b: b[2], a: b[3], word: w, count: counts.get(w) };
  });
  return { opaque, grey, colours, u32 };
}

function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  if (ct === 6) return rgba;
  const n = rgba.length >>> 2, ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  if (ct === 0) for (let i = 0, d = 0; i < n; i++, d += 4) out[i] = rgba[d];
  else if (ct === 4) for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 2) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
  else for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += 3) { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  return out;
}

function buildPaletteForm(u32, entries) {
  const m = entries.length;
  const idxMap = new Map();
  const plte = new Uint8Array(m * 3);
  let trans = 0;
  for (let i = 0; i < m; i++) {
    const c = entries[i];
    idxMap.set(c.word, i);
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) trans = i + 1;
  }
  const trns = trans === 0 ? null : Uint8Array.from(entries.slice(0, trans), c => c.a);
  const indices = new Uint8Array(u32.length);
  for (let i = 0; i < u32.length; i++) indices[i] = idxMap.get(u32[i]);
  return { ct: 3, bpp: 1, samples: indices, plte, trns };
}

function orderPaletteCooccur(colours, u32, w, h) {
  const trans = colours.filter(c => c.a !== 255).sort((x, y) => x.a - y.a || y.count - x.count || x.word - y.word);
  const opq = colours.filter(c => c.a === 255).sort((x, y) => y.count - x.count || x.word - y.word);
  const m = opq.length;
  if (m <= 2) return [...trans, ...opq];
  const map = new Map();
  for (let i = 0; i < m; i++) map.set(opq[i].word, i);
  const adj = new Int32Array(m * m);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const a = map.get(u32[row + x]);
      if (a === undefined) continue;
      if (x > 0) {
        const b = map.get(u32[row + x - 1]);
        if (b !== undefined && a !== b) { adj[a * m + b]++; adj[b * m + a]++; }
      }
      if (y > 0) {
        const b = map.get(u32[row - w + x]);
        if (b !== undefined && a !== b) { adj[a * m + b]++; adj[b * m + a]++; }
      }
    }
  }
  const used = new Uint8Array(m);
  const ordered = [opq[0]];
  used[0] = 1;
  let cur = 0;
  for (let step = 1; step < m; step++) {
    let best = -1, bestW = -1;
    const base = cur * m;
    for (let j = 0; j < m; j++) {
      if (used[j]) continue;
      const wt = adj[base + j];
      if (wt > bestW || (wt === bestW && opq[j].count > opq[best].count)) { bestW = wt; best = j; }
    }
    used[best] = 1;
    ordered.push(opq[best]);
    cur = best;
  }
  return [...trans, ...ordered];
}

function formsOf(rgba, w, h) {
  const { opaque, grey, colours, u32 } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    const lum = c => 299 * c.r + 587 * c.g + 114 * c.b;
    const byCount = [...colours].sort((x, y) => {
      const ta = x.a === 255 ? 1 : 0, tb = y.a === 255 ? 1 : 0;
      if (ta !== tb) return ta - tb;
      if (ta === 0 && x.a !== y.a) return x.a - y.a;
      return y.count - x.count || x.word - y.word;
    });
    const byLum = [...colours].sort((x, y) => {
      const ta = x.a === 255 ? 1 : 0, tb = y.a === 255 ? 1 : 0;
      if (ta !== tb) return ta - tb;
      if (ta === 0 && x.a !== y.a) return x.a - y.a;
      return lum(x) - lum(y) || x.word - y.word;
    });
    forms.push({ ...buildPaletteForm(u32, byCount), filters: [0] });
    forms.push({ ...buildPaletteForm(u32, byLum), filters: [0, 1, 2, 'minsum'] });
    if (colours.length > 2 && colours.length <= 128) {
      const byCo = orderPaletteCooccur(colours, u32, w, h);
      forms.push({ ...buildPaletteForm(u32, byCo), filters: [0, 1, 'minsum'] });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = (opaque || key !== null) ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = (opaque || key !== null) ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 255, 0, key & 255);
  }
  const bpp = CH_BY_CT[ct];
  const chFilters = bpp <= 2
    ? [0, 1, 2, 3, 4, 'minsum', 'pairs', 'entropy', 'vit8', 'brute3']
    : [0, 1, 2, 3, 4, 'minsum', 'pairs', 'entropy', 'vit8'];
  forms.push({ ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: chFilters });
  return forms;
}

// --- Filter Strategies ---
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}

const _hist = new Int32Array(256);
function rowEntropy(row) {
  _hist.fill(0);
  const n = row.length;
  for (let i = 0; i < n; i++) _hist[row[i]]++;
  let e = 0;
  for (let i = 0; i < 256; i++) {
    const c = _hist[i];
    if (c > 0) e -= c * Math.log2(c);
  }
  return e;
}

function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) { seen[pair] = stamp; n++; }
  }
  return n;
}

const ZLIB_SCREEN = { level: 4, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY };

// Exact Viterbi DP over 8-row strips across multiple transition penalties + 1-row transition polishing
function filterViterbi8(samples, w, h, bpp, raw) {
  const stripH = 8, stride = w * bpp, rlen = stride + 1;
  const nStrips = Math.ceil(h / stripH);
  const cost = Array.from({ length: nStrips }, () => new Float64Array(5));
  const prevBuf = Array.from({ length: 5 }, () => new Uint8Array(stripH * rlen));
  const curBuf = new Uint8Array(stripH * rlen);
  const dictLim = Math.min(32768, stripH * rlen);

  for (let s = 0; s < nStrips; s++) {
    const y0 = s * stripH, rows = y0 + stripH <= h ? stripH : h - y0, blen = rows * rlen;
    for (let t = 0; t < 5; t++) {
      for (let r = 0; r < rows; r++) {
        const y = y0 + r;
        curBuf[r * rlen] = t;
        filterRow(t, samples.subarray(y * stride, (y + 1) * stride), y === 0 ? null : samples.subarray((y - 1) * stride, y * stride), bpp, curBuf.subarray(r * rlen + 1, (r + 1) * rlen));
      }
      cost[s][t] = deflateSync(curBuf.subarray(0, blen), s === 0 ? { level: 4, memLevel: 8 } : { level: 4, memLevel: 8, dictionary: prevBuf[t].subarray(prevBuf[t].length - dictLim) }).length;
      if (rows === stripH) prevBuf[t].set(curBuf.subarray(0, blen));
    }
  }

  const penalties = [40, 100, 220, 450];
  const dp = Array.from({ length: nStrips }, () => new Float64Array(5));
  const bt = Array.from({ length: nStrips }, () => new Uint8Array(5));
  const sched = new Uint8Array(nStrips);
  const rowFilt = new Uint8Array(h);
  const bestRowFilt = new Uint8Array(h);
  const trialRaw = new Uint8Array(h * rlen);
  let bestZ = Infinity, lastKey = '';

  for (const pen of penalties) {
    for (let t = 0; t < 5; t++) dp[0][t] = cost[0][t];
    for (let s = 1; s < nStrips; s++) {
      for (let t = 0; t < 5; t++) {
        let best = 1e18, bestP = 0;
        for (let pt = 0; pt < 5; pt++) {
          const v = dp[s - 1][pt] + cost[s][t] + (pt === t ? 0 : pen);
          if (v < best) { best = v; bestP = pt; }
        }
        dp[s][t] = best; bt[s][t] = bestP;
      }
    }
    let lastT = 0;
    for (let t = 1; t < 5; t++) if (dp[nStrips - 1][t] < dp[nStrips - 1][lastT]) lastT = t;
    sched[nStrips - 1] = lastT;
    for (let s = nStrips - 2; s >= 0; s--) sched[s] = bt[s + 1][sched[s + 1]];

    const key = sched.join('');
    if (key === lastKey) continue;
    lastKey = key;

    for (let s = 0; s < nStrips; s++) {
      const y0 = s * stripH, y1 = y0 + stripH < h ? y0 + stripH : h, t = sched[s];
      for (let y = y0; y < y1; y++) {
        rowFilt[y] = t;
        const at = y * rlen;
        trialRaw[at] = t;
        filterRow(t, samples.subarray(y * stride, (y + 1) * stride), y === 0 ? null : samples.subarray((y - 1) * stride, y * stride), bpp, trialRaw.subarray(at + 1, at + rlen));
      }
    }
    const zLen = deflateSync(trialRaw, ZLIB_SCREEN).length;
    if (zLen < bestZ) {
      bestZ = zLen;
      raw.set(trialRaw);
      bestRowFilt.set(rowFilt);
    }
  }

  // Polish every filter transition boundary to exact 1-row precision (~20ms)
  const transitions = [];
  for (let y = 1; y < h; y++) if (bestRowFilt[y] !== bestRowFilt[y - 1]) transitions.push(y);
  if (transitions.length > 0 && transitions.length <= 24) {
    const winBuf = new Uint8Array(16 * rlen);
    const fA = Array.from({ length: 16 }, () => new Uint8Array(rlen));
    const fB = Array.from({ length: 16 }, () => new Uint8Array(rlen));
    for (const ty of transitions) {
      const tA = bestRowFilt[ty - 1], tB = bestRowFilt[ty];
      const yStart = ty > 8 ? ty - 8 : 0;
      const yEnd = ty + 8 < h ? ty + 8 : h;
      const len = yEnd - yStart;
      for (let k = 0; k < len; k++) {
        const y = yStart + k;
        const cur = samples.subarray(y * stride, (y + 1) * stride);
        const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
        fA[k][0] = tA; filterRow(tA, cur, prev, bpp, fA[k].subarray(1));
        fB[k][0] = tB; filterRow(tB, cur, prev, bpp, fB[k].subarray(1));
      }
      const before = raw.subarray(yStart * rlen > 16384 ? yStart * rlen - 16384 : 0, yStart * rlen);
      let bestSplit = ty - yStart, bestCost = Infinity;
      for (let sp = 1; sp < len; sp++) {
        for (let k = 0; k < sp; k++) winBuf.set(fA[k], k * rlen);
        for (let k = sp; k < len; k++) winBuf.set(fB[k], k * rlen);
        const c = deflateSync(winBuf.subarray(0, len * rlen), before.length === 0 ? { level: 4, memLevel: 8 } : { level: 4, memLevel: 8, dictionary: before }).length;
        if (c < bestCost) { bestCost = c; bestSplit = sp; }
      }
      for (let k = 0; k < bestSplit; k++) { bestRowFilt[yStart + k] = tA; raw.set(fA[k], (yStart + k) * rlen); }
      for (let k = bestSplit; k < len; k++) { bestRowFilt[yStart + k] = tB; raw.set(fB[k], (yStart + k) * rlen); }
    }
  }
  return raw;
}

function filterBruteRow(samples, w, h, bpp, pen, lvl, dictLim, raw) {
  const stride = w * bpp, rlen = stride + 1;
  const trial = Array.from({ length: 5 }, (_, t) => { const r = new Uint8Array(rlen); r[0] = t; return r; });
  let prevT = -1;
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prow = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * rlen;
    const before = raw.subarray(at > dictLim ? at - dictLim : 0, at);
    let bestT = 0, bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prow, bpp, trial[t].subarray(1));
      let cost = deflateSync(trial[t], before.length === 0 ? { level: lvl, memLevel: 8 } : { level: lvl, memLevel: 8, dictionary: before }).length;
      if (prevT >= 0 && t !== prevT) cost += pen;
      if (cost < bestCost) { bestCost = cost; bestT = t; }
    }
    raw.set(trial[bestT], at);
    prevT = bestT;
  }
  return raw;
}

function filtered(samples, w, h, bpp, choice, raw) {
  const stride = w * bpp, rlen = stride + 1;
  if (choice === 'vit8') return filterViterbi8(samples, w, h, bpp, raw);
  if (choice === 'brute3') return filterBruteRow(samples, w, h, bpp, 3, 4, 32768, raw);
  if (typeof choice === 'number') {
    for (let y = 0; y < h; y++) {
      const at = y * rlen;
      raw[at] = choice;
      filterRow(choice, samples.subarray(y * stride, (y + 1) * stride), y === 0 ? null : samples.subarray((y - 1) * stride, y * stride), bpp, raw.subarray(at + 1, at + rlen));
    }
    return raw;
  }
  const trial = Array.from({ length: 5 }, (_, t) => { const r = new Uint8Array(rlen); r[0] = t; return r; });
  const seen = choice === 'pairs' ? new Uint32Array(65536) : null;
  let stamp = 0;
  for (let y = 0; y < h; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prow = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let bestT = 0, bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      const sub = trial[t].subarray(1);
      filterRow(t, cur, prow, bpp, sub);
      const cost = choice === 'minsum' ? signedSum(sub) : choice === 'pairs' ? pairsOf(sub, seen, ++stamp) : rowEntropy(sub);
      if (cost < bestCost) { bestCost = cost; bestT = t; }
    }
    raw.set(trial[bestT], y * rlen);
  }
  return raw;
}

// ============================================================================
// ZOPFLI-STYLE OPTIMAL-PARSING DEFLATE ENCODER (Pure JS, RFC 1951)
// ============================================================================
const LEN_SYM = new Uint16Array(259);
const LEN_EXB = new Uint8Array(259);
const LEN_BASE = new Uint16Array(29);
const LEN_EBITS = Uint8Array.of(0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0);
{
  let base = 3;
  for (let i = 0; i < 28; i++) {
    LEN_BASE[i] = base;
    const span = 1 << LEN_EBITS[i];
    for (let k = 0; k < span; k++) { LEN_SYM[base + k] = 257 + i; LEN_EXB[base + k] = LEN_EBITS[i]; }
    base += span;
  }
  LEN_BASE[28] = 258; LEN_SYM[258] = 285; LEN_EXB[258] = 0;
}

const DIST_BASE = new Uint16Array(30);
const DIST_EBITS = new Uint8Array(30);
const DIST_SYM_SMALL = new Uint8Array(513);
{
  for (let c = 0; c < 30; c++) {
    const eb = c < 4 ? 0 : (c - 2) >> 1;
    DIST_EBITS[c] = eb;
    DIST_BASE[c] = c < 4 ? c + 1 : 1 + ((2 + (c & 1)) << eb);
  }
  for (let d = 1; d <= 512; d++) {
    let c = 0;
    while (c < 29 && DIST_BASE[c + 1] <= d) c++;
    DIST_SYM_SMALL[d] = c;
  }
}
function distSym(d) {
  if (d <= 512) return DIST_SYM_SMALL[d];
  const x = d - 1;
  const msb = 31 - Math.clz32(x);
  return (msb << 1) + ((x >>> (msb - 1)) & 1);
}

const CL_ORDER = Uint8Array.of(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15);
const FIX_LL_LEN = new Uint8Array(288);
for (let i = 0; i <= 143; i++) FIX_LL_LEN[i] = 8;
for (let i = 144; i <= 255; i++) FIX_LL_LEN[i] = 9;
for (let i = 256; i <= 279; i++) FIX_LL_LEN[i] = 7;
for (let i = 280; i <= 287; i++) FIX_LL_LEN[i] = 8;
const FIX_D_LEN = new Uint8Array(32).fill(5);
const DP_BUCKETS = Uint16Array.of(20, 24, 28, 34, 42, 50, 58, 66, 82, 98, 114, 130, 162, 194, 226);

// Exact Length-Limited Huffman via Package-Merge
const PM_MAX_NODES = 10000;
const pmW = new Float64Array(PM_MAX_NODES);
const pmL = new Int32Array(PM_MAX_NODES);
const pmR = new Int32Array(PM_MAX_NODES);
const pmCnt = new Int32Array(PM_MAX_NODES);
const pmListA = new Int32Array(600);
const pmListB = new Int32Array(600);
const pmPkg = new Int32Array(300);
const pmSyms = new Int32Array(300);

function buildCodeLengths(freqs, n, maxBits, outLen) {
  outLen.fill(0, 0, n);
  let m = 0;
  for (let i = 0; i < n; i++) if (freqs[i] > 0) pmSyms[m++] = i;
  if (m === 0) return;
  if (m === 1) { outLen[pmSyms[0]] = 1; return; }
  if (m === 2) { outLen[pmSyms[0]] = 1; outLen[pmSyms[1]] = 1; return; }
  for (let i = 1; i < m; i++) {
    const s = pmSyms[i], fs = freqs[s];
    let j = i - 1;
    while (j >= 0 && (freqs[pmSyms[j]] > fs || (freqs[pmSyms[j]] === fs && pmSyms[j] > s))) {
      pmSyms[j + 1] = pmSyms[j];
      j--;
    }
    pmSyms[j + 1] = s;
  }

  let nodes = 0, prevLen = m;
  for (let i = 0; i < m; i++) {
    pmW[nodes] = freqs[pmSyms[i]];
    pmL[nodes] = -1; pmR[nodes] = pmSyms[i];
    pmListA[i] = nodes++;
  }
  let curList = pmListA, nextList = pmListB;

  for (let depth = 1; depth < maxBits; depth++) {
    const numPkg = prevLen >> 1;
    for (let k = 0; k < numPkg; k++) {
      const a = curList[k * 2], b = curList[k * 2 + 1];
      pmW[nodes] = pmW[a] + pmW[b];
      pmL[nodes] = a; pmR[nodes] = b;
      pmPkg[k] = nodes++;
    }
    let i = 0, j = 0, out = 0;
    while (i < m && j < numPkg) {
      if (freqs[pmSyms[i]] <= pmW[pmPkg[j]]) nextList[out++] = i++;
      else nextList[out++] = pmPkg[j++];
    }
    while (i < m) nextList[out++] = i++;
    while (j < numPkg) nextList[out++] = pmPkg[j++];
    prevLen = out;
    const tmp = curList; curList = nextList; nextList = tmp;
  }

  pmCnt.fill(0, 0, nodes);
  const take = 2 * m - 2;
  for (let i = 0; i < take; i++) pmCnt[curList[i]]++;
  for (let idx = nodes - 1; idx >= m; idx--) {
    const c = pmCnt[idx];
    if (c > 0) { pmCnt[pmL[idx]] += c; pmCnt[pmR[idx]] += c; }
  }
  for (let i = 0; i < m; i++) outLen[pmSyms[i]] = pmCnt[i];
}

const _rleGood = new Uint8Array(286);
function optimizeCountsForRle(counts, n, out) {
  let len = n;
  while (len > 0 && counts[len - 1] === 0) len--;
  for (let i = 0; i < n; i++) out[i] = counts[i];
  if (len === 0) return;
  _rleGood.fill(0, 0, len);
  let sym = out[0], stride = 0;
  for (let i = 0; i <= len; i++) {
    if (i === len || out[i] !== sym) {
      if ((sym === 0 && stride >= 5) || (sym !== 0 && stride >= 7)) {
        for (let k = i - stride; k < i; k++) _rleGood[k] = 1;
      }
      stride = 1;
      if (i < len) sym = out[i];
    } else stride++;
  }
  stride = 0;
  let limit = out[0], sum = 0;
  for (let i = 0; i <= len; i++) {
    if (i === len || _rleGood[i] || (out[i] === 0 && limit !== 0) || (out[i] !== 0 && limit === 0) || Math.abs(out[i] - limit) >= 4) {
      if (stride >= 4 || (stride >= 3 && sum === 0)) {
        let count = Math.floor((sum + (stride >> 1)) / stride);
        if (count < 1) count = 1;
        if (sum === 0) count = 0;
        for (let k = i - stride; k < i; k++) out[k] = count;
      }
      stride = 0; sum = 0;
      if (i < len - 3) limit = Math.floor((out[i] + out[i + 1] + out[i + 2] + out[i + 3] + 2) / 4);
      else if (i < len) limit = out[i];
      else limit = 0;
    }
    stride++;
    if (i < len) sum += out[i];
  }
}

function buildCanonicalCodes(lens, n, outCodes) {
  const blCount = new Int32Array(16);
  for (let i = 0; i < n; i++) blCount[lens[i]]++;
  blCount[0] = 0;
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  for (let i = 0; i < n; i++) {
    const l = lens[i];
    if (l === 0) { outCodes[i] = 0; continue; }
    let c = nextCode[l]++, rev = 0;
    for (let b = 0; b < l; b++) { rev = (rev << 1) | (c & 1); c >>>= 1; }
    outCodes[i] = rev;
  }
}

const _comb = new Uint8Array(320);
const _clFreq = new Int32Array(19);
const _clLens = new Uint8Array(19);
const _rleSym = new Uint8Array(320);
const _rleEx = new Uint8Array(320);
const _dZeroFix = new Uint8Array(30);
_dZeroFix[0] = 1;

function evalRleHeaderBits(total, use16, use1718, record) {
  _clFreq.fill(0);
  let rlen = 0;
  for (let i = 0; i < total; ) {
    const v = _comb[i];
    let run = 1;
    while (i + run < total && _comb[i + run] === v) run++;
    if (v === 0 && use1718 && run >= 3) {
      let rem = run;
      while (rem >= 11) {
        const take = rem > 138 ? 138 : rem;
        if (record) { _rleSym[rlen] = 18; _rleEx[rlen] = take - 11; }
        rlen++; _clFreq[18]++; rem -= take;
      }
      if (rem >= 3) {
        if (record) { _rleSym[rlen] = 17; _rleEx[rlen] = rem - 3; }
        rlen++; _clFreq[17]++; rem = 0;
      }
      while (rem-- > 0) {
        if (record) { _rleSym[rlen] = 0; _rleEx[rlen] = 0; }
        rlen++; _clFreq[0]++;
      }
    } else if (v !== 0 && use16 && run >= 4) {
      if (record) { _rleSym[rlen] = v; _rleEx[rlen] = 0; }
      rlen++; _clFreq[v]++;
      let rem = run - 1;
      while (rem >= 3) {
        const take = rem > 6 ? 6 : rem;
        if (record) { _rleSym[rlen] = 16; _rleEx[rlen] = take - 3; }
        rlen++; _clFreq[16]++; rem -= take;
      }
      while (rem-- > 0) {
        if (record) { _rleSym[rlen] = v; _rleEx[rlen] = 0; }
        rlen++; _clFreq[v]++;
      }
    } else {
      for (let k = 0; k < run; k++) {
        if (record) { _rleSym[rlen] = v; _rleEx[rlen] = 0; }
        rlen++; _clFreq[v]++;
      }
    }
    i += run;
  }
  buildCodeLengths(_clFreq, 19, 7, _clLens);
  let nCL = 19;
  while (nCL > 4 && _clLens[CL_ORDER[nCL - 1]] === 0) nCL--;
  let bits = 14 + nCL * 3;
  for (let i = 0; i < 19; i++) {
    const f = _clFreq[i];
    if (f > 0) bits += f * (_clLens[i] + (i === 16 ? 2 : i === 17 ? 3 : i === 18 ? 7 : 0));
  }
  return record ? { bits, nCL, rlen } : bits;
}

function bestDynamicHeaderBits(llLens, dLens) {
  let nLL = 286;
  while (nLL > 257 && llLens[nLL - 1] === 0) nLL--;
  let nD = 30;
  while (nD > 1 && dLens[nD - 1] === 0) nD--;
  const dUse = (nD === 1 && dLens[0] === 0) ? _dZeroFix : dLens;
  _comb.set(llLens.subarray(0, nLL), 0);
  _comb.set(dUse.subarray(0, nD), nLL);
  const total = nLL + nD;
  let best = 1e9;
  for (let m = 0; m < 4; m++) {
    const b = evalRleHeaderBits(total, (m & 1) !== 0, (m & 2) !== 0, false);
    if (b < best) best = b;
  }
  return best;
}

function buildBestDynamicHeader(llLens, dLens) {
  let nLL = 286;
  while (nLL > 257 && llLens[nLL - 1] === 0) nLL--;
  let nD = 30;
  while (nD > 1 && dLens[nD - 1] === 0) nD--;
  const dUse = (nD === 1 && dLens[0] === 0) ? _dZeroFix : dLens;
  _comb.set(llLens.subarray(0, nLL), 0);
  _comb.set(dUse.subarray(0, nD), nLL);
  const total = nLL + nD;
  let bestM = 0, bestB = 1e9;
  for (let m = 0; m < 4; m++) {
    const b = evalRleHeaderBits(total, (m & 1) !== 0, (m & 2) !== 0, false);
    if (b < bestB) { bestB = b; bestM = m; }
  }
  const info = evalRleHeaderBits(total, (bestM & 1) !== 0, (bestM & 2) !== 0, true);
  return {
    bits: info.bits, nLL, nD, nCL: info.nCL,
    clLens: _clLens.slice(),
    rleSym: _rleSym.slice(0, info.rlen),
    rleEx: _rleEx.slice(0, info.rlen),
  };
}

const _tmpLL = new Uint8Array(286);
const _tmpDL = new Uint8Array(30);
const _optLLF = new Int32Array(286);
const _optDF = new Int32Array(30);
const _optLLL = new Uint8Array(286);
const _optDL = new Uint8Array(30);

function bestDynamicTreeAndBits(llFreq, dFreq, extraBitsSum, outLLLen, outDLen) {
  buildCodeLengths(llFreq, 286, 15, outLLLen);
  buildCodeLengths(dFreq, 30, 15, outDLen);
  let dyn1 = 3 + bestDynamicHeaderBits(outLLLen, outDLen) + extraBitsSum;
  for (let i = 0; i < 286; i++) if (llFreq[i] > 0) dyn1 += llFreq[i] * outLLLen[i];
  for (let i = 0; i < 30; i++) if (dFreq[i] > 0) dyn1 += dFreq[i] * outDLen[i];

  optimizeCountsForRle(llFreq, 286, _optLLF);
  optimizeCountsForRle(dFreq, 30, _optDF);
  buildCodeLengths(_optLLF, 286, 15, _optLLL);
  buildCodeLengths(_optDF, 30, 15, _optDL);
  let dyn2 = 3 + bestDynamicHeaderBits(_optLLL, _optDL) + extraBitsSum;
  for (let i = 0; i < 286; i++) if (llFreq[i] > 0) dyn2 += llFreq[i] * _optLLL[i];
  for (let i = 0; i < 30; i++) if (dFreq[i] > 0) dyn2 += dFreq[i] * _optDL[i];

  if (dyn2 < dyn1) { outLLLen.set(_optLLL); outDLen.set(_optDL); return dyn2; }
  return dyn1;
}

function blockBitsFromFreqs(llFreq, dFreq, extraBitsSum) {
  buildCodeLengths(llFreq, 286, 15, _tmpLL);
  buildCodeLengths(dFreq, 30, 15, _tmpDL);
  let dyn = 3 + bestDynamicHeaderBits(_tmpLL, _tmpDL) + extraBitsSum;
  let fix = 3 + extraBitsSum;
  for (let i = 0; i < 286; i++) {
    const f = llFreq[i];
    if (f > 0) { dyn += f * _tmpLL[i]; fix += f * FIX_LL_LEN[i]; }
  }
  for (let i = 0; i < 30; i++) {
    const f = dFreq[i];
    if (f > 0) { dyn += f * _tmpDL[i]; fix += f * 5; }
  }
  return dyn < fix ? dyn : fix;
}

class BitWriter {
  constructor(cap) {
    this.buf = new Uint8Array(cap);
    this.pos = 0; this.acc = 0; this.bits = 0;
  }
  ensure(extra) {
    if (this.pos + extra > this.buf.length) {
      const nb = new Uint8Array(Math.max(this.buf.length * 2, this.pos + extra + 1024));
      nb.set(this.buf);
      this.buf = nb;
    }
  }
  write(val, n) {
    this.acc |= val << this.bits;
    this.bits += n;
    while (this.bits >= 8) {
      if (this.pos >= this.buf.length) this.ensure(1024);
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8; this.bits -= 8;
    }
  }
  alignByte() {
    if (this.bits > 0) {
      if (this.pos >= this.buf.length) this.ensure(16);
      this.buf[this.pos++] = this.acc & 255;
      this.acc = 0; this.bits = 0;
    }
  }
  writeBytes(arr) {
    this.alignByte();
    this.ensure(arr.length + 16);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }
}

function computeSame(data) {
  const n = data.length;
  const same = new Uint16Array(n);
  let run = 0, prev = -1;
  for (let i = n - 1; i >= 0; i--) {
    const v = data[i];
    run = (v === prev) ? (run < 65535 ? run + 1 : 65535) : 1;
    prev = v;
    same[i] = run;
  }
  return same;
}

function computeSameDist(data, dist) {
  const n = data.length;
  const sb = new Uint16Array(n);
  let run = 0;
  for (let i = n - 1; i >= dist; i--) {
    if (data[i] === data[i - dist]) {
      run = run < 65535 ? run + 1 : 65535;
      sb[i] = run;
    } else run = 0;
  }
  return sb;
}

function fastLz77Full(data, same, sameBpp, sameStride, stride, bpp) {
  const n = data.length;
  const HBITS = 15, HSIZE = 1 << HBITS, HMASK = HSIZE - 1;
  const head = new Int32Array(HSIZE).fill(-1);
  const prev = new Int32Array(32768).fill(-1);
  const syms = new Uint16Array(n + 1);
  const dists = new Uint16Array(n + 1);
  const posArr = new Int32Array(n + 1);
  let sc = 0;

  const ins = (p) => {
    if (p + 2 < n) {
      const h = (((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & HMASK);
      prev[p & 32767] = head[h];
      head[h] = p;
    }
  };

  let bestL = 0, bestD = 0;
  const findBest = (i, maxChain) => {
    const lim = n - i < 258 ? n - i : 258;
    bestL = 0; bestD = 0;
    if (lim < 3) return;
    const b0 = data[i];
    if (i > 0 && data[i - 1] === b0 && same[i] >= 3) {
      bestL = same[i] < lim ? same[i] : lim; bestD = 1;
      if (bestL === 258) return;
    }
    if (sameBpp !== null && sameBpp[i] > bestL && sameBpp[i] >= 3) {
      bestL = sameBpp[i] < lim ? sameBpp[i] : lim; bestD = bpp;
      if (bestL === 258) return;
    }
    if (sameStride !== null && sameStride[i] > bestL && sameStride[i] >= 3) {
      bestL = sameStride[i] < lim ? sameStride[i] : lim; bestD = stride;
      if (bestL === 258) return;
    }
    const b1 = data[i + 1], b2 = data[i + 2];
    const h = (((b0 << 10) ^ (b1 << 5) ^ b2) & HMASK);
    let p = head[h], steps = 0;
    const minP = i - 32768;
    let bestByte = data[i + bestL];
    while (p >= minP && p >= 0 && steps < maxChain) {
      steps++;
      if (data[p + bestL] === bestByte && data[p] === b0 && data[p + 1] === b1 && data[p + 2] === b2) {
        let l = 3;
        while (l < lim && data[p + l] === data[i + l]) l++;
        if (l > bestL) {
          bestL = l; bestD = i - p;
          if (l >= lim) break;
          bestByte = data[i + bestL];
        }
      }
      p = prev[p & 32767];
    }
  };

  let i = 0;
  while (i < n) {
    findBest(i, 24);
    const bl = bestL, bd = bestD;
    if (bl >= 3) {
      if (bl < 48 && i + 1 < n) {
        ins(i);
        findBest(i + 1, 12);
        if (bestL > bl + 1) {
          syms[sc] = data[i]; dists[sc] = 0; posArr[sc] = i; sc++; i++;
          syms[sc] = bestL + 256; dists[sc] = bestD; posArr[sc] = i; sc++;
          const end = i + bestL;
          for (let k = i; k < end; k++) ins(k);
          i = end;
          continue;
        }
        syms[sc] = bl + 256; dists[sc] = bd; posArr[sc] = i; sc++;
        const end = i + bl;
        for (let k = i + 1; k < end; k++) ins(k);
        i = end;
        continue;
      }
      syms[sc] = bl + 256; dists[sc] = bd; posArr[sc] = i; sc++;
      const end = i + bl;
      for (let k = i; k < end; k++) ins(k);
      i = end;
    } else {
      syms[sc] = data[i]; dists[sc] = 0; posArr[sc] = i; sc++;
      ins(i); i++;
    }
  }
  posArr[sc] = n;
  return { syms: syms.subarray(0, sc), dists: dists.subarray(0, sc), posArr: posArr.subarray(0, sc + 1), count: sc };
}

const _totLL = new Int32Array(286);
const _totD = new Int32Array(30);
const _curLL = new Int32Array(286);
const _curD = new Int32Array(30);
const _remLL = new Int32Array(286);
const _remD = new Int32Array(30);

function findMinSplit(syms, dists, l, r) {
  _totLL.fill(0); _totD.fill(0);
  let totEx = 0;
  for (let i = l; i < r; i++) {
    const s = syms[i];
    if (s < 256) _totLL[s]++;
    else {
      const len = s - 256, ds = distSym(dists[i]);
      _totLL[LEN_SYM[len]]++; _totD[ds]++;
      totEx += LEN_EXB[len] + DIST_EBITS[ds];
    }
  }
  _totLL[256] = 1;
  const origBits = blockBitsFromFreqs(_totLL, _totD, totEx);
  _totLL[256] = 0;

  const NUM = 9;
  let start = l + 1, end = r - 1;
  let bestPos = start, bestCost = Infinity;
  const pts = new Int32Array(NUM);

  while (end - start >= NUM) {
    let prevP = -1, pCnt = 0;
    for (let k = 0; k < NUM; k++) {
      const p = start + Math.floor(((end - start) * (k + 1)) / (NUM + 1));
      if (p > prevP && p < r) { pts[pCnt++] = p; prevP = p; }
    }
    if (pCnt === 0) break;

    _curLL.fill(0); _curD.fill(0);
    let curEx = 0, idx = l;
    let bestIdx = 0, localBest = Infinity;
    for (let k = 0; k < pCnt; k++) {
      const p = pts[k];
      for (; idx < p; idx++) {
        const s = syms[idx];
        if (s < 256) _curLL[s]++;
        else {
          const len = s - 256, ds = distSym(dists[idx]);
          _curLL[LEN_SYM[len]]++; _curD[ds]++;
          curEx += LEN_EXB[len] + DIST_EBITS[ds];
        }
      }
      _curLL[256] = 1;
      const leftB = blockBitsFromFreqs(_curLL, _curD, curEx);
      _curLL[256] = 0;
      for (let i = 0; i < 286; i++) _remLL[i] = _totLL[i] - _curLL[i];
      for (let i = 0; i < 30; i++) _remD[i] = _totD[i] - _curD[i];
      _remLL[256] = 1;
      const rightB = blockBitsFromFreqs(_remLL, _remD, totEx - curEx);
      const c = leftB + rightB;
      if (c < localBest) { localBest = c; bestIdx = k; }
      if (c < bestCost) { bestCost = c; bestPos = p; }
    }
    const newStart = bestIdx === 0 ? start : pts[bestIdx - 1];
    const newEnd = bestIdx === pCnt - 1 ? end : pts[bestIdx + 1];
    if (newStart === start && newEnd === end) break;
    start = newStart; end = newEnd;
  }
  return [origBits, bestPos, bestCost];
}

function splitLzStream(syms, dists, count, maxSplits, minGain) {
  const splits = [0, count];
  const done = new Set();
  for (let b = 1; b < maxSplits; b++) {
    let bestSeg = -1, bestLen = 0;
    for (let i = 0; i < splits.length - 1; i++) {
      const l = splits[i], r = splits[i + 1];
      if (done.has(l) || r - l < 350) continue;
      if (r - l > bestLen) { bestLen = r - l; bestSeg = i; }
    }
    if (bestSeg === -1) break;
    const l = splits[bestSeg], r = splits[bestSeg + 1];
    const [orig, mid, splitCost] = findMinSplit(syms, dists, l, r);
    if (splitCost < orig - minGain) splits.splice(bestSeg + 1, 0, mid);
    else done.add(l);
  }
  return splits;
}

function splitBlocks(data, same, sameBpp, sameStride, stride, bpp, maxBlocks) {
  const lz = fastLz77Full(data, same, sameBpp, sameStride, stride, bpp);
  const splits = splitLzStream(lz.syms, lz.dists, lz.count, maxBlocks, 16);
  const byteSplits = [0];
  for (let i = 1; i < splits.length; i++) {
    let target = lz.posArr[splits[i]];
    while (target - byteSplits[byteSplits.length - 1] > 524288) {
      byteSplits.push(byteSplits[byteSplits.length - 1] + 262144);
    }
    if (target > byteSplits[byteSplits.length - 1]) byteSplits.push(target);
  }
  if (byteSplits[byteSplits.length - 1] !== data.length) byteSplits.push(data.length);
  return byteSplits;
}

function emitLzSubBlock(bw, data, bStart, bLen, syms, dists, sStart, sEnd, isFinal, llCodes, dCodes, clCodes) {
  const llFreq = new Int32Array(286);
  const dFreq = new Int32Array(30);
  let exSum = 0;
  for (let k = sStart; k < sEnd; k++) {
    const s = syms[k];
    if (s < 256) llFreq[s]++;
    else {
      const len = s - 256, ls = LEN_SYM[len], ds = distSym(dists[k]);
      llFreq[ls]++; dFreq[ds]++;
      exSum += LEN_EXB[len] + DIST_EBITS[ds];
    }
  }
  llFreq[256] = 1;

  const llLen = new Uint8Array(286);
  const dLen = new Uint8Array(30);
  const dynBits = bestDynamicTreeAndBits(llFreq, dFreq, exSum, llLen, dLen);
  let fixBits = 3 + exSum;
  for (let i = 0; i < 286; i++) if (llFreq[i] > 0) fixBits += llFreq[i] * FIX_LL_LEN[i];
  for (let i = 0; i < 30; i++) if (dFreq[i] > 0) fixBits += dFreq[i] * 5;

  const padBits = (8 - ((bw.bits + 3) & 7)) & 7;
  const storedBits = (bLen >= 0 && bLen <= 65535) ? (3 + padBits + 32 + bLen * 8) : Infinity;

  if (storedBits < dynBits && storedBits < fixBits) {
    bw.write(isFinal, 1); bw.write(0, 2); bw.alignByte();
    bw.write(bLen & 255, 8); bw.write((bLen >>> 8) & 255, 8);
    bw.write((~bLen) & 255, 8); bw.write(((~bLen) >>> 8) & 255, 8);
    bw.writeBytes(data.subarray(bStart, bStart + bLen));
  } else if (fixBits < dynBits) {
    bw.write(isFinal, 1); bw.write(1, 2);
    buildCanonicalCodes(FIX_LL_LEN, 288, llCodes);
    buildCanonicalCodes(FIX_D_LEN, 32, dCodes);
    for (let k = sStart; k < sEnd; k++) {
      const s = syms[k];
      if (s < 256) bw.write(llCodes[s], FIX_LL_LEN[s]);
      else {
        const len = s - 256, ls = LEN_SYM[len], eb = LEN_EXB[len];
        bw.write(llCodes[ls], FIX_LL_LEN[ls]);
        if (eb > 0) bw.write(len - LEN_BASE[ls - 257], eb);
        const dist = dists[k], ds = distSym(dist), deb = DIST_EBITS[ds];
        bw.write(dCodes[ds], 5);
        if (deb > 0) bw.write(dist - DIST_BASE[ds], deb);
      }
    }
    bw.write(llCodes[256], FIX_LL_LEN[256]);
  } else {
    bw.write(isFinal, 1); bw.write(2, 2);
    const h = buildBestDynamicHeader(llLen, dLen);
    bw.write(h.nLL - 257, 5); bw.write(h.nD - 1, 5); bw.write(h.nCL - 4, 4);
    for (let i = 0; i < h.nCL; i++) bw.write(h.clLens[CL_ORDER[i]], 3);
    buildCanonicalCodes(h.clLens, 19, clCodes);
    for (let i = 0; i < h.rleSym.length; i++) {
      const s = h.rleSym[i];
      bw.write(clCodes[s], h.clLens[s]);
      if (s === 16) bw.write(h.rleEx[i], 2);
      else if (s === 17) bw.write(h.rleEx[i], 3);
      else if (s === 18) bw.write(h.rleEx[i], 7);
    }
    buildCanonicalCodes(llLen, 286, llCodes);
    const dUse = (h.nD === 1 && dLen[0] === 0) ? _dZeroFix : dLen;
    buildCanonicalCodes(dUse, 30, dCodes);
    for (let k = sStart; k < sEnd; k++) {
      const s = syms[k];
      if (s < 256) bw.write(llCodes[s], llLen[s]);
      else {
        const len = s - 256, ls = LEN_SYM[len], eb = LEN_EXB[len];
        bw.write(llCodes[ls], llLen[ls]);
        if (eb > 0) bw.write(len - LEN_BASE[ls - 257], eb);
        const dist = dists[k], ds = distSym(dist), deb = DIST_EBITS[ds];
        bw.write(dCodes[ds], dUse[ds]);
        if (deb > 0) bw.write(dist - DIST_BASE[ds], deb);
      }
    }
    bw.write(llCodes[256], llLen[256]);
  }
}

const MF_HBITS = 16, MF_HSIZE = 1 << MF_HBITS, MF_HMASK = MF_HSIZE - 1;
const COST_SCALE = 64;
const INF_COST = 0x70000000;

function optimizeDeflate(data, stride, bpp, iterations, maxChain) {
  const n = data.length;
  const same = computeSame(data);
  const sameBpp = bpp > 1 ? computeSameDist(data, bpp) : null;
  const sameStride = (stride > 0 && stride <= 32768) ? computeSameDist(data, stride) : null;
  const splits = splitBlocks(data, same, sameBpp, sameStride, stride, bpp, 32);

  const bw = new BitWriter(Math.max(1024, (n >> 2) + 1024));
  bw.write(0x78, 8);
  bw.write(0xda, 8);

  const head = new Int32Array(MF_HSIZE).fill(-1);
  const prev = new Int32Array(32768).fill(-1);
  const head2 = new Int32Array(MF_HSIZE).fill(-1);
  const prev2 = new Int32Array(32768).fill(-1);
  const head4 = new Int32Array(MF_HSIZE).fill(-1);
  const prev4 = new Int32Array(32768).fill(-1);

  const insPos = (p) => {
    if (p + 2 < n) {
      if (same[p] > 260 && p > 0 && data[p - 1] === data[p]) return;
      if (sameBpp !== null && sameBpp[p] > 260 && p >= bpp && sameBpp[p - 1] > 260) return;
      const b0 = data[p], b1 = data[p + 1], b2 = data[p + 2];
      const h = (((b0 << 11) ^ (b1 << 6) ^ b2) & MF_HMASK);
      prev[p & 32767] = head[h];
      head[h] = p;
      if (p + 3 < n) {
        const b3 = data[p + 3];
        const h4 = (Math.imul((b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)), 0x1e35a7bd) >>> 16) & MF_HMASK;
        prev4[p & 32767] = head4[h4];
        head4[h4] = p;
      }
      if (same[p] > 3) {
        const h2 = (((b0 << 8) ^ same[p]) & MF_HMASK);
        prev2[p & 32767] = head2[h2];
        head2[h2] = p;
      }
    }
  };

  let maxBLen = 0;
  for (let b = 0; b < splits.length - 1; b++) {
    const bl = splits[b + 1] - splits[b];
    if (bl > maxBLen) maxBLen = bl;
  }
  const dpCost = new Int32Array(maxBLen + 1);
  const dpLen = new Uint16Array(maxBLen + 1);
  const dpDist = new Uint16Array(maxBLen + 1);
  const mOff = new Int32Array(maxBLen + 1);

  let mPool = new Int32Array(maxBLen * 4 + 1024);
  const subDist = new Uint16Array(259);

  const llFreq = new Int32Array(286);
  const dFreq = new Int32Array(30);
  const llLen = new Uint8Array(286);
  const dLen = new Uint8Array(30);
  const llCost = new Int32Array(286);
  const dCost = new Int32Array(30);
  const lenCost = new Int32Array(259);
  const distFullCost = new Int32Array(30);
  const llStat = new Float64Array(286);
  const dStat = new Float64Array(30);
  const llCodes = new Uint16Array(286);
  const dCodes = new Uint16Array(30);
  const clCodes = new Uint16Array(19);
  const bestLLLen = new Uint8Array(286);
  const bestDLen = new Uint8Array(30);

  const parseSyms = new Uint16Array(maxBLen + 1);
  const parseDists = new Uint16Array(maxBLen + 1);
  const bestSyms = new Uint16Array(maxBLen + 1);
  const bestDists = new Uint16Array(maxBLen + 1);

  const stride2 = (stride > 0 && stride * 2 <= 32768) ? stride * 2 : 0;

  // Deterministic Zopfli-style PRNG (Marsaglia MWC, fixed seed) for escaping DP local minima
  let rz = 362436069, rw = 521288629;
  const nextRand = () => {
    rz = (36969 * (rz & 65535) + (rz >>> 16)) >>> 0;
    rw = (18000 * (rw & 65535) + (rw >>> 16)) >>> 0;
    return (((rz << 16) + rw) >>> 0);
  };

  function runDpRange(bStart, rStart, rEnd, numIters, initLL, initD) {
    const rLen = rEnd - rStart;
    let bestBits = Infinity, bestCount = 0, bestMode = 2;
    for (let i = 0; i < 286; i++) llStat[i] = initLL[i];
    for (let i = 0; i < 30; i++) dStat[i] = initD[i];
    let stale = 0;

    for (let iter = 0; iter < numIters; iter++) {
      if ((iter === numIters - 1 || iter === numIters - 3) && bestMode === 2) {
        for (let i = 0; i < 286; i++) llCost[i] = (bestLLLen[i] > 0 ? bestLLLen[i] : 17) * COST_SCALE;
        for (let i = 0; i < 30; i++) dCost[i] = (bestDLen[i] > 0 ? bestDLen[i] : 17) * COST_SCALE;
      } else {
        const perturb = iter === numIters - 2 && numIters >= 6;
        const uL = (!perturb && iter > 0 && (iter & 1) === 1) ? llFreq : llStat;
        const uD = (!perturb && iter > 0 && (iter & 1) === 1) ? dFreq : dStat;
        let totLL = 0, totD = 0;
        for (let i = 0; i < 286; i++) totLL += uL[i];
        for (let i = 0; i < 30; i++) totD += uD[i];
        const invLL = totLL > 0 ? Math.log2(totLL) : 8;
        const invD = totD > 0 ? Math.log2(totD) : 5;
        for (let i = 0; i < 286; i++) {
          let v = uL[i];
          if (perturb && (nextRand() & 7) === 0) v = uL[nextRand() % 286];
          llCost[i] = Math.round((v > 0 ? (invLL - Math.log2(v)) : (invLL + 2)) * COST_SCALE);
        }
        for (let i = 0; i < 30; i++) {
          let v = uD[i];
          if (perturb && (nextRand() & 7) === 0) v = uD[nextRand() % 30];
          dCost[i] = Math.round((v > 0 ? (invD - Math.log2(v)) : (invD + 2)) * COST_SCALE);
        }
      }
      for (let l = 3; l <= 258; l++) lenCost[l] = llCost[LEN_SYM[l]] + LEN_EXB[l] * COST_SCALE;
      for (let ds = 0; ds < 30; ds++) distFullCost[ds] = dCost[ds] + DIST_EBITS[ds] * COST_SCALE;

      dpCost.fill(INF_COST, 1, rLen + 1);
      dpCost[0] = 0;

      for (let loc = 0; loc < rLen; loc++) {
        const rel = rStart + loc;
        const curC = dpCost[loc];
        const litC = curC + llCost[data[bStart + rel]];
        if (litC < dpCost[loc + 1]) {
          dpCost[loc + 1] = litC; dpLen[loc + 1] = 1; dpDist[loc + 1] = 0;
        }
        const ms = mOff[rel], me = mOff[rel + 1];
        if (me > ms) {
          const maxAvail = rLen - loc;
          if (me - ms === 1) {
            const pk = mPool[ms];
            const endL = pk & 511;
            const md = (pk >>> 9) & 65535;
            if (endL === 258 && md <= bpp && maxAvail >= 258) {
              const mc = curC + lenCost[258] + distFullCost[pk >>> 25];
              if (mc < dpCost[loc + 258]) { dpCost[loc + 258] = mc; dpLen[loc + 258] = 258; dpDist[loc + 258] = md; }
              continue;
            }
          }
          let prevEnd = 2;
          for (let mi = ms; mi < me; mi++) {
            const pk = mPool[mi];
            let endL = pk & 511;
            if (endL > maxAvail) endL = maxAvail;
            if (endL <= prevEnd) break;
            const md = (pk >>> 9) & 65535;
            const baseDC = curC + distFullCost[pk >>> 25];
            if (endL === 258) {
              const lim1 = prevEnd < 8 ? 8 : prevEnd;
              for (let l = prevEnd + 1; l <= lim1; l++) {
                const mc = baseDC + lenCost[l];
                const nxt = loc + l;
                if (mc < dpCost[nxt]) { dpCost[nxt] = mc; dpLen[nxt] = l; dpDist[nxt] = md; }
              }
              const mc = baseDC + lenCost[258];
              const nxt = loc + 258;
              if (mc < dpCost[nxt]) { dpCost[nxt] = mc; dpLen[nxt] = 258; dpDist[nxt] = md; }
              break;
            }
            const shortLim = endL < 18 ? endL : 18;
            for (let l = prevEnd + 1; l <= shortLim; l++) {
              const mc = baseDC + lenCost[l];
              const nxt = loc + l;
              if (mc < dpCost[nxt]) { dpCost[nxt] = mc; dpLen[nxt] = l; dpDist[nxt] = md; }
            }
            if (endL > 18) {
              const lo = prevEnd > 18 ? prevEnd + 1 : 19;
              for (let bi2 = 0; bi2 < DP_BUCKETS.length; bi2++) {
                const bl = DP_BUCKETS[bi2];
                if (bl >= lo && bl < endL - 1) {
                  const mc = baseDC + lenCost[bl];
                  const nxt = loc + bl;
                  if (mc < dpCost[nxt]) { dpCost[nxt] = mc; dpLen[nxt] = bl; dpDist[nxt] = md; }
                }
              }
              const t0 = endL - 1 > lo ? endL - 1 : lo;
              for (let l = t0; l <= endL; l++) {
                const mc = baseDC + lenCost[l];
                const nxt = loc + l;
                if (mc < dpCost[nxt]) { dpCost[nxt] = mc; dpLen[nxt] = l; dpDist[nxt] = md; }
              }
            }
            prevEnd = endL;
            if (prevEnd >= maxAvail) break;
          }
        }
      }

      let cnt = 0, pos = rLen;
      while (pos > 0) {
        const l = dpLen[pos];
        if (l === 1) { parseSyms[cnt] = data[bStart + rStart + pos - 1]; parseDists[cnt] = 0; }
        else { parseSyms[cnt] = l + 256; parseDists[cnt] = dpDist[pos]; }
        cnt++; pos -= l;
      }
      for (let a = 0, z = cnt - 1; a < z; a++, z--) {
        let t = parseSyms[a]; parseSyms[a] = parseSyms[z]; parseSyms[z] = t;
        t = parseDists[a]; parseDists[a] = parseDists[z]; parseDists[z] = t;
      }

      llFreq.fill(0); dFreq.fill(0);
      let exSum = 0;
      for (let k = 0; k < cnt; k++) {
        const s = parseSyms[k];
        if (s < 256) llFreq[s]++;
        else {
          const len = s - 256, ls = LEN_SYM[len], ds = distSym(parseDists[k]);
          llFreq[ls]++; dFreq[ds]++;
          exSum += LEN_EXB[len] + DIST_EBITS[ds];
        }
      }
      llFreq[256] = 1;

      const dynBits = bestDynamicTreeAndBits(llFreq, dFreq, exSum, llLen, dLen);
      let fixBits = 3 + exSum;
      for (let i = 0; i < 286; i++) if (llFreq[i] > 0) fixBits += llFreq[i] * FIX_LL_LEN[i];
      for (let i = 0; i < 30; i++) if (dFreq[i] > 0) fixBits += dFreq[i] * 5;

      const curBits = dynBits <= fixBits ? dynBits : fixBits;
      const curMode = dynBits <= fixBits ? 2 : 1;
      if (curBits < bestBits) {
        bestBits = curBits;
        bestMode = curMode;
        bestCount = cnt;
        bestSyms.set(parseSyms.subarray(0, cnt));
        bestDists.set(parseDists.subarray(0, cnt));
        if (curMode === 2) { bestLLLen.set(llLen); bestDLen.set(dLen); }
        stale = 0;
      } else {
        stale++;
        if (stale >= 3 && iter >= numIters - 2) break;
      }
      for (let i = 0; i < 286; i++) llStat[i] = llStat[i] * 0.5 + llFreq[i];
      for (let i = 0; i < 30; i++) dStat[i] = dStat[i] * 0.5 + dFreq[i];
    }
    return bestCount;
  }

  for (let bi = 0; bi < splits.length - 1; bi++) {
    const bStart = splits[bi], bEnd = splits[bi + 1], bLen = bEnd - bStart;
    const isLastBlock = bi === splits.length - 2;

    let poolPos = 0;
    for (let rel = 0; rel < bLen; rel++) {
      mOff[rel] = poolPos;
      const i = bStart + rel;
      const lim = bEnd - i < 258 ? bEnd - i : 258;
      if (lim >= 3) {
        const b0 = data[i];

        if (lim === 258 && i > 0 && data[i - 1] === b0 && same[i] >= 258) {
          if (poolPos + 4 > mPool.length) { const np = new Int32Array(mPool.length * 2); np.set(mPool); mPool = np; }
          mPool[poolPos++] = (DIST_SYM_SMALL[1] << 25) | (1 << 9) | 258;
          insPos(i);
          continue;
        }
        if (lim === 258 && sameBpp !== null && sameBpp[i] >= 258) {
          if (poolPos + 4 > mPool.length) { const np = new Int32Array(mPool.length * 2); np.set(mPool); mPool = np; }
          mPool[poolPos++] = (DIST_SYM_SMALL[bpp] << 25) | (bpp << 9) | 258;
          insPos(i);
          continue;
        }

        let bestL = 2;
        if (i > 0 && data[i - 1] === b0 && same[i] >= 3) {
          const rl = same[i] < lim ? same[i] : lim;
          for (let l = 3; l <= rl; l++) subDist[l] = 1;
          bestL = rl;
        }
        if (sameBpp !== null && sameBpp[i] >= 3) {
          const bl = sameBpp[i] < lim ? sameBpp[i] : lim;
          if (bl > bestL) {
            for (let l = bestL + 1; l <= bl; l++) subDist[l] = bpp;
            bestL = bl;
          }
        }

        const strideLen = (sameStride !== null && sameStride[i] >= 3) ? (sameStride[i] < lim ? sameStride[i] : lim) : 0;

        if (strideLen === 258) {
          for (let l = bestL + 1; l <= 258; l++) subDist[l] = stride;
          bestL = 258;
          const b1 = data[i + 1], b2 = data[i + 2];
          const h = (((b0 << 11) ^ (b1 << 6) ^ b2) & MF_HMASK);
          let p = head[h], steps = 0;
          const minClose = i - stride + 1;
          while (p >= minClose && p >= 0 && steps < 8) {
            steps++;
            if (data[p] === b0 && data[p + 1] === b1 && data[p + 2] === b2) {
              let l = 3;
              while (l < 258 && data[p + l] === data[i + l]) l++;
              const d = i - p;
              if (d < subDist[l]) { for (let k = 3; k <= l; k++) if (d < subDist[k]) subDist[k] = d; }
              if (l === 258) break;
            }
            p = prev[p & 32767];
          }
        } else if (bestL < lim) {
          const b1 = data[i + 1], b2 = data[i + 2];
          const useH2 = same[i] > 3 && same[i] < lim;
          const h = useH2 ? (((b0 << 8) ^ same[i]) & MF_HMASK) : (((b0 << 11) ^ (b1 << 6) ^ b2) & MF_HMASK);
          let p = useH2 ? head2[h] : head[h];
          const pArr = useH2 ? prev2 : prev;
          const minP = i - 32768;
          let steps = 0;
          const chainLim = useH2 ? (bestL >= 64 ? (maxChain >> 1) : maxChain) : (bestL >= 32 || strideLen >= 64 ? 14 : 24);
          let bestByte = data[i + bestL];

          while (p >= minP && p >= 0 && steps < chainLim) {
            steps++;
            if (data[p + bestL] === bestByte && data[p] === b0 && data[p + 1] === b1 && data[p + 2] === b2) {
              let l = 3;
              if (same[i] > 3 && same[p] >= same[i]) l = same[i] < lim ? same[i] : lim;
              while (l < lim && data[p + l] === data[i + l]) l++;
              if (l > bestL) {
                const d = i - p;
                for (let k = bestL + 1; k <= l; k++) subDist[k] = d;
                bestL = l;
                if (bestL >= lim) break;
                bestByte = data[i + bestL];
              }
            }
            p = pArr[p & 32767];
          }

          if (strideLen >= 3) {
            if (strideLen > bestL) {
              for (let k = bestL + 1; k <= strideLen; k++) subDist[k] = stride;
              if (bestL >= 3 && stride < subDist[bestL]) {
                for (let k = 3; k <= bestL; k++) if (stride < subDist[k]) subDist[k] = stride;
              }
              bestL = strideLen;
            } else if (stride < subDist[strideLen]) {
              for (let k = 3; k <= strideLen; k++) if (stride < subDist[k]) subDist[k] = stride;
            }
          }

          if (!useH2 && lim >= 4 && bestL < lim) {
            const b3 = data[i + 3];
            const h4 = (Math.imul((b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)), 0x1e35a7bd) >>> 16) & MF_HMASK;
            let p4 = head4[h4], s4 = 0;
            const lim4 = bestL >= 64 ? (maxChain >> 1) : (maxChain + (maxChain >> 1));
            let bb4 = data[i + bestL];
            while (p4 >= minP && p4 >= 0 && s4 < lim4) {
              s4++;
              if (data[p4 + bestL] === bb4 && data[p4] === b0 && data[p4 + 1] === b1 && data[p4 + 2] === b2 && data[p4 + 3] === b3) {
                let l = 4;
                while (l < lim && data[p4 + l] === data[i + l]) l++;
                const d = i - p4;
                if (l > bestL) {
                  for (let k = bestL + 1; k <= l; k++) subDist[k] = d;
                  if (bestL >= 4 && d < subDist[bestL]) {
                    for (let k = 4; k <= bestL; k++) if (d < subDist[k]) subDist[k] = d;
                  }
                  bestL = l;
                  if (bestL >= lim) break;
                  bb4 = data[i + bestL];
                } else if (d < subDist[l]) {
                  for (let k = 4; k <= l; k++) if (d < subDist[k]) subDist[k] = d;
                }
              }
              p4 = prev4[p4 & 32767];
            }
          }

          if (stride2 > 0 && i >= stride2 && bestL < lim) {
            const sp = i - stride2;
            if (data[sp] === b0 && data[sp + 1] === b1 && data[sp + 2] === b2) {
              let l = 3;
              while (l < lim && data[sp + l] === data[i + l]) l++;
              if (l > bestL) {
                for (let k = bestL + 1; k <= l; k++) subDist[k] = stride2;
                bestL = l;
              } else if (l >= 3 && stride2 < subDist[l]) {
                for (let k = 3; k <= l; k++) if (stride2 < subDist[k]) subDist[k] = stride2;
              }
            }
          }
        }

        if (bestL >= 3) {
          if (poolPos + 64 > mPool.length) { const np = new Int32Array(mPool.length * 2); np.set(mPool); mPool = np; }
          let l = 3;
          while (l <= bestL) {
            const d = subDist[l];
            let endL = l;
            while (endL < bestL && subDist[endL + 1] === d) endL++;
            mPool[poolPos++] = (distSym(d) << 25) | (d << 9) | endL;
            l = endL + 1;
          }
        }
      }
      insPos(i);
    }
    mOff[bLen] = poolPos;

    const initLL = new Int32Array(286);
    const initD = new Int32Array(30);
    {
      let rel = 0;
      while (rel < bLen) {
        const s = mOff[rel], e = mOff[rel + 1];
        if (e > s) {
          const pk = mPool[e - 1];
          const ml = pk & 511, ds = pk >>> 25;
          if (ml < 32 && rel + 1 < bLen && mOff[rel + 2] > mOff[rel + 1]) {
            const np = mPool[mOff[rel + 2] - 1];
            if ((np & 511) > ml + 1) { initLL[data[bStart + rel]]++; rel++; continue; }
          }
          initLL[LEN_SYM[ml]]++; initD[ds]++;
          rel += ml;
        } else {
          initLL[data[bStart + rel]]++;
          rel++;
        }
      }
      initLL[256] = 1;
    }

    const bestCount = runDpRange(bStart, 0, bLen, iterations, initLL, initD);

    const subSplits = bestCount >= 700 ? splitLzStream(bestSyms, bestDists, bestCount, 8, 12) : [0, bestCount];
    if (subSplits.length === 2) {
      emitLzSubBlock(bw, data, bStart, bLen, bestSyms, bestDists, 0, bestCount, isLastBlock ? 1 : 0, llCodes, dCodes, clCodes);
    } else {
      const subRanges = [];
      let relOff = 0;
      for (let si = 0; si < subSplits.length - 1; si++) {
        const s0 = subSplits[si], s1 = subSplits[si + 1];
        let sbLen = 0;
        const sLL = new Int32Array(286), sD = new Int32Array(30);
        for (let k = s0; k < s1; k++) {
          const sym = bestSyms[k];
          if (sym < 256) { sbLen++; sLL[sym]++; }
          else { const len = sym - 256; sbLen += len; sLL[LEN_SYM[len]]++; sD[distSym(bestDists[k])]++; }
        }
        sLL[256] = 1;
        subRanges.push([relOff, relOff + sbLen, sLL, sD]);
        relOff += sbLen;
      }
      for (let si = 0; si < subRanges.length; si++) {
        const [r0, r1, sLL, sD] = subRanges[si];
        const subCnt = runDpRange(bStart, r0, r1, 5, sLL, sD);
        const isFinal = (isLastBlock && si === subRanges.length - 1) ? 1 : 0;
        emitLzSubBlock(bw, data, bStart + r0, r1 - r0, bestSyms, bestDists, 0, subCnt, isFinal, llCodes, dCodes, clCodes);
      }
    }
  }

  bw.alignByte();
  const adl = adler32(data);
  bw.write((adl >>> 24) & 255, 8);
  bw.write((adl >>> 16) & 255, 8);
  bw.write((adl >>> 8) & 255, 8);
  bw.write(adl & 255, 8);
  return bw.buf.subarray(0, bw.pos);
}

// --- Top-Level Squeeze Pipeline ---
const chunkOverhead = f => (f.plte ? 12 + f.plte.length : 0) + (f.trns ? 12 + f.trns.length : 0);

function squeezePng(rgba, w, h) {
  const forms = formsOf(rgba, w, h);
  const top = [];
  let spare = null;

  for (const form of forms) {
    const size = h * (w * form.bpp + 1);
    const ov = chunkOverhead(form);
    for (const choice of form.filters) {
      const buf = (spare && spare.length === size) ? spare : new Uint8Array(size);
      spare = null;
      const data = filtered(form.samples, w, h, form.bpp, choice, buf);
      const z4 = deflateSync(data, ZLIB_SCREEN);
      const bytes = z4.length + ov;
      const cand = { form, choice, data, zBytes: bytes, ov, zBest: new Uint8Array(z4.buffer, z4.byteOffset, z4.length) };
      if (top.length < 3) {
        top.push(cand);
        top.sort((a, b) => a.zBytes - b.zBytes);
      } else if (bytes < top[2].zBytes) {
        spare = top[2].data;
        top[2] = cand;
        top.sort((a, b) => a.zBytes - b.zBytes);
      } else {
        spare = data;
      }
    }
  }

  for (const c of top) {
    const z9 = deflateSync(c.data, { level: 9, memLevel: 8 });
    if (z9.length + c.ov < c.zBytes) {
      c.zBytes = z9.length + c.ov;
      c.zBest = new Uint8Array(z9.buffer, z9.byteOffset, z9.length);
    }
  }
  top.sort((a, b) => a.zBytes - b.zBytes);

  let bestForm = top[0].form, bestIdat = top[0].zBest, bestTotal = top[0].zBytes;
  const stride = w * top[0].form.bpp + 1;
  const iters = top[0].data.length <= 1000000 ? 10 : 8;
  const chain = top[0].data.length <= 1000000 ? 112 : 96;
  const opt0 = optimizeDeflate(top[0].data, stride, top[0].form.bpp, iters, chain);
  if (opt0.length + top[0].ov < bestTotal) {
    bestTotal = opt0.length + top[0].ov;
    bestForm = top[0].form;
    bestIdat = opt0;
  }

  return pngOfForm(w, h, bestForm, bestIdat);
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const img = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), squeezePng(img.rgba, img.width, img.height));
}
