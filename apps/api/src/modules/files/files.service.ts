import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { requireProjectFile } from "./project-file-access";
import { FileStatus, Prisma, type PrismaClient } from "@fashion/db";
import { detectHeifMime } from "@fashion/image";
import { thumbnailFailureMessage } from "@fashion/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";

import type { SignUploadInput } from "./files.schemas";
import type { FileStorage } from "./storage.service";
import { checksumSha256Base64, inspectOriginal, type OriginalInspection } from "./stored-original";
import { readPrivateRaster } from "./private-raster";
import { isHeifContentType } from "./heif-display";
import { ensureThumbnailJob, type ThumbnailJobs } from "./thumbnail-queue.service";

export const FILES_DB = Symbol("FILES_DB");
export const FILE_STORAGE = Symbol("FILE_STORAGE");
export const THUMBNAIL_JOBS = Symbol("THUMBNAIL_JOBS");

type FilesDatabase = Pick<PrismaClient, "fileAsset" | "project">;
type FileRecord = Awaited<ReturnType<FilesDatabase["fileAsset"]["findUnique"]>>;

const IMAGE_SIGNATURE_BYTES = 24;
const CONTAINER_SIGNATURE_BYTES = 4096;
// Cleanup cannot claim a pending file before one hour. A renewed lease leaves
// enough time for a ten-minute signed PUT without fencing other fresh signers.
const PENDING_LEASE_REFRESH_MS = 30 * 60_000;

export function detectVideoMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 16 && ascii(bytes, 4, 8) === "ftyp" && ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash"].includes(ascii(bytes, 8, 12))) return "video/mp4";
  if (bytes.length >= 16 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 && ascii(bytes, 4, bytes.length).includes("webm")) return "video/webm";
  return null;
}

function isHeifMime(type: string) {
  return type === "image/heic" || type === "image/heif";
}

export function detectImageMime(bytes: Uint8Array, declaredType?: string): string | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
      (value, index) => bytes[index] === value,
    )
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return detectHeifMime(bytes, declaredType);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.slice(start, end));
}

@Injectable()
export class FilesService {
  constructor(
    @Inject(FILES_DB) private readonly database: FilesDatabase,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(THUMBNAIL_JOBS) private readonly thumbnailJobs: ThumbnailJobs,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy = new ProjectAccessPolicy(database as unknown as ConstructorParameters<typeof ProjectAccessPolicy>[0]),
  ) {}

  async signUpload(userId: string, input: SignUploadInput) {
    await this.assertProjectOwnership(userId, input.projectId);
    let file = await this.database.fileAsset.findUnique({
      where: {
        ownerId_sha256: {
          ownerId: userId,
          sha256: input.sha256,
        },
      },
    });
    let deduplicated = Boolean(file);

    if (!file) {
      const id = randomUUID();
      try {
        file = await this.database.fileAsset.create({
          data: {
            id,
            mimeType: input.mimeType,
            objectKey: `originals/${userId}/${id}/source`,
            originalName: input.name,
            ownerId: userId,
            sha256: input.sha256,
            sizeBytes: input.size,
          },
        });
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== "P2002"
        ) {
          throw error;
        }
        file = await this.database.fileAsset.findUnique({
          where: {
            ownerId_sha256: {
              ownerId: userId,
              sha256: input.sha256,
            },
          },
        });
        deduplicated = Boolean(file);
      }
    }

    if (!file) {
      throw new Error("文件去重记录创建失败");
    }

    const equivalentHeif = isHeifMime(file.mimeType) && isHeifMime(input.mimeType);
    if ((file.mimeType !== input.mimeType && !equivalentHeif) || file.sizeBytes !== input.size) {
      throw new BadRequestException({
        code: "FILE_HASH_CONFLICT",
        message: "文件摘要已存在，但文件类型或大小不一致",
      });
    }

    let inspectPending = deduplicated && file.status === FileStatus.PENDING;
    if (file.status === FileStatus.PENDING && Date.now() - file.updatedAt.getTime() >= PENDING_LEASE_REFRESH_MS) {
      const renewedAt = new Date();
      const lease = await this.database.fileAsset.updateMany({
        where: { id: file.id, ownerId: userId, status: FileStatus.PENDING, updatedAt: file.updatedAt },
        data: { updatedAt: renewedAt },
      });
      file = lease.count ? { ...file, updatedAt: renewedAt } : await this.assertFileOwnership(userId, file.id);
    }

