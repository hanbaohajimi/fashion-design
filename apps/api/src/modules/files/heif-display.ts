import { HeifDisplayDecodeError, renderHeifDisplayPng } from "@fashion/image";
import { ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { createHash } from "node:crypto";

const maxCacheBytes = 32 * 1024 * 1024;
const maxPending = 8;
const recent = new Map<string, Buffer>();
const inFlight = new Map<string, Promise<Buffer>>();
let bytesCached = 0;
let pending = 0;
let tail: Promise<void> = Promise.resolve();

export function isHeifContentType(type?: string | null) {
  return /^image\/hei[cf]$/iu.test(type?.split(";")[0]?.trim() ?? "");
}

/** Wildcard-only clients (downloads, API consumers) keep the original representation. */
export function acceptsPngDisplay(accept = "") {
  const types = accept.toLowerCase().split(",").map(part => part.trim().split(/\s*;\s*/u));
  const entry = types.find(([mime]) => mime === "image/png") ?? types.find(([mime]) => mime === "image/*");
  return Boolean(entry && !entry.some(parameter => /^q=0(?:\.0*)?$/u.test(parameter)));
}

/** Call only after checking access and HEAD on the current private original. */
export function displayHeif(key: string, checksum: string | undefined, read: () => Promise<Buffer>): Promise<Buffer> {
  // A multipart composite checksum describes the parts, not the SHA-256 of the complete byte stream.
  const digest = checksum && !/-\d+$/u.test(checksum) ? checksum : undefined;
  const identity = digest ? JSON.stringify([key, digest]) : undefined;
  if (identity) {
    const cached = recent.get(identity);
    if (cached) {
      recent.delete(identity);
      recent.set(identity, cached);
      return Promise.resolve(cached);
    }
    const existing = inFlight.get(identity);
    if (existing) return existing;
  }
  if (pending >= maxPending) throw new ServiceUnavailableException("原图预览正在处理，请稍后重试");
  pending++;
  // Start reading after the previous conversion completes, so queued requests do not hold large images.
  const work = tail.then(async () => {
    const source = await read();
    if (digest && createHash("sha256").update(source).digest("base64") !== digest) {
      throw new ServiceUnavailableException("原图已变化，请重新读取");
    }
    let png: Buffer;
    try {
      png = await renderHeifDisplayPng(source);
    } catch (cause) {
      if (cause instanceof HeifDisplayDecodeError) {
        throw new UnprocessableEntityException("原图无法生成预览，请检查图片是否完整", { cause });
      }
      throw new ServiceUnavailableException("原图预览暂时不可用，请重试", { cause });
    }
    if (identity && png.length <= maxCacheBytes) {
      while (bytesCached + png.length > maxCacheBytes || recent.size >= 64) {
        const oldest = recent.entries().next().value;
        if (!oldest) break;
        recent.delete(oldest[0]);
        bytesCached -= oldest[1].length;
      }
      recent.set(identity, png);
      bytesCached += png.length;
    }
    return png;
  }).finally(() => { pending--; if (identity) inFlight.delete(identity); });
  tail = work.then(() => undefined, () => undefined);
  if (identity) inFlight.set(identity, work);
  return work;
}
