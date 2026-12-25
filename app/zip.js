// Makes a ZIP file in the browser, without compression, so a lab downloads as one folder. files: [[path, Uint8Array]]
const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = bytes => { let c = -1; for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; };

// Little-endian numbers: [size in bytes, value]
const pack = fields => Uint8Array.from(fields.flatMap(([size, v]) => Array.from({ length: size }, (_, i) => (v >>> (8 * i)) & 255)));

export function zip(files) {
  const local = [], central = [];
  let at = 0, centralSize = 0;
  for (const [path, data] of files) {
    const name = new TextEncoder().encode(path);
    // version 2.0, UTF-8 names, stored, 1 January 1980 (a fixed date keeps the file the same every time)
    const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 33], [4, crc32(data)], [4, data.length], [4, data.length], [2, name.length], [2, 0]];
    const head = pack([[4, 0x04034b50], ...common]);
    const entry = pack([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]);
    local.push(head, name, data);
    central.push(entry, name);
    at += head.length + name.length + data.length;
    centralSize += entry.length + name.length;
  }
  const end = pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, centralSize], [4, at], [2, 0]]);
  return new Blob([...local, ...central, end], { type: 'application/zip' });
}