    if (file.status === FileStatus.FAILED) {
      inspectPending = false;
      const reset = await this.database.fileAsset.updateMany({
        where: {
          id: file.id,
          ownerId: userId,
          status: FileStatus.FAILED,
          updatedAt: file.updatedAt,
        },
        data: {
          ...(equivalentHeif && file.mimeType !== input.mimeType ? { mimeType: input.mimeType } : {}),
          completedAt: null,
          errorMessage: null,
          height: null,
          status: FileStatus.PENDING,
          thumbnail1024Key: null,
          thumbnail256Key: null,
          width: null,
        },
      });
      if (reset.count > 0) {
        const staleThumbnailKeys = [
          file.thumbnail1024Key,
          file.thumbnail256Key,
        ].filter((key): key is string => Boolean(key));
        await Promise.allSettled(
          [...new Set(staleThumbnailKeys)].map((key) =>
            this.storage.delete(key),
          ),
        );
      }
      file = await this.assertFileOwnership(userId, file.id);
      if (reset.count === 0 && file.status === FileStatus.FAILED) {
        throw new ConflictException({
          code: "FILE_RETRY_STATE_CHANGED",
          message: "文件重试状态已发生变化，请重新发起上传",
        });
      }
    }

    let uploadRequired = file.status === FileStatus.PENDING;
    if (file.status === FileStatus.READY) {
      const inspection = await inspectOriginal(this.storage, file);
      // The same checksum-bound PUT can restore the original in place while
      // other projects keep using this record and its verified thumbnails.
      uploadRequired = inspection === "missing" || inspection === "mismatch";
    } else if (inspectPending && file.status === FileStatus.PENDING) {
      const inspection = await inspectOriginal(this.storage, file);
      if (inspection === "verified") {
        const confirmed = await this.confirmOriginal(userId, file, inspection);
        return { deduplicated, file: confirmed, upload: null };
      }
    }
    const checksumSha256 = checksumSha256Base64(file.sha256);

