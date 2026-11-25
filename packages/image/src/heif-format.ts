const HEVC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis"]);
const HEIF_BRANDS = new Set(["mif1", "msf1"]);

/** Inspect only the bounded ftyp box; generic HEIF brands are also used by AVIF. */
export function detectHeifMime(bytes: Uint8Array, declaredType?: string): "image/heic" | "image/heif" | null {
  const brandAt = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 16 || brandAt(4) !== "ftyp") return null;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size = header.getUint32(0);
  let majorOffset = 8;
  if (size === 1) {
    if (bytes.length < 24) return null;
    size = Number(header.getBigUint64(8));
    majorOffset = 16;
  }
  if (size < majorOffset + 8 || size > Math.min(bytes.length, 4096) || size % 4 !== 0) return null;
  const major = brandAt(majorOffset);
  if (!HEVC_BRANDS.has(major) && !HEIF_BRANDS.has(major) && major !== "miaf") return null;
  let heic = HEVC_BRANDS.has(major);
  let heif = HEIF_BRANDS.has(major);
  for (let offset = majorOffset + 8; offset < size; offset += 4) {
    const brand = brandAt(offset);
    if (brand === "avif" || brand === "avis") return null;
    heic ||= HEVC_BRANDS.has(brand);
    heif ||= HEIF_BRANDS.has(brand);
  }
  if (heif && declaredType === "image/heif") return "image/heif";
  if (heic) return "image/heic";
  return heif ? "image/heif" : null;
}

export function isHeifImage(bytes: Uint8Array): boolean {
  return detectHeifMime(bytes) !== null;
}
