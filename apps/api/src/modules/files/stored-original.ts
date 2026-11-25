import type { FileAsset } from "@fashion/db";
import { ServiceUnavailableException } from "@nestjs/common";
import { isObjectNotFoundError, type FileStorage } from "./storage.service";

export type OriginalInspection = "missing" | "mismatch" | "verified" | "without-checksum";

export function checksumSha256Base64(sha256: string): string {
  return Buffer.from(sha256, "hex").toString("base64");
}

export async function inspectOriginal(
  storage: Pick<FileStorage, "head">,
  file: Pick<FileAsset, "objectKey" | "sizeBytes" | "mimeType" | "sha256">,
): Promise<OriginalInspection> {
  let head: Awaited<ReturnType<FileStorage["head"]>>;
  try {
    head = await storage.head(file.objectKey);
  } catch (error) {
    if (isObjectNotFoundError(error)) return "missing";
    throw new ServiceUnavailableException({
      code: "UPLOAD_STORAGE_UNAVAILABLE", message: "暂时无法读取原图，请稍后重试",
    }, { cause: error });
  }
  const knownLength = Number.isSafeInteger(head.contentLength) && head.contentLength >= 0;
  const storedType = head.contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if ((knownLength && head.contentLength !== file.sizeBytes) || (storedType && storedType !== file.mimeType) ||
    (head.checksumSha256 !== undefined && head.checksumSha256 !== checksumSha256Base64(file.sha256))) return "mismatch";
  if (!knownLength || !storedType) {
    throw new ServiceUnavailableException({ code: "UPLOAD_STORAGE_UNAVAILABLE", message: "暂时无法核对原图信息，请稍后重试" });
  }
  return head.checksumSha256 === undefined ? "without-checksum" : "verified";
}
