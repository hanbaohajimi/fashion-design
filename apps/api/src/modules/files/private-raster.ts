import {
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";

import { IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from "./files.schemas";
import { isObjectNotFoundError, type FileStorage } from "./storage.service";
import { displayHeif, isHeifContentType } from "./heif-display";

const rasterTypes = new Set<string>([...IMAGE_MIME_TYPES, "image/avif", "image/gif"]);
type RasterStorage = Pick<FileStorage, "head" | "readPrefix">;
type RasterResponse = { body: Buffer; contentType: string; convertedFromHeif?: true };

function storageError(error: unknown): Error {
  return isObjectNotFoundError(error)
    ? new NotFoundException("图片文件不存在")
    : new ServiceUnavailableException("图片暂时无法读取");
}

const readHead = (storage: RasterStorage, key: string) => storage.head(key).catch((error: unknown) => { throw storageError(error); });

export async function readPrivateRaster(storage: RasterStorage, objectKey: string, display = false, info?: Awaited<ReturnType<FileStorage["head"]>>): Promise<RasterResponse> {
  info ??= await readHead(storage, objectKey);
  const contentType = info.contentType?.split(";")[0]?.trim().toLowerCase();
  if (!contentType || !rasterTypes.has(contentType)) {
    throw new UnsupportedMediaTypeException("当前图像格式无法直接导出");
  }
  if (info.contentLength > MAX_IMAGE_BYTES) throw new PayloadTooLargeException("图片超过导出读取上限");
  if (!Number.isSafeInteger(info.contentLength) || info.contentLength <= 0) {
    throw new ServiceUnavailableException("无法确认图片大小");
  }
  const length = info.contentLength;
  const read = async () => {
    const bytes = await storage.readPrefix(objectKey, length).catch((error: unknown) => { throw storageError(error); });
    if (bytes.byteLength !== length) throw new ServiceUnavailableException("图片读取不完整");
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  };
  if (display && isHeifContentType(contentType)) {
    return { body: await displayHeif(objectKey, info.checksumSha256, read), contentType: "image/png", convertedFromHeif: true };
  }
  return { body: await read(), contentType };
}

export async function browserImage(storage: RasterStorage & Pick<FileStorage, "createDownloadUrl">, key: string, ttl: number) {
  const info = await readHead(storage, key);
  return isHeifContentType(info.contentType) ? readPrivateRaster(storage, key, true, info) : storage.createDownloadUrl(key, ttl);
}
