// Minimal GIF89a encoder: median-cut palette + Floyd-Steinberg dither + LZW.
// Frames are handed in one at a time as RGBA buffers (canvas getImageData) and
// encoded immediately — holding a 10s reel's worth of raw frames would be
// hundreds of MB, while the encoded bytes are a few dozen.

const enc = new TextEncoder();

// 15-bit (5:5:5) colour key. The histogram and the nearest-colour cache both
// work in this reduced space, which caps them at 32768 slots.
const key15 = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
const expand5 = (v) => (v << 3) | (v >> 2); // 5-bit channel back to full 0..255
const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

// ---------- palette ----------

// A box owns colors[lo..hi) and caches that range's population and mean colour.
function makeBox(colors, lo, hi, hist) {
  let pop = 0, r = 0, g = 0, b = 0;
  for (let i = lo; i < hi; i++) {
    const k = colors[i], n = hist[k];
    pop += n;
    r += expand5((k >> 10) & 31) * n;
    g += expand5((k >> 5) & 31) * n;
    b += expand5(k & 31) * n;
  }
  return {
    lo, hi, pop,
    r: pop ? Math.round(r / pop) : 0,
    g: pop ? Math.round(g / pop) : 0,
    b: pop ? Math.round(b / pop) : 0,
  };
}

// Sort the box's colours along its widest channel and cut where the cumulative
// population passes half, so both halves carry a similar share of the pixels.
function splitBox(box, colors, hist) {
  const { lo, hi } = box;
  const mins = [31, 31, 31], maxs = [0, 0, 0];
  for (let i = lo; i < hi; i++) {
    const k = colors[i];
    const ch = [(k >> 10) & 31, (k >> 5) & 31, k & 31];
    for (let c = 0; c < 3; c++) {
      if (ch[c] < mins[c]) mins[c] = ch[c];
      if (ch[c] > maxs[c]) maxs[c] = ch[c];
    }
  }
  let ch = 0;
  for (let c = 1; c < 3; c++) if (maxs[c] - mins[c] > maxs[ch] - mins[ch]) ch = c;
  const shift = [10, 5, 0][ch];

  const part = colors.slice(lo, hi).sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
  for (let i = 0; i < part.length; i++) colors[lo + i] = part[i];

  const half = box.pop / 2;
  let acc = 0, cut = lo + 1;
  for (let i = lo; i < hi - 1; i++) {
    acc += hist[colors[i]];
    if (acc >= half) { cut = i + 1; break; }
  }
  return [makeBox(colors, lo, cut, hist), makeBox(colors, cut, hi, hist)];
}

// Returns { palette: Uint8Array(768), count }. Unused entries stay black; no
// pixel index ever points at them, so the table is always written full-size.
function medianCut(rgba, maxColors) {
  const hist = new Uint32Array(32768);
  for (let i = 0; i < rgba.length; i += 4) hist[key15(rgba[i], rgba[i + 1], rgba[i + 2])]++;

  const colors = [];
  for (let k = 0; k < 32768; k++) if (hist[k]) colors.push(k);

  const palette = new Uint8Array(768);
  if (!colors.length) return { palette, count: 1 };

  const boxes = [makeBox(colors, 0, colors.length, hist)];
  while (boxes.length < maxColors) {
    let bi = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].hi - boxes[i].lo < 2) continue; // single colour, nothing to cut
      if (bi < 0 || boxes[i].pop > boxes[bi].pop) bi = i;
    }
    if (bi < 0) break;
    const [a, b] = splitBox(boxes[bi], colors, hist);
    boxes[bi] = a;
    boxes.push(b);
  }

  for (let i = 0; i < boxes.length; i++) {
    palette[i * 3] = boxes[i].r;
    palette[i * 3 + 1] = boxes[i].g;
    palette[i * 3 + 2] = boxes[i].b;
  }
  return { palette, count: boxes.length };
}

// Nearest palette entry, memoized per 15-bit colour. Without the cache this is
// the hot loop: width*height linear scans over 256 entries, every frame.
function makeMapper(palette, count) {
  const cache = new Int16Array(32768).fill(-1);
  return (r, g, b) => {
    const k = key15(r, g, b);
    const hit = cache[k];
    if (hit >= 0) return hit;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < count; i++) {
      const dr = r - palette[i * 3], dg = g - palette[i * 3 + 1], db = b - palette[i * 3 + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = i; if (!d) break; }
    }
    cache[k] = best;
    return best;
  };
}

