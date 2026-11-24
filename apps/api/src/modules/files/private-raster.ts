import {
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from "@nestjs/common";

import { IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from "./files.schemas";
import { isObjectNotFoundError, type FileStorage } from "./storage.service";

const rasterTypes = new Set<string>([...IMAGE_MIME_TYPES, "image/avif", "image/gif"]);
type RasterStorage = Pick<FileStorage, "head" | "readPrefix">;

function storageError(error: unknown): Error {
  return isObjectNotFoundError(error)
    ? new NotFoundException("图片文件不存在")
    : new ServiceUnavailableException("图片暂时无法读取");
}

export async function readPrivateRaster(storage: RasterStorage, objectKey: string) {
  const info = await storage.head(objectKey).catch((error: unknown) => { throw storageError(error); });
  const contentType = info.contentType?.split(";")[0]?.trim().toLowerCase();
  if (!contentType || !rasterTypes.has(contentType)) {
    throw new UnsupportedMediaTypeException("当前图像格式无法直接导出");
  }
  if (info.contentLength > MAX_IMAGE_BYTES) throw new PayloadTooLargeException("图片超过导出读取上限");
  if (!Number.isSafeInteger(info.contentLength) || info.contentLength <= 0) {
    throw new ServiceUnavailableException("无法确认图片大小");
  }
  const bytes = await storage.readPrefix(objectKey, info.contentLength).catch((error: unknown) => { throw storageError(error); });
  if (bytes.byteLength !== info.contentLength) throw new ServiceUnavailableException("图片读取不完整");
  return { body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), contentType };
}
