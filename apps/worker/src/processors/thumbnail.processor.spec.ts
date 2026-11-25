import { FileStatus } from "@fashion/db";
import { THUMBNAIL_FAILURE } from "@fashion/shared";
import { UnrecoverableError } from "bullmq";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { bindLegacyThumbnailJob, createThumbnailProcessor, markThumbnailFailed } from "./thumbnail.processor";

let source: Buffer;
const completedAt = new Date("2026-01-02T03:04:05.000Z");

beforeAll(async () => {
  source = await sharp({
    create: {
      background: { alpha: 1, b: 30, g: 20, r: 10 },
      channels: 4,
      height: 80,
      width: 120,
    },
  })
    .png()
    .toBuffer();
});

function record(id = "file-1") {
  return {
    completedAt,
    createdAt: new Date(),
    errorMessage: null,
    height: null,
    id,
    mimeType: "image/png",
    objectKey: `originals/user-a/${id}/source`,
    originalName: "sample.png",
    ownerId: "user-a",
    sha256: "a".repeat(64),
    sizeBytes: source.length,
    status: FileStatus.PROCESSING,
    thumbnail1024Key: null,
    thumbnail256Key: null,
    updatedAt: new Date(),
    width: null,
  };
}

describe("thumbnail processor", () => {
  const database = {
    fileAsset: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const storage = {
    delete: vi.fn(),
    get: vi.fn(),
    put: vi.fn(),
  };
  const processThumbnail = createThumbnailProcessor({
    database: database as never,
    storage,
  });

  beforeEach(() => {
    database.fileAsset.findUnique.mockReset();
    database.fileAsset.updateMany.mockReset();
    storage.delete.mockReset();
    storage.get.mockReset();
    storage.put.mockReset();
    database.fileAsset.findUnique.mockResolvedValue(record());
    database.fileAsset.updateMany.mockResolvedValue({ count: 1 });
    storage.delete.mockResolvedValue(undefined);
    storage.get.mockResolvedValue(source);
    storage.put.mockResolvedValue(undefined);
  });

  it("生成 256/1024 WebP 且原图不被覆盖", async () => {
    await processThumbnail("file-1");

    expect(storage.get).toHaveBeenCalledWith("originals/user-a/file-1/source");
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.put.mock.calls.map((call) => call[0])).toEqual([
      expect.stringMatching(new RegExp(`^thumbnails/user-a/file-1/${completedAt.getTime()}/[a-f0-9-]+/256\\.webp$`)),
      expect.stringMatching(new RegExp(`^thumbnails/user-a/file-1/${completedAt.getTime()}/[a-f0-9-]+/1024\\.webp$`)),
    ]);
    expect(
      storage.put.mock.calls.every((call) => call[2] === "image/webp"),
    ).toBe(true);
    expect(database.fileAsset.updateMany).toHaveBeenLastCalledWith({
      where: {
        completedAt,
        id: "file-1",
        status: {
          in: [FileStatus.PROCESSING, FileStatus.FAILED],
        },
      },
      data: {
        errorMessage: null,
        height: 80,
        status: FileStatus.READY,
        thumbnail1024Key: storage.put.mock.calls[1]?.[0],
        thumbnail256Key: storage.put.mock.calls[0]?.[0],
        width: 120,
      },
    });
  });

  it("READY 去重任务不会重新下载或生成缩略图", async () => {
    database.fileAsset.findUnique.mockResolvedValue(record("file-ready"));
    database.fileAsset.findUnique.mockResolvedValueOnce({
      ...record("file-ready"),
      status: FileStatus.READY,
    });

    await processThumbnail("file-ready");

    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("真实 HEVC 小样按容器方向生成两档 WebP，保留四色位置和半透明区域", async () => {
    const original = await readFile(resolve(__dirname, "../../../../tests/fixtures/upload/color-panel-mif1.heic"));
    const heic = { ...record(), mimeType: "image/heic", sizeBytes: original.length };
    database.fileAsset.findUnique.mockResolvedValue(heic);
    storage.get.mockResolvedValue(original);
    await processThumbnail(heic.id, completedAt.toISOString());
    expect(storage.get).toHaveBeenCalledOnce();
    expect(database.fileAsset.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ status: FileStatus.READY, width: 160, height: 320 }),
    }));
    expect(storage.put).toHaveBeenCalledTimes(2);
    for (const [index, height] of [256, 320].entries()) {
      const output: Buffer = storage.put.mock.calls[index]?.[1];
      expect(await sharp(output).metadata()).toMatchObject({ format: "webp", width: height / 2, height, hasAlpha: true });
      const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      for (const [x, y, expected] of [
        [0.25, 0.25, [30, 45, 210, 255]], [0.75, 0.25, [200, 35, 35, 255]],
        [0.25, 0.75, [230, 210, 30, 255]], [0.75, 0.75, [30, 170, 45, 128]],
      ] as const) {
        const offset = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * 4;
        expect(Math.max(...expected.map((value, channel) => Math.abs(data.readUInt8(offset + channel) - value)))).toBeLessThanOrEqual(8);
      }
    }
  });

  it("新图就绪后异步入队视觉摘要，队列失败不撤销已就绪文件", async () => {
    const visualSummaryJobs = { enqueue: vi.fn().mockRejectedValue(new Error("queue unavailable")) };
    const process = createThumbnailProcessor({ database: database as never, storage, visualSummaryJobs });
    await expect(process("file-1")).resolves.toBeUndefined();
    expect(visualSummaryJobs.enqueue).toHaveBeenCalledWith({ kind: "file", id: "file-1" });
    expect(database.fileAsset.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: FileStatus.READY }),
    }));
  });

  it("READY 重投任务补齐在持久化后崩溃而缺失的视觉任务", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce({ ...record(), status: FileStatus.READY,
      thumbnail1024Key: "thumbnails/file-1/1024.webp" });
    const visualSummaryJobs = { enqueue: vi.fn().mockResolvedValue(undefined) };
    const process = createThumbnailProcessor({ database: database as never, storage, visualSummaryJobs });
    await process("file-1");
    expect(visualSummaryJobs.enqueue).toHaveBeenCalledWith({ kind: "file", id: "file-1" });
    expect(storage.get).not.toHaveBeenCalled();
  });

  it("PENDING 的陈旧任务不会下载或生成缩略图", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce({
      ...record("file-pending"),
      status: FileStatus.PENDING,
    });

    await processThumbnail("file-pending");

    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.put).not.toHaveBeenCalled();
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
  });

  it("直接执行接口仍可处理旧系统已标记失败的上传", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce({
      ...record("file-retry"),
      errorMessage: "temporary error",
      status: FileStatus.FAILED,
    });

    await processThumbnail("file-retry");

    expect(database.fileAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: FileStatus.READY }),
        where: expect.objectContaining({
          completedAt,
          status: {
            in: [FileStatus.PROCESSING, FileStatus.FAILED],
          },
        }),
      }),
    );
  });

  it("单次处理按原世代写入可读回执，私有原图路径仅保留在异常原因中", async () => {
    const failure = new Error("对象 originals/user-a/file-1/source 没有可读取的内容");
    storage.get.mockRejectedValueOnce(failure);

    const attempt = processThumbnail("file-1");
    await expect(attempt).rejects.toMatchObject({ message: THUMBNAIL_FAILURE.read, cause: failure });
    await expect(attempt).rejects.not.toBeInstanceOf(UnrecoverableError);

    expect(database.fileAsset.updateMany).toHaveBeenCalledWith({
      where: {
        completedAt,
        id: "file-1",
        status: {
          in: [FileStatus.PROCESSING, FileStatus.FAILED],
        },
      },
      data: {
        errorMessage: THUMBNAIL_FAILURE.read,
        status: FileStatus.FAILED,
      },
    });
  });

  it("部分缩略图写入失败时删除本世代所有可能已写入的对象", async () => {
    const failure = new Error("second thumbnail response lost");
    storage.put.mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);

    const attempt = processThumbnail("file-1");
    await expect(attempt).rejects.toMatchObject({ message: THUMBNAIL_FAILURE.write, cause: failure });
    await expect(attempt).rejects.not.toBeInstanceOf(UnrecoverableError);

    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.delete.mock.calls.map(([key]) => key)).toEqual(storage.put.mock.calls.map(([key]) => key));
  });

  it("原图像素超限时阻止自动重试，保留 Sharp 的限额错误", async () => {
    const oversized = Buffer.from(source);
    oversized.writeUInt32BE(12_000, 16);
    oversized.writeUInt32BE(10_000, 20);
    oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29);
    storage.get.mockResolvedValue(oversized);
    const attempt = processThumbnail("file-1", completedAt.toISOString());
    await expect(attempt).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(attempt).rejects.toMatchObject({
      message: THUMBNAIL_FAILURE.pixels, cause: expect.objectContaining({ message: expect.stringMatching(/exceeds pixel limit/i) }),
    });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it("HEIC 两种解码均失败时保留原始异常，只向队列交付可读提示", async () => {
    database.fileAsset.findUnique.mockResolvedValue({ ...record(), mimeType: "image/heic" });
    const original = await readFile(resolve(__dirname, "../../../../tests/fixtures/upload/color-panel-mif1.heic"));
    // A recognized HEIF container with the image payload missing exercises both decoders.
    storage.get.mockResolvedValue(original.subarray(0, original.readUInt32BE(0)));
    const attempt = processThumbnail("file-1", completedAt.toISOString());
    await expect(attempt).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(attempt).rejects.toMatchObject({
      message: THUMBNAIL_FAILURE.decode,
      cause: { errors: [expect.any(Error), expect.objectContaining({ message: expect.stringMatching(/HEIF|HEIC/i) })] },
    });
  });

  it("数据库完成写响应丢失时对账 READY 记录且不误删已引用缩略图", async () => {
    const current = record("file-committed");
    database.fileAsset.findUnique
      .mockResolvedValueOnce(current)
      .mockImplementationOnce(async () => ({
        ...current,
        status: FileStatus.READY,
        thumbnail1024Key: storage.put.mock.calls[1]?.[0],
        thumbnail256Key: storage.put.mock.calls[0]?.[0],
      }));
    database.fileAsset.updateMany.mockRejectedValueOnce(
      new Error("database response lost"),
    );

    await expect(processThumbnail("file-committed")).resolves.toBeUndefined();

    expect(storage.delete).not.toHaveBeenCalled();
    expect(database.fileAsset.updateMany).toHaveBeenCalledTimes(1);
  });

  it("旧世代完成时不会覆盖新上传，并抛错让 BullMQ 再次调度", async () => {
    const oldFile = record("file-race");
    const newCompletedAt = new Date("2026-01-03T03:04:05.000Z");
    database.fileAsset.findUnique
      .mockResolvedValueOnce(oldFile)
      .mockResolvedValueOnce({
        ...oldFile,
        completedAt: newCompletedAt,
        status: FileStatus.PROCESSING,
      });
    database.fileAsset.updateMany.mockResolvedValue({ count: 0 });

    await expect(processThumbnail("file-race")).rejects.toThrow(
      "缩略图任务处理世代已变化",
    );

    expect(
      database.fileAsset.updateMany.mock.calls.every(
        ([argument]) => argument.where.completedAt === completedAt,
      ),
    ).toBe(true);
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.delete.mock.calls.map(([key]) => key)).toEqual(storage.put.mock.calls.map(([key]) => key));
  });

  it("等待 Bull 自动重试时保持 PROCESSING，只有终止回执可结束相同世代", async () => {
    const data = { fileId: "file-1", completedAt: completedAt.toISOString() };
    const fault = new Error("temporary storage failure");
    storage.get.mockRejectedValueOnce(fault);
    const attempt = processThumbnail(data.fileId, data.completedAt);
    await expect(attempt).rejects.toMatchObject({ message: THUMBNAIL_FAILURE.read, cause: fault });
    const error = await attempt.catch((failure: Error) => failure);
    if (!(error instanceof Error)) throw new Error("测试原图应读取失败");
    await markThumbnailFailed(database as never, { data }, error);
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
    await markThumbnailFailed(database as never, { data, finishedOn: Date.now() }, error);
    expect(database.fileAsset.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: data.fileId, completedAt, status: "PROCESSING" },
      data: { status: "FAILED", errorMessage: THUMBNAIL_FAILURE.read },
    });
  });

  it("陈旧任务在读取原图前结束，新上传不会被旧版队列补写或重新激活", async () => {
    const prior = new Date(completedAt.getTime() - 1);
    const job = { data: { fileId: "file-1" }, timestamp: prior.getTime(), attemptsMade: 2, updateData: vi.fn() };
    await expect(bindLegacyThumbnailJob(database as never, job)).resolves.toBeUndefined();
    await processThumbnail(job.data.fileId, prior.toISOString());
    expect(job.updateData).not.toHaveBeenCalled();
    expect(storage.get).not.toHaveBeenCalled();
    expect(database.fileAsset.updateMany).not.toHaveBeenCalled();
  });

  it("重复执行遇到同世代已发布的另一对缩略图，只删除自己的临时版本", async () => {
    database.fileAsset.findUnique.mockResolvedValueOnce(record()).mockResolvedValueOnce({
      ...record(), status: FileStatus.READY, thumbnail256Key: "winner/small", thumbnail1024Key: "winner/large",
    });
    database.fileAsset.updateMany.mockResolvedValueOnce({ count: 0 });
    await processThumbnail("file-1", completedAt.toISOString());
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.delete.mock.calls.map(([key]) => key)).toEqual(storage.put.mock.calls.map(([key]) => key));
    expect(storage.delete).not.toHaveBeenCalledWith("winner/small");
    expect(database.fileAsset.updateMany).toHaveBeenCalledOnce();
  });

  it("连续处理 151 个上传且不保留输出 Buffer", async () => {
    for (let index = 0; index < 151; index += 1) {
      const current = record(`stress-${index}`);
      database.fileAsset.findUnique.mockResolvedValueOnce(current);
      await processThumbnail(current.id);
    }

    expect(storage.get).toHaveBeenCalledTimes(151);
    expect(storage.put).toHaveBeenCalledTimes(302);
    expect(database.fileAsset.updateMany).toHaveBeenCalledTimes(151);
  }, 30_000);
});