// Floyd-Steinberg: two padded error rows, so the diagonal terms need no bounds
// checks and only one extra row of floats is alive at a time.
function toIndices(rgba, w, h, palette, map) {
  const idx = new Uint8Array(w * h);
  const n = w + 2;
  let cr = new Float32Array(n), cg = new Float32Array(n), cb = new Float32Array(n);
  let nr = new Float32Array(n), ng = new Float32Array(n), nb = new Float32Array(n);

  for (let y = 0; y < h; y++) {
    nr.fill(0); ng.fill(0); nb.fill(0);
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4, q = x + 1;
      const r = clamp255(rgba[p] + cr[q]);
      const g = clamp255(rgba[p + 1] + cg[q]);
      const b = clamp255(rgba[p + 2] + cb[q]);
      const pi = map(r, g, b);
      idx[y * w + x] = pi;

      const er = r - palette[pi * 3], eg = g - palette[pi * 3 + 1], eb = b - palette[pi * 3 + 2];
      cr[q + 1] += er * 0.4375; cg[q + 1] += eg * 0.4375; cb[q + 1] += eb * 0.4375; // 7/16 right
      nr[q - 1] += er * 0.1875; ng[q - 1] += eg * 0.1875; nb[q - 1] += eb * 0.1875; // 3/16 down-left
      nr[q] += er * 0.3125; ng[q] += eg * 0.3125; nb[q] += eb * 0.3125;             // 5/16 down
      nr[q + 1] += er * 0.0625; ng[q + 1] += eg * 0.0625; nb[q + 1] += eb * 0.0625; // 1/16 down-right
    }
    [cr, nr] = [nr, cr]; [cg, ng] = [ng, cg]; [cb, nb] = [nb, cb];
  }
  return idx;
}

// ---------- LZW ----------

// GIF's variable-width LZW. Code width grows as the dictionary fills and the
// dictionary is reset with a clear code once it hits 4096 entries; the width
// bump happens inside the emitter, after the code is written, so the decoder
// stays in step (it widens one code later than the encoder assigns).
function lzwEncode(indices, minCodeSize) {
  const CLEAR = 1 << minCodeSize;
  const EOI = CLEAR + 1;
  const initBits = minCodeSize + 1;

  let buf = new Uint8Array(4096), len = 0;
  const put = (byte) => {
    if (len === buf.length) { const g = new Uint8Array(len * 2); g.set(buf); buf = g; }
    buf[len++] = byte;
  };

  let codeSize = initBits;
  let maxCode = (1 << codeSize) - 1;
  let nextCode = EOI + 1;
  let acc = 0, accBits = 0, cleared = false;

  function output(code) {
    acc |= code << accBits;
    accBits += codeSize;
    while (accBits >= 8) { put(acc & 0xff); acc >>>= 8; accBits -= 8; }
    if (cleared) {
      codeSize = initBits;
      maxCode = (1 << codeSize) - 1;
      cleared = false;
    } else if (nextCode > maxCode && codeSize < 12) {
      codeSize++;
      maxCode = (1 << codeSize) - 1;
    }
  }

  output(CLEAR);
  if (indices.length) {
    let dict = new Map();
    let ent = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const c = indices[i];
      const key = (c << 12) | ent; // ent < 4096, c < 256
      const found = dict.get(key);
      if (found !== undefined) { ent = found; continue; }
      output(ent);
      ent = c;
      if (nextCode < 4096) {
        dict.set(key, nextCode++);
      } else {
        dict = new Map();
        nextCode = EOI + 1;
        cleared = true;
        output(CLEAR); // still emitted at the old width, as the decoder expects
      }
    }
    output(ent);
  }
  output(EOI);
  if (accBits > 0) put(acc & 0xff);

  return buf.subarray(0, len);
}

// ---------- container ----------

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// createGif(w, h) -> { addFrame(rgba, delayCs), finish() -> Uint8Array }.
// Every frame carries its own 256-entry local colour table: 768 bytes each,
// but a shared global palette tracks a video's changing colours badly.
export function createGif(width, height, { loop = 0, colors = 256 } = {}) {
  const parts = [];
  const push = (a) => parts.push(a instanceof Uint8Array ? a : Uint8Array.from(a));

  push(enc.encode("GIF89a"));
  // logical screen descriptor: no global colour table, no background, 1:1 pixels
  push([width & 255, width >> 8, height & 255, height >> 8, 0x00, 0x00, 0x00]);
  // NETSCAPE2.0 application extension = loop forever (loop 0)
  push([0x21, 0xff, 0x0b, ...enc.encode("NETSCAPE2.0"), 0x03, 0x01, loop & 255, loop >> 8, 0x00]);

  return {
    addFrame(rgba, delayCs) {
      const { palette, count } = medianCut(rgba, colors);
      const idx = toIndices(rgba, width, height, palette, makeMapper(palette, count));

      // graphic control extension: disposal 1 (leave in place), no transparency
      push([0x21, 0xf9, 0x04, 0x04, delayCs & 255, delayCs >> 8, 0x00, 0x00]);
      // image descriptor, full frame, local colour table of 256 entries
      push([0x2c, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 0x87]);
      push(palette);
      push([8]); // LZW minimum code size (matches the 256-entry table)

      const data = lzwEncode(idx, 8);
      for (let i = 0; i < data.length; i += 255) {
        const chunk = data.subarray(i, i + 255);
        push([chunk.length]);
        push(chunk);
      }
      push([0x00]); // end of image data sub-blocks
    },

    finish() {
      push([0x3b]); // trailer
      return concat(parts);
    },
  };
}