    return {
      deduplicated,
      file: this.toResponse(file),
      upload: uploadRequired
        ? {
            headers: {
              "Content-Type": file.mimeType,
              "x-amz-checksum-sha256": checksumSha256,
            },
            method: "PUT" as const,
            url: await this.storage.createUploadUrl(
              file.objectKey,
              file.mimeType,
              file.sizeBytes,
              checksumSha256,
            ),
          }
        : null,
    };
  }

  async complete(userId: string, fileId: string) {
    const file = await this.assertFileOwnership(userId, fileId);
    if (file.status === FileStatus.PROCESSING) return this.reconcileThumbnailJob(userId, file);
    return this.confirmOriginal(userId, file, await inspectOriginal(this.storage, file));
  }

  private async confirmOriginal(userId: string, file: NonNullable<FileRecord>, inspection: OriginalInspection) {
    const fileId = file.id;
    if (inspection === "missing") {
      throw new BadRequestException({ code: "UPLOAD_NOT_FOUND", message: "未找到已直传的原图，请重试上传" });
    }
    if (inspection === "mismatch") {
      if (file.status === FileStatus.READY) {
        throw new BadRequestException({ code: "UPLOAD_MISMATCH", message: "原图与已确认的文件不一致，请重新选择原文件" });
      }
      // Only invalidate the exact pending upload inspected above; never delete a newer retry.
      const invalidated = await this.database.fileAsset.updateMany({
        where: { id: file.id, ownerId: userId, status: FileStatus.PENDING, updatedAt: file.updatedAt },
        data: { status: FileStatus.FAILED, errorMessage: "上传后的文件大小、类型或摘要与签名请求不一致" },
      });
      // Failed objects are reclaimed under the cleanup row lock, without racing a fresh retry.
      if (!invalidated.count) throw new ConflictException({ code: "UPLOAD_STATE_CHANGED", message: "上传状态已变化，请刷新后重试" });
      throw new BadRequestException({
        code: "UPLOAD_MISMATCH",
        message: "上传后的文件大小或类型与签名请求不一致",
      });
    }
    if (file.status === FileStatus.READY) return this.toResponse(file);

    let detectedMime: string | null;
    try {
      const prefix = await this.storage.readPrefix(
        file.objectKey,
        file.mimeType.startsWith("video/") || isHeifMime(file.mimeType) ? CONTAINER_SIGNATURE_BYTES : IMAGE_SIGNATURE_BYTES,
      );
      detectedMime = file.mimeType.startsWith("video/") ? detectVideoMime(prefix) : detectImageMime(prefix, file.mimeType);
    } catch (error) {
      throw new ServiceUnavailableException(
        {
          code: "UPLOAD_INSPECTION_UNAVAILABLE",
          message: "暂时无法校验上传内容，请稍后重试",
        },
        { cause: error },
      );
    }
    if (detectedMime !== file.mimeType) {
      const invalidated = await this.database.fileAsset.updateMany({
        where: {
          id: file.id,
          ownerId: userId,
          status: FileStatus.PENDING,
          updatedAt: file.updatedAt,
        },
        data: {
          errorMessage: file.mimeType.startsWith("video/") ? "文件内容不是有效视频或与声明类型不一致" : "文件内容不是有效图片或与声明类型不一致",
          status: FileStatus.FAILED,
        },
      });
      if (invalidated.count === 0) {
        const current = await this.assertFileOwnership(userId, fileId);
        if (current.status === FileStatus.READY) {
          return this.toResponse(current);
        }
        if (current.status === FileStatus.PROCESSING) {
          return this.reconcileThumbnailJob(userId, current);
        }
        throw new ConflictException({
          code: "UPLOAD_STATE_CHANGED",
          message: "文件状态已发生变化，请重新获取文件状态后再试",
        });
      }
      // Reclaim under the cleanup row lock so an immediate retry cannot lose its new object.
      throw new BadRequestException({
        code: file.mimeType.startsWith("video/") ? "INVALID_VIDEO_CONTENT" : "INVALID_IMAGE_CONTENT",
        message: file.mimeType.startsWith("video/") ? "文件内容不是有效视频或与声明类型不一致" : "文件内容不是有效图片或与声明类型不一致",
      });
    }

    const completedAt = new Date();
    const claim = await this.database.fileAsset.updateMany({
      where: {
        id: file.id,
        ownerId: userId,
        status: FileStatus.PENDING,
        updatedAt: file.updatedAt,
      },
      data: {
        completedAt,
        errorMessage: null,
        status: file.mimeType.startsWith("video/") ? FileStatus.READY : FileStatus.PROCESSING,
      },
    });
    if (claim.count === 0) {
      const current = await this.assertFileOwnership(userId, fileId);
      if (current.status === FileStatus.READY) {
        return this.toResponse(current);
      }
      if (current.status === FileStatus.PROCESSING) {
        return this.reconcileThumbnailJob(userId, current);
      }
      throw new ConflictException({
        code: "UPLOAD_STATE_CHANGED",
        message: "文件状态已发生变化，请重新获取文件状态后再试",
      });
    }

    if (file.mimeType.startsWith("video/")) return this.toResponse(await this.assertFileOwnership(userId, fileId));
    const processing = {
      ...file,
      completedAt,
      errorMessage: null,
      status: FileStatus.PROCESSING,
    };
    return this.reconcileThumbnailJob(userId, processing);
  }

  async assertReadable(userId: string, fileId: string, projectId?: string) {
    return requireProjectFile(this.database, this.access, userId, fileId, projectId);
  }

  async get(userId: string, fileId: string) {
    return this.toResponse(await requireProjectFile(this.database, this.access, userId, fileId));
  }

  async contentUrl(userId: string, fileId: string) {
    return this.signDownload((await this.readyFile(userId, fileId)).objectKey, 300);
  }

  private async signDownload(key: string, seconds: number) {
    try {
      return await this.storage.createDownloadUrl(key, seconds);
    } catch (error) {
      throw new ServiceUnavailableException("文件暂时无法读取，请稍后重试", { cause: error });
    }
  }

  private async readyFile(userId: string, fileId: string) {
    const file = await requireProjectFile(this.database, this.access, userId, fileId);
    if (file.status !== FileStatus.READY) throw new BadRequestException("文件尚未就绪");
    return file;
  }

  async thumbnailUrl(
    userId: string,
    fileId: string,
    size: "256" | "1024",
  ): Promise<string> {
    return this.signDownload(await this.thumbnailKey(userId, fileId, size), 60);
  }

  async inlineImage(userId: string, fileId: string, size?: "256" | "1024", display = false) {
    const key = size ? await this.thumbnailKey(userId, fileId, size) : (await this.readyFile(userId, fileId)).objectKey;
    const result = await readPrivateRaster(this.storage, key, display);
    await this.confirmDisplaySource(userId, fileId, key, size);
    return result;
  }

  async displayContent(userId: string, fileId: string) {
    const file = await this.readyFile(userId, fileId);
    if (!isHeifContentType(file.mimeType)) return this.signDownload(file.objectKey, 300);
    const result = await readPrivateRaster(this.storage, file.objectKey, true);
    await this.confirmDisplaySource(userId, fileId, file.objectKey);
    return result;
  }

  private async confirmDisplaySource(userId: string, fileId: string, key: string, size?: "256" | "1024") {
    const currentKey = size ? await this.thumbnailKey(userId, fileId, size) : (await this.readyFile(userId, fileId)).objectKey;
    if (currentKey !== key) {
      throw new ConflictException("预览期间图源已变化，请重新打开图片");
    }
  }

  private async thumbnailKey(userId: string, fileId: string, size: "256" | "1024") {
    const file = await requireProjectFile(this.database, this.access, userId, fileId);
    const objectKey =
      size === "1024" ? file.thumbnail1024Key : file.thumbnail256Key;
    if (file.status !== FileStatus.READY || !objectKey) {
      throw new NotFoundException({
        code: "THUMBNAIL_NOT_READY",
        message: "缩略图尚未生成",
      });
    }
    return objectKey;
  }

  private async assertProjectOwnership(
    userId: string,
    projectId: string,
  ): Promise<void> {
    await this.access.require(userId, projectId);
  }

  private async assertFileOwnership(userId: string, fileId: string) {
    const file = await this.database.fileAsset.findUnique({
      where: { id: fileId },
    });
    if (!file) {
      throw new NotFoundException({
        code: "FILE_NOT_FOUND",
        message: "文件不存在",
      });
    }
    if (file.ownerId !== userId) {
      throw new ForbiddenException({
        code: "FILE_FORBIDDEN",
        message: "无权访问该文件",
      });
    }
    return file;
  }

  private async reconcileThumbnailJob(
    userId: string,
    file: NonNullable<FileRecord>,
  ) {
    try {
      await ensureThumbnailJob(this.database, this.thumbnailJobs, file.id, file.completedAt);
    } catch (error) {
      await this.database.fileAsset.updateMany({
        where: {
          completedAt: file.completedAt,
          id: file.id,
          ownerId: userId,
          status: FileStatus.PROCESSING,
        },
        data: {
          errorMessage: "缩略图任务入队状态未知，请重试完成请求",
        },
      });
      throw new ServiceUnavailableException(
        {
          code: "THUMBNAIL_QUEUE_UNAVAILABLE",
          message: "缩略图任务暂时无法入队，请稍后重试完成请求",
        },
        { cause: error },
      );
    }

    await this.database.fileAsset.updateMany({
      where: {
        completedAt: file.completedAt,
        id: file.id,
        ownerId: userId,
        status: FileStatus.PROCESSING,
      },
      data: { errorMessage: null },
    });
    return this.toResponse(await this.assertFileOwnership(userId, file.id));
  }

  private toResponse(file: NonNullable<FileRecord>) {
    return {
      error: file.status === FileStatus.FAILED && file.completedAt && file.mimeType.startsWith("image/")
        ? thumbnailFailureMessage(file.errorMessage ?? undefined) : file.errorMessage,
      height: file.height,
      id: file.id,
      mimeType: file.mimeType,
      name: file.originalName,
      size: file.sizeBytes,
      status: file.status,
      thumbnail1024Url: file.status === FileStatus.READY && file.thumbnail1024Key
        ? `/api/files/${encodeURIComponent(file.id)}/thumbnail/1024`
        : null,
      thumbnail256Url: file.status === FileStatus.READY && file.thumbnail256Key
        ? `/api/files/${encodeURIComponent(file.id)}/thumbnail/256`
        : null,
      width: file.width,
    };
  }
}
