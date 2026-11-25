import { ExportStatus, type Prisma, type PrismaClient } from "@fashion/db";
import { ConflictException, GoneException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { isObjectNotFoundError, type FileStorage } from "../files/storage.service";
import type { ProjectAccessPolicy } from "../studio/project-access.policy";

const DOWNLOAD_SIGNATURE_SECONDS = 60;
const FILE_UNAVAILABLE = { code: "EXPORT_FILE_UNAVAILABLE", message: "导出文件已不可用，请重新导出" } as const;
type ReadableExport = Prisma.ExportJobGetPayload<{ omit: { lookbookSnapshot: true } }>;

export class ExportDelivery {
  constructor(
    private readonly database: Pick<PrismaClient, "exportJob">,
    private readonly access: Pick<ProjectAccessPolicy, "require">,
    private readonly storage: Pick<FileStorage, "head" | "createDownloadUrl">,
  ) {}

  async readableJob(userId: string, exportId: string, projectId?: string): Promise<ReadableExport> {
    if (projectId !== undefined) await this.access.require(userId, projectId);
    const exportJob = await this.database.exportJob.findUnique({
      where: { id: exportId, ...(projectId === undefined ? {} : { projectId }) },
      omit: { lookbookSnapshot: true },
    });
    if (!exportJob) {
      throw new NotFoundException({
        code: "EXPORT_NOT_FOUND",
        message: "导出任务不存在",
      });
    }
    if (projectId === undefined) await this.access.require(userId, exportJob.projectId);

    if (
      exportJob.status === ExportStatus.SUCCEEDED &&
      exportJob.expiresAt &&
      exportJob.expiresAt.getTime() <= Date.now()
    ) {
      await this.database.exportJob.updateMany({
        where: { id: exportJob.id, status: ExportStatus.SUCCEEDED, expiresAt: exportJob.expiresAt, objectKey: exportJob.objectKey },
        data: { status: ExportStatus.EXPIRED },
      });
      return { ...exportJob, status: ExportStatus.EXPIRED };
    }

    return deliveryRecord(exportJob);
  }

  /** Stable app URLs recheck project ownership on every click; object-storage URLs live at most a minute. */
  async download(userId: string, exportId: string, options: { projectId?: string; attachment?: boolean } = {}) {
    const exportJob = await this.readableJob(userId, exportId, options.projectId);
    if (exportJob.status === ExportStatus.EXPIRED && exportJob.errorCode === FILE_UNAVAILABLE.code) {
      throw missingExportFile();
    }
    if (
      exportJob.status === ExportStatus.EXPIRED ||
      (exportJob.expiresAt && exportJob.expiresAt.getTime() <= Date.now())
    ) {
      throw new GoneException({
        code: "EXPORT_EXPIRED",
        message: "导出文件已过期，请重新生成",
      });
    }
    if (
      exportJob.status !== ExportStatus.SUCCEEDED ||
      !exportJob.objectKey ||
      !exportJob.fileName ||
      !exportJob.expiresAt
    ) {
      throw new ConflictException({
        code: "EXPORT_NOT_READY",
        message: "导出文件尚未就绪，请等待导出完成",
      });
    }
    let fileUnavailable: boolean;
    try {
      const head = await this.storage.head(exportJob.objectKey);
      if (head.contentLength < 0) throw storageUnavailable();
      fileUnavailable = head.contentLength === 0 ||
        (exportJob.sizeBytes !== null && head.contentLength !== exportJob.sizeBytes);
    } catch (error) {
      if (!isObjectNotFoundError(error)) throw storageUnavailable();
      fileUnavailable = true;
    }
    // Storage may take seconds to answer. Recheck access before mutating the receipt or issuing a signed URL.
    await this.access.require(userId, exportJob.projectId);
    if (fileUnavailable) {
      const marked = await this.database.exportJob.updateMany({
        where: { id: exportJob.id, projectId: exportJob.projectId, status: ExportStatus.SUCCEEDED,
          objectKey: exportJob.objectKey, expiresAt: exportJob.expiresAt },
        data: { status: ExportStatus.EXPIRED, errorCode: FILE_UNAVAILABLE.code, errorMessage: FILE_UNAVAILABLE.message },
      });
      if (!marked.count) {
        const current = await this.readableJob(userId, exportId, options.projectId);
        if (current.status !== ExportStatus.EXPIRED || current.errorCode !== FILE_UNAVAILABLE.code) throw storageUnavailable();
      }
      throw missingExportFile();
    }
    const remainingSeconds = Math.floor((exportJob.expiresAt.getTime() - Date.now()) / 1_000);
    if (remainingSeconds <= 0) throw new GoneException({ code: "EXPORT_EXPIRED", message: "导出文件已过期，请重新生成" });
    try {
      const url = await this.storage.createDownloadUrl(exportJob.objectKey, Math.min(DOWNLOAD_SIGNATURE_SECONDS, remainingSeconds),
        options.attachment === false ? undefined : exportJob.fileName);
      return { url, fileName: exportJob.fileName };
    } catch { throw storageUnavailable(); }
  }
}

export function deliveryRecord<T extends { status: ExportStatus; expiresAt: Date | null; fileName: string | null; objectKey: string | null }>(row: T) {
  if (row.status !== ExportStatus.SUCCEEDED) return row;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return { ...row, status: ExportStatus.EXPIRED };
  if (!row.expiresAt || !row.fileName || !row.objectKey) {
    return { ...row, status: ExportStatus.EXPIRED, errorCode: FILE_UNAVAILABLE.code, errorMessage: FILE_UNAVAILABLE.message };
  }
  return row;
}

function missingExportFile(): GoneException {
  return new GoneException(FILE_UNAVAILABLE);
}

function storageUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({ code: "EXPORT_STORAGE_UNAVAILABLE", message: "导出文件暂时无法读取，请重试下载" });
}
