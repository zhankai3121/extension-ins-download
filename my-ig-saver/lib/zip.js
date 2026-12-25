// Minimal store-mode (no compression) ZIP builder.
// Media files (jpg/mp4) are already compressed, so storing is fine and keeps
// this dependency-free. Implements CRC32 + local/central directory records.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

// dosTime: fixed timestamp keeps output deterministic and avoids tz quirks.
const DOS_TIME = 0;
const DOS_DATE = 0x21; // 1980-01-01

const MAX_ZIP32_ENTRIES = 0xffff;
const MAX_ZIP32_SIZE = 0xffffffff;

// entries: [{ name: string, data: Uint8Array }]
// Returns an array of Uint8Array chunks suitable for `new Blob(parts, ...)`,
// avoiding a second full-archive buffer allocation during ZIP assembly.
export function buildZipParts(entries) {
  if (entries.length > MAX_ZIP32_ENTRIES) {
    throw new Error(`ZIP entry limit exceeded (${entries.length} > ${MAX_ZIP32_ENTRIES})`);
  }
  const fileParts = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const size = data.length;
    if (size > MAX_ZIP32_SIZE || offset > MAX_ZIP32_SIZE) {
      throw new Error("ZIP exceeds 4 GiB format limit; enable ZIP split in settings");
    }

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);   // local file header sig
    lv.setUint16(4, 20, true);            // version needed
    lv.setUint16(6, 0x0800, true);        // flags: UTF-8 names
    lv.setUint16(8, 0, true);             // method: store
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);         // compressed size
    lv.setUint32(22, size, true);         // uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);            // extra len
    local.set(nameBytes, 30);

    fileParts.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);    // central dir sig
    cv.setUint16(4, 20, true);            // version made by
    cv.setUint16(6, 20, true);            // version needed
    cv.setUint16(8, 0x0800, true);        // flags
    cv.setUint16(10, 0, true);            // method
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);       // local header offset
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + size;
  }

  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const centralOffset = offset;
  if (centralOffset > MAX_ZIP32_SIZE || centralSize > MAX_ZIP32_SIZE) {
    throw new Error("ZIP exceeds 4 GiB format limit; enable ZIP split in settings");
  }

  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);      // EOCD sig
  ev.setUint16(8, entries.length, true);  // entries on this disk
  ev.setUint16(10, entries.length, true); // total entries
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);

  return [...fileParts, ...central, end];
}

// Returns a single Uint8Array containing the ZIP archive.
export function buildZip(entries) {
  const parts = buildZipParts(entries);
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}
