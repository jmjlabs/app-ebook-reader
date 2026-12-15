/**
 * Pure TypeScript PKZIP Central Directory parser & builder supporting Method 0 (STORE)
 * and Method 8 (DEFLATE via standard Web `DecompressionStream("deflate-raw")`)
 * so binary `.epub` archives unpack directly in browser & Bun memory with zero dependencies.
 */

const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LOC_SIGNATURE = 0x04034b50;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    void writer.write(new Uint8Array(compressed));
    void writer.close();
    const res = new Response(ds.readable);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error("DecompressionStream('deflate-raw') unavailable in this runtime");
}

export async function unpackZipArchive(zipBytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  if (zipBytes.byteLength < 22) {
    throw new Error("Invalid EPUB/ZIP archive: file shorter than 22-byte EOCD header");
  }

  // Locate End of Central Directory (EOCD) scanning backwards up to 65557 bytes
  const minSearch = Math.max(0, zipBytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let pos = zipBytes.byteLength - 22; pos >= minSearch; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      eocdOffset = pos;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error("Invalid EPUB/ZIP archive: End of Central Directory signature not found");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  const files = new Map<string, Uint8Array>();
  const decoder = new TextDecoder("utf-8");
  let ptr = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > zipBytes.byteLength || view.getUint32(ptr, true) !== CEN_SIGNATURE) {
      throw new Error("Corrupted ZIP Central Directory entry header");
    }

    const compressionMethod = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const entryName = decoder
      .decode(zipBytes.subarray(ptr + 46, ptr + 46 + nameLen))
      .replace(/^\/+/, "");
    ptr += 46 + nameLen + extraLen + commentLen;

    if (entryName.endsWith("/")) continue;

    if (
      localHeaderOffset + 30 > zipBytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== LOC_SIGNATURE
    ) {
      throw new Error(`Invalid local file header for '${entryName}'`);
    }

    const locNameLen = view.getUint16(localHeaderOffset + 26, true);
    const locExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + locNameLen + locExtraLen;
    const rawSlice = zipBytes.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      files.set(entryName, new Uint8Array(rawSlice));
    } else if (compressionMethod === 8) {
      files.set(entryName, await inflateRawBytes(rawSlice));
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} on '${entryName}'`);
    }
  }

  return files;
}

/**
 * Builds an uncompressed (Method 0 STORE, per OCF EPUB `mimetype` requirements)
 * standards-compliant PKZIP binary buffer from `(path, content)` entries.
 */
export function createStoreZipArchive(
  entries: ReadonlyArray<{ path: string; data: Uint8Array | string }>
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const item of entries) {
    const nameBytes = encoder.encode(item.path);
    const payload = typeof item.data === "string" ? encoder.encode(item.data) : item.data;
    const checksum = crc32(payload);

    // Local File Header (30 bytes + filename + payload)
    const loc = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, LOC_SIGNATURE, true);
    lv.setUint16(4, 20, true); // version needed 2.0
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // STORE method 0
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, payload.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    loc.set(nameBytes, 30);

    // Central Directory Header (46 bytes + filename)
    const cen = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, CEN_SIGNATURE, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, payload.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, localOffset, true);
    cen.set(nameBytes, 46);

    localParts.push(loc, payload);
    centralParts.push(cen);
    localOffset += loc.byteLength + payload.byteLength;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIGNATURE, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, localOffset, true);

  const totalBytes = localOffset + centralSize + 22;
  const archive = new Uint8Array(totalBytes);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    archive.set(part, pos);
    pos += part.byteLength;
  }
  return archive;
}
