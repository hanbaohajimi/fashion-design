import { FileStatus, Prisma } from "@fashion/db";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SignUploadInput } from "./files.schemas";
import { detectImageMime, detectVideoMime, FilesService } from "./files.service";
import { BullThumbnailJobs } from "./thumbnail-queue.service";

const input: SignUploadInput = {
  mimeType: "image/png",
  name: "look.png",
  projectId: "project-a",
  sha256: "a".repeat(64),
  size: 1024,
};

function fileRecord(overrides: Record<string, unknown> = {}) {
  return {
    completedAt: null,
    createdAt: new Date("2026-01-01"),
    errorMessage: null,
    height: null,
    id: "file-1",
    mimeType: "image/png",
    objectKey: "originals/user-a/file-1/source",
    originalName: "look.png",
    ownerId: "user-a",
    sha256: "a".repeat(64),
    sizeBytes: 1024,
    status: FileStatus.PENDING,
    thumbnail1024Key: null,
    thumbnail256Key: null,
    updatedAt: new Date("2026-01-01"),
    width: null,
    ...overrides,
  };
}

describe("FilesService", () => {
  it("HEIF 检查实际 ftyp 兼容品牌，排除 AVIF、MP4 和后续 box 的伪品牌", () => {
    const ftyp = (major: string, compatible: string[], tail = "") => {
      const fields = Buffer.from("ftyp" + major + "\0\0\0\0" + compatible.join("") + tail, "latin1");
      const size = Buffer.alloc(4);
      size.writeUInt32BE(16 + 4 * compatible.length);
      return Buffer.concat([size, fields]);
    };
    const picture = ftyp("mif1", ["mif1", "miaf", "MiHB", "heic"]);
    expect(detectImageMime(picture, "image/heic")).toBe("image/heic");
    expect(detectImageMime(picture, "image/heif")).toBe("image/heif");
    expect(detectImageMime(ftyp("avif", ["mif1", "avif"]))).toBeNull();
    expect(detectImageMime(ftyp("mif1", ["mif1", "miaf", "avif"]), "image/heif")).toBeNull();
    expect(detectImageMime(ftyp("mp42", ["isom"]))).toBeNull();
    expect(detectImageMime(ftyp("mif1", ["mif1"], "heic"), "image/heic")).toBe("image/heif");
    expect(detectImageMime(picture.subarray(0, 24))).toBeNull();
  });
  it("视频内容签名与扩展名分开校验，不将图片或随机字节当作视频", () => {
    expect(detectVideoMime(Buffer.from("0000ftypisom0000"))).toBe("video/mp4");
    expect(detectVideoMime(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("0000webm0000")]))).toBe("video/webm");
    expect(detectVideoMime(Buffer.from("伪装成.mp4的文本文件"))).toBeNull();
    expect(detectVideoMime(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))).toBeNull();
  });
  const database = {
    fileAsset: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    project: {
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };
  const storage = {
    createDownloadUrl: vi.fn(),
    createUploadUrl: vi.fn(),
    delete: vi.fn(),
    head: vi.fn(),
    publicUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
    readPrefix: vi.fn(),
  };
  const jobs = { enqueue: vi.fn() };
  const service = new FilesService(database as never, storage, jobs);

  it("读取旧 Worker 已落库的失败记录时仅返回可公开的错误提示", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce(fileRecord({
      status: FileStatus.FAILED, completedAt: new Date(), errorMessage: "source: bad seek in originals/private-path/source",
    }));
    const file = await service.get("user-a", "file-1");
    expect(file.error).toBe("图片无法解码，请重新导出图片后上传。");
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    jobs.enqueue.mockReset();
    jobs.enqueue.mockResolvedValue(undefined);
    database.project.findUnique.mockResolvedValue({
      deletedAt: null,
      workspace: { ownerId: "user-a" },
    });
    storage.createUploadUrl.mockResolvedValue("https://upload.test/signed");
    storage.delete.mockResolvedValue(undefined);
    storage.head.mockResolvedValue({ contentLength: input.size, contentType: input.mimeType });
    database.fileAsset.updateMany.mockResolvedValue({ count: 1 });
    storage.readPrefix.mockResolvedValue(
      Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });

  it("为新图片创建记录并返回直传 URL", async () => {
    database.fileAsset.findUnique.mockResolvedValue(null);
    database.fileAsset.create.mockResolvedValue(fileRecord());

    const result = await service.signUpload("user-a", input);
    const checksumSha256 = Buffer.from(input.sha256, "hex").toString("base64");

    expect(result.deduplicated).toBe(false);
    expect(result.upload?.method).toBe("PUT");
    expect(result.upload?.headers).toEqual({
      "Content-Type": "image/png",
      "x-amz-checksum-sha256": checksumSha256,
    });
    expect(storage.createUploadUrl).toHaveBeenCalledWith(
      "originals/user-a/file-1/source",
      "image/png",
      1024,
      checksumSha256,
    );
    expect(database.fileAsset.create).toHaveBeenCalledOnce();
    expect(storage.head).not.toHaveBeenCalled();
  });

  it("SHA256 命中 READY 文件时不创建记录也不重新上传", async () => {
    database.fileAsset.findUnique.mockResolvedValue(
      fileRecord({
        status: FileStatus.READY,
        thumbnail1024Key: "thumbs/file-1/1024.webp",
      }),
    );

    const result = await service.signUpload("user-a", input);

    expect(result.deduplicated).toBe(true);
    expect(result.upload).toBeNull();
    expect(result.file.thumbnail1024Url).toBe(
      "/api/files/file-1/thumbnail/1024",
    );
    expect(database.fileAsset.create).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
    expect(storage.head).toHaveBeenCalledExactlyOnceWith("originals/user-a/file-1/source");
    expect(storage.readPrefix).not.toHaveBeenCalled();
  });

  it.each([
    ["原件丢失", null],
    ["原件被截短", { contentLength: 7, contentType: "image/png" }],
    ["只返回了截短长度", { contentLength: 7, contentType: undefined }],
    ["类型不符", { contentLength: input.size, contentType: "image/jpeg" }],
    ["存储摘要不符", { contentLength: input.size, contentType: "image/png", checksumSha256: "another" }],
  ])("READY %s 时允许按相同摘要修复，不改动历史缩略图或重新派发", async (_case, head) => {
    const ready = fileRecord({ status: FileStatus.READY, width: 40, height: 60, thumbnail256Key: "thumb/verified" });
    database.fileAsset.findUnique.mockResolvedValue(ready);
    if (head) storage.head.mockResolvedValueOnce(head);
    else storage.head.mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
    const signed = await service.signUpload("user-a", input);
    expect(signed).toMatchObject({ deduplicated: true, file: { id: ready.id, status: "READY", width: 40, height: 60,
      thumbnail256Url: "/api/files/file-1/thumbnail/256" }, upload: { method: "PUT" } });
    expect(storage.createUploadUrl).toHaveBeenCalledWith(ready.objectKey, input.mimeType, input.size, Buffer.from(input.sha256, "hex").toString("base64"));
    await expect(service.complete("user-a", ready.id)).resolves.toMatchObject({ id: ready.id, status: "READY" });
    expect(storage.head).toHaveBeenCalledTimes(2);
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("READY 的确认回执检查原件，未修复时保留该文件及既有引用", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord({ status: FileStatus.READY }));
    storage.head.mockRejectedValueOnce({ name: "NoSuchKey" }).mockResolvedValueOnce({ contentLength: 1, contentType: "image/png" });
    await expect(service.complete("user-a", "file-1")).rejects.toMatchObject({ response: { code: "UPLOAD_NOT_FOUND" } });
    await expect(service.complete("user-a", "file-1")).rejects.toMatchObject({ response: { code: "UPLOAD_MISMATCH" } });
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("READY 的存储检查失败或返回不完整信息时可重试，不覆盖私有原件", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord({ status: FileStatus.READY }));
    storage.head.mockRejectedValueOnce(new Error("storage timeout")).mockResolvedValueOnce({ contentLength: -1, contentType: undefined });
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(service.signUpload("user-a", input)).rejects.toMatchObject({ status: 503, response: { code: "UPLOAD_STORAGE_UNAVAILABLE" } });
    }
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("PENDING 已收到准确字节时，重新签名只核验前缀并受理缩略图处理", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce(fileRecord({ updatedAt: new Date() }))
      .mockResolvedValueOnce(fileRecord({ status: FileStatus.PROCESSING }));
    storage.head.mockResolvedValue({ contentLength: input.size, contentType: input.mimeType, checksumSha256: Buffer.from(input.sha256, "hex").toString("base64") });
    const result = await service.signUpload("user-a", input);
    expect(result).toMatchObject({ deduplicated: true, upload: null, file: { id: "file-1", status: "PROCESSING" } });
    expect(storage.createUploadUrl).not.toHaveBeenCalled();
    expect(storage.head).toHaveBeenCalledOnce();
    expect(storage.readPrefix).toHaveBeenCalledOnce();
    expect(jobs.enqueue).toHaveBeenCalledOnce();
  });

  it("两个项目同时签名尚未上传的同一文件可取得同键直传，未记录对象摘要时仍要求 PUT", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord({ updatedAt: new Date() }));
    storage.head.mockRejectedValueOnce({ name: "NotFound" });
    const signed = await Promise.all(["project-a", "project-b"].map(projectId => service.signUpload("user-a", { ...input, projectId })));
    expect(signed.map(item => [item.file.id, item.file.status, item.upload?.method])).toEqual([
      ["file-1", "PENDING", "PUT"], ["file-1", "PENDING", "PUT"],
    ]);
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("并发创建命中唯一约束时返回已存在的去重文件", async () => {
    database.fileAsset.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(fileRecord({ status: FileStatus.READY }));
    database.fileAsset.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("unique conflict", {
        clientVersion: "7.9.0",
        code: "P2002",
      }),
    );

    const result = await service.signUpload("user-a", input);

    expect(result.deduplicated).toBe(true);
    expect(result.upload).toBeNull();
  });

  it("FAILED 文件重新签名时用版本 CAS 重置上传状态", async () => {
    const failed = fileRecord({
      completedAt: new Date("2026-01-02"),
      errorMessage: "旧任务失败",
      height: 100,
      status: FileStatus.FAILED,
      thumbnail1024Key: "old/1024.webp",
      thumbnail256Key: "old/256.webp",
      width: 200,
    });
    const pending = fileRecord({
      updatedAt: new Date("2026-01-03"),
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(pending);

    const result = await service.signUpload("user-a", input);

    expect(database.fileAsset.updateMany).toHaveBeenCalledWith({
      where: {
        id: "file-1",
        ownerId: "user-a",
        status: FileStatus.FAILED,
        updatedAt: failed.updatedAt,
      },
      data: {
        completedAt: null,
        errorMessage: null,
        height: null,
        status: FileStatus.PENDING,
        thumbnail1024Key: null,
        thumbnail256Key: null,
        width: null,
      },
    });
    expect(result.file.status).toBe(FileStatus.PENDING);
    expect(result.upload).not.toBeNull();
    expect(storage.delete).toHaveBeenCalledWith("old/1024.webp");
    expect(storage.delete).toHaveBeenCalledWith("old/256.webp");
  });

  it("FAILED 重置 CAS 失配时不删除仍可能被其他请求引用的缩略图", async () => {
    const failed = fileRecord({
      completedAt: new Date("2026-01-02"),
      status: FileStatus.FAILED,
      thumbnail1024Key: "old/1024.webp",
      thumbnail256Key: "old/256.webp",
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(fileRecord({ status: FileStatus.READY }));
    database.fileAsset.updateMany.mockResolvedValueOnce({ count: 0 });

    const result = await service.signUpload("user-a", input);

    expect(result.file.status).toBe(FileStatus.READY);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("FAILED 重置 CAS 后仍为 FAILED 时不签发无法完成的上传 URL", async () => {
    const failed = fileRecord({
      completedAt: new Date("2026-01-02"),
      status: FileStatus.FAILED,
      thumbnail256Key: "old/256.webp",
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(
        fileRecord({
          ...failed,
          errorMessage: "并发任务更新了失败详情",
          updatedAt: new Date("2026-01-04"),
        }),
      );
    database.fileAsset.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.signUpload("user-a", input)).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(storage.createUploadUrl).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("用户 A 不能向用户 B 的项目签名上传", async () => {
    database.project.findUnique.mockResolvedValue({
      deletedAt: null,
      workspace: { ownerId: "user-b" },
    });

    await expect(service.signUpload("user-a", input)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("完成直传后入队，PROCESSING 重试会对账补投且不重复校验原图", async () => {
    const pending = fileRecord();
    const processing = fileRecord({
      completedAt: new Date("2026-01-02"),
      status: FileStatus.PROCESSING,
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    storage.head.mockResolvedValue({
      contentLength: 1024,
      contentType: "image/png",
    });

    const result = await service.complete("user-a", "file-1");

    expect(result.status).toBe(FileStatus.PROCESSING);
    expect(jobs.enqueue).toHaveBeenCalledOnce();

    await service.complete("user-a", "file-1");
    expect(jobs.enqueue).toHaveBeenCalledTimes(2);
    expect(storage.head).toHaveBeenCalledOnce();
    expect(storage.readPrefix).toHaveBeenCalledOnce();
  });

  it("并发完成请求认领失败后会对账已进入 PROCESSING 的任务", async () => {
    const processing = fileRecord({
      completedAt: new Date("2026-01-02"),
      status: FileStatus.PROCESSING,
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(fileRecord())
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    database.fileAsset.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValue({ count: 1 });
    storage.head.mockResolvedValue({
      contentLength: 1024,
      contentType: "image/png",
    });

    const result = await service.complete("user-a", "file-1");

    expect(result.status).toBe(FileStatus.PROCESSING);
    expect(jobs.enqueue).toHaveBeenCalledOnce();
  });

  it("拒绝与签名请求大小不一致的已上传对象", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord());
    storage.head.mockResolvedValue({
      contentLength: 8,
      contentType: "image/png",
    });

    await expect(service.complete("user-a", "file-1")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("拒绝对象存储返回的 SHA256 与签名请求不一致", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord());
    storage.head.mockResolvedValue({
      checksumSha256: Buffer.from("b".repeat(64), "hex").toString("base64"),
      contentLength: 1024,
      contentType: "image/png",
    });

    await expect(service.complete("user-a", "file-1")).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.readPrefix).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("对象存储暂时不可用时返回 503 而不是误报未上传", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord());
    storage.head.mockRejectedValue(new Error("socket timeout"));

    const failure = await service
      .complete("user-a", "file-1")
      .catch((error) => error);

    expect(failure).toBeInstanceOf(ServiceUnavailableException);
    expect(failure.getResponse()).toMatchObject({
      code: "UPLOAD_STORAGE_UNAVAILABLE",
    });
  });

  it("对象存储明确返回 404 时仍提示原图未上传", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord());
    storage.head.mockRejectedValue({
      name: "NotFound",
      $metadata: { httpStatusCode: 404 },
    });

    const failure = await service
      .complete("user-a", "file-1")
      .catch((error) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect(failure.getResponse()).toMatchObject({ code: "UPLOAD_NOT_FOUND" });
  });

  it("拒绝伪装图片并保留失败对象供锁内清理，避免删除新重试", async () => {
    database.fileAsset.findUnique.mockResolvedValue(fileRecord());
    storage.head.mockResolvedValue({
      contentLength: 1024,
      contentType: "image/png",
    });
    storage.readPrefix.mockResolvedValue(new TextEncoder().encode("%PDF-1.7"));

    const failure = await service
      .complete("user-a", "file-1")
      .catch((error) => error);

    expect(failure).toBeInstanceOf(BadRequestException);
    expect(failure.getResponse()).toMatchObject({
      code: "INVALID_IMAGE_CONTENT",
    });
    expect(storage.delete).not.toHaveBeenCalled();
    expect(database.fileAsset.updateMany).toHaveBeenCalledWith({
      where: {
        id: "file-1",
        ownerId: "user-a",
        status: FileStatus.PENDING,
        updatedAt: new Date("2026-01-01"),
      },
      data: {
        errorMessage: "文件内容不是有效图片或与声明类型不一致",
        status: FileStatus.FAILED,
      },
    });
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("INVALID 检查失去版本 CAS 时不删除新上传对象", async () => {
    database.fileAsset.findUnique
      .mockResolvedValueOnce(fileRecord())
      .mockResolvedValueOnce(fileRecord({ updatedAt: new Date("2026-01-02") }));
    database.fileAsset.updateMany.mockResolvedValue({ count: 0 });
    storage.head.mockResolvedValue({
      contentLength: 1024,
      contentType: "image/png",
    });
    storage.readPrefix.mockResolvedValue(new TextEncoder().encode("%PDF-1.7"));

    await expect(service.complete("user-a", "file-1")).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(storage.delete).not.toHaveBeenCalled();
    expect(jobs.enqueue).not.toHaveBeenCalled();
  });

  it("入队响应不确定时保持 PROCESSING 并允许 complete 重试补投", async () => {
    const pending = fileRecord();
    const processing = fileRecord({
      completedAt: new Date("2026-01-02"),
      errorMessage: "缩略图任务入队状态未知，请重试完成请求",
      status: FileStatus.PROCESSING,
    });
    database.fileAsset.findUnique
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(processing)
      .mockResolvedValueOnce(processing);
    storage.head.mockResolvedValue({
      contentLength: 1024,
      contentType: "image/png",
    });
    jobs.enqueue.mockRejectedValueOnce(new Error("redis response lost"));

    await expect(service.complete("user-a", "file-1")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    const uncertainWrite =
      database.fileAsset.updateMany.mock.calls[
        database.fileAsset.updateMany.mock.calls.length - 1
      ]?.[0];
    expect(uncertainWrite).toMatchObject({
      where: {
        id: "file-1",
        ownerId: "user-a",
        status: FileStatus.PROCESSING,
      },
      data: {
        errorMessage: "缩略图任务入队状态未知，请重试完成请求",
      },
    });
    expect(uncertainWrite?.data).not.toHaveProperty("status");

    const retried = await service.complete("user-a", "file-1");

    expect(retried.status).toBe(FileStatus.PROCESSING);
    expect(jobs.enqueue).toHaveBeenCalledTimes(2);
    expect(
      database.fileAsset.updateMany.mock.calls.some(
        ([argument]) => argument.data?.status === FileStatus.FAILED,
      ),
    ).toBe(false);
  });

  it.each([undefined, "256", "1024"] as const)("内联读取后复核对应的原图或缩略图 %s", async size => {
    const ready = fileRecord({ status: FileStatus.READY, thumbnail256Key: "small", thumbnail1024Key: "large" });
    const field = size ? `thumbnail${size}Key` as const : "objectKey";
    database.fileAsset.findUnique.mockResolvedValue(ready);
    const image = Buffer.from("picture");
    storage.head.mockResolvedValue({ contentLength: image.length, contentType: "image/png" });
    storage.readPrefix.mockResolvedValue(image);
    await expect(service.inlineImage("user-a", ready.id, size)).resolves.toMatchObject({ body: image });
    expect(storage.readPrefix).toHaveBeenCalledWith(ready[field], image.length);
    storage.readPrefix.mockImplementationOnce(async () => {
      database.fileAsset.findUnique.mockResolvedValue({ ...ready, [field]: "replaced" });
      return image;
    });
    await expect(service.inlineImage("user-a", ready.id, size)).rejects.toMatchObject({ status: 409 });
  });

  it("读取原图期间失去项目引用时不返回已读取的图片", async () => {
    const ready = fileRecord({ ownerId: "other", status: FileStatus.READY });
    database.fileAsset.findUnique.mockResolvedValue(ready);
    database.project.findFirst.mockResolvedValueOnce({ id: "project-a" });
    storage.readPrefix.mockResolvedValueOnce(Buffer.alloc(input.size));
    await expect(service.inlineImage("user-a", ready.id)).rejects.toMatchObject({ status: 403 });
    expect(storage.readPrefix).toHaveBeenCalledOnce();
  });

  it("失败上传的旧缩略图不会出现在记录里，也不能再签名或读取", async () => {
    const failed = fileRecord({ status: FileStatus.FAILED, thumbnail256Key: "old/small", thumbnail1024Key: "old/large" });
    database.fileAsset.findUnique.mockResolvedValue(failed);
    await expect(service.get("user-a", failed.id)).resolves.toMatchObject({ thumbnail256Url: null, thumbnail1024Url: null });
    await expect(service.thumbnailUrl("user-a", failed.id, "256")).rejects.toMatchObject({ status: 404 });
    await expect(service.inlineImage("user-a", failed.id, "1024")).rejects.toMatchObject({ status: 404 });
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    expect(storage.head).not.toHaveBeenCalled();
  });

  it("下载签名临时失败时可重试，保留原图和缩略图各自的有效期", async () => {
    const ready = fileRecord({ status: FileStatus.READY, thumbnail256Key: "small" });
    database.fileAsset.findUnique.mockResolvedValue(ready);
    storage.createDownloadUrl.mockRejectedValueOnce(new Error("storage unavailable")).mockResolvedValue("signed");
    await expect(service.displayContent("user-a", ready.id)).rejects.toMatchObject({ status: 503 });
    await expect(service.contentUrl("user-a", ready.id)).resolves.toBe("signed");
    expect(storage.createDownloadUrl).toHaveBeenLastCalledWith(ready.objectKey, 300);
    await expect(service.thumbnailUrl("user-a", ready.id, "256")).resolves.toBe("signed");
    expect(storage.createDownloadUrl).toHaveBeenLastCalledWith("small", 60);
  });

  it("用户 A 不能读取用户 B 的文件", async () => {
    database.fileAsset.findUnique.mockResolvedValue(
      fileRecord({ ownerId: "user-b" }),
    );

    await expect(service.get("user-a", "file-1")).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe("BullThumbnailJobs", () => {
  const epoch = new Date("2026-01-02T03:04:05.000Z");
  const jobId = `thumbnail-file-1-${epoch.getTime()}`;
  function fixture() {
    const queue = { getJob: vi.fn(), add: vi.fn() };
    const jobs = new BullThumbnailJobs();
    Object.assign(jobs, { queue });
    return { jobs, queue };
  }

  it.each(["failed", "completed"])("终态 %s 保留回执以便恢复数据库，不重置执行次数", async state => {
    const { jobs, queue } = fixture();
    queue.getJob.mockResolvedValueOnce({ getState: async () => state, failedReason: "无法解码" });
    const result = await jobs.enqueue("file-1", epoch);
    expect(result?.failure).toBe(state === "failed" ? "无法解码" : "缩略图任务已结束但文件尚未就绪，请重新上传");
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("正在等待或执行的同世代任务不重复添加", async () => {
    const { jobs, queue } = fixture();
    queue.getJob.mockResolvedValueOnce({ getState: async () => "delayed" });
    await jobs.enqueue("file-1", epoch);
    expect(queue.getJob).toHaveBeenCalledExactlyOnceWith(jobId);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("新一代忽略旧 fileId 的失败任务，按完成时间生成唯一任务编号", async () => {
    const { jobs, queue } = fixture();
    queue.getJob.mockResolvedValueOnce(null).mockResolvedValueOnce({ data: {}, timestamp: epoch.getTime() - 1, getState: async () => "failed" });
    await jobs.enqueue("file-1", epoch);
    expect(queue.add).toHaveBeenCalledExactlyOnceWith("generate", { fileId: "file-1", completedAt: epoch.toISOString() },
      expect.objectContaining({ attempts: 5, jobId }));
  });

  it("仍在执行的旧版同世代任务沿用原任务", async () => {
    const { jobs, queue } = fixture();
    queue.getJob.mockResolvedValueOnce(null).mockResolvedValueOnce({ data: { fileId: "file-1" }, timestamp: epoch.getTime(), getState: async () => "active" });
    await jobs.enqueue("file-1", epoch);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("queue.add 回执丢失时按相同世代核对，保留已经受理的请求", async () => {
    const { jobs, queue } = fixture();
    queue.getJob.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValueOnce({ id: jobId });
    queue.add.mockRejectedValueOnce(new Error("redis response lost"));
    await expect(jobs.enqueue("file-1", epoch)).resolves.toBeUndefined();
    expect(queue.getJob).toHaveBeenLastCalledWith(jobId);
  });
});
