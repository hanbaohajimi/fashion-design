import { prisma } from "@fashion/db";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { createThumbnailProcessor } from "../../../../worker/src/processors/thumbnail.processor";
import { S3ThumbnailStorage } from "../../../../worker/src/storage";
import { DesignAssetsService } from "../design-assets/design-assets.service";
import { detectImageMime, FilesService } from "./files.service";
import { S3FileStorage } from "./storage.service";

it("实际 AV1 编码图片的兼容品牌不能作为 HEIC 或 HEIF 接收", async () => {
  const avif = await sharp({ create: { width: 12, height: 10, channels: 3, background: "#8C7153" } }).avif().toBuffer();
  expect((await sharp(avif).metadata()).compression).toBe("av1");
  expect(detectImageMime(avif, "image/heic")).toBeNull();
  expect(detectImageMime(avif, "image/heif")).toBeNull();
});

it.each(["image/heic", "image/heif"] as const)("真实 mif1/HEVC 可按 %s 上传，同账号用另一种声明复用已确认原件", async mimeType => {
  const user = await prisma.user.create({ data: { email: `heif-alias-${randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "HEIF", projects: { create: { name: "参考图片" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const project = user.ownedWorkspaces[0]?.projects[0];
  if (!project) throw new Error("缺少测试项目");
  const original = await readFile(resolve(__dirname, "../../../../../tests/fixtures/upload/color-panel-mif1.heic"));
  const storage = new S3FileStorage();
  const objects = new S3ThumbnailStorage();
  const service = new FilesService(prisma, storage, { enqueue: async () => undefined });
  const body = { projectId: project.id, name: `色板.${mimeType.slice(6)}`, mimeType,
    size: original.length, sha256: createHash("sha256").update(original).digest("hex") };
  const keys = new Set<string>();
  try {
    const signed = await service.signUpload(user.id, body);
    const file = await prisma.fileAsset.findUniqueOrThrow({ where: { id: signed.file.id } });
    keys.add(file.objectKey);
    if (!signed.upload) throw new Error("缺少 HEIF 原件签名");
    const response = await fetch(signed.upload.url, { method: "PUT", headers: signed.upload.headers, body: new Uint8Array(original) });
    expect(response.ok, await response.text()).toBe(true);
    expect((await service.complete(user.id, file.id)).status).toBe("PROCESSING");
    await createThumbnailProcessor({ database: prisma, storage: objects })(file.id);
    const ready = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    if (!ready.thumbnail256Key || !ready.thumbnail1024Key) throw new Error("真实 HEIF 未生成缩略图");
    keys.add(ready.thumbnail256Key); keys.add(ready.thumbnail1024Key);
    const alternate = mimeType === "image/heif" ? "image/heic" : "image/heif";
    expect(await service.signUpload(user.id, { ...body, mimeType: alternate })).toMatchObject({
      deduplicated: true, upload: null, file: { id: file.id, mimeType, status: "READY" },
    });
    expect(await objects.get(file.objectKey)).toEqual(original);
    expect((await sharp(await objects.get(ready.thumbnail256Key)).metadata()).format).toBe("webp");
  } finally {
    for (const key of keys) await storage.delete(key);
    await prisma.user.delete({ where: { id: user.id } });
  }
}, 30_000);

it("两个项目复用已落盘但未确认的图片，丢失和损坏的私有原图可在原位置恢复", async () => {
  const user = await prisma.user.create({ data: { email: `original-recovery-${randomUUID()}@example.invalid`,
    ownedWorkspaces: { create: { name: "上传测试", projects: { create: [{ name: "秋季设计" }, { name: "冬季设计" }] } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const [first, second] = user.ownedWorkspaces[0]?.projects ?? [];
  if (!first || !second) throw new Error("缺少两个测试项目");
  const storage = new S3FileStorage();
  const objects = new S3ThumbnailStorage();
  const jobs = { enqueue: vi.fn(async () => undefined) };
  const files = new FilesService(prisma, storage, jobs);
  const assets = new DesignAssetsService(prisma, storage);
  const bytes = await sharp({ create: { width: 39, height: 61, channels: 4, background: "#403C6680" } }).png().toBuffer();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const body = { name: "织物参考.png", mimeType: "image/png" as const, size: bytes.length, sha256 };
  const sign = (projectId: string) => files.signUpload(user.id, { ...body, projectId });
  const keys = new Set<string>();
  try {
    const [a, b] = await Promise.all([sign(first.id), sign(second.id)]);
    expect(a.file.id).toBe(b.file.id);
    expect(a.upload).toBeTruthy();
    expect(b.upload).toBeTruthy();
    const id = a.file.id;
    const initial = await prisma.fileAsset.findUniqueOrThrow({ where: { id } });
    keys.add(initial.objectKey);
    async function put(upload: typeof a.upload) {
      if (!upload) throw new Error("缺少原图直传签名");
      expect(upload.headers["x-amz-checksum-sha256"]).toBe(Buffer.from(sha256, "hex").toString("base64"));
      const response = await fetch(upload.url, { method: upload.method, headers: upload.headers, body: new Uint8Array(bytes) });
      expect(response.ok, await response.text()).toBe(true);
    }
    await put(a.upload);
    expect(initial.status).toBe("PENDING");
    // The browser lost the PUT acknowledgement. Both projects reselect their local copy.
    const resumed = await Promise.all([sign(first.id), sign(second.id)]);
    for (const r of resumed) expect(r).toMatchObject({ upload: null, file: { id, status: "PROCESSING" } });
    const verified = await prisma.fileAsset.findUniqueOrThrow({ where: { id } });
    expect(verified.completedAt).toBeTruthy();
    await createThumbnailProcessor({ database: prisma, storage: objects })(id);
    const ready = await prisma.fileAsset.findUniqueOrThrow({ where: { id } });
    if (!ready.thumbnail256Key || !ready.thumbnail1024Key) throw new Error("缩略图未生成");
    keys.add(ready.thumbnail256Key); keys.add(ready.thumbnail1024Key);
    const thumbnail = await objects.get(ready.thumbnail1024Key);
    const originalAsset = await assets.importFile(user.id, first.id, id);
    jobs.enqueue.mockClear();

    for (const damage of ["missing", "truncated", "checksum"] as const) {
      if (damage === "missing") await storage.delete(initial.objectKey);
      else {
        const replaced = damage === "checksum" ? Buffer.alloc(bytes.length, 0x21) : Buffer.from([0x21]);
        await storage.uploadBuffer(initial.objectKey, replaced, "image/png", createHash("sha256").update(replaced).digest("base64"));
      }
      if (damage === "missing") {
        await expect(assets.importFile(user.id, second.id, id)).rejects.toMatchObject({ status: 409, response: { code: "IMPORT_SOURCE_UNAVAILABLE" } });
        expect(await prisma.designAsset.count({ where: { projectId: second.id, sourceFileId: id } })).toBe(0);
      }
      const repairs = await Promise.all([sign(first.id), sign(second.id)]);
      for (const r of repairs) expect(r).toMatchObject({ deduplicated: true, file: { id, status: "READY" }, upload: { method: "PUT" } });
      expect(await objects.get(ready.thumbnail1024Key)).toEqual(thumbnail);
      await expect(files.complete(user.id, id)).rejects.toMatchObject({ status: 400 });
      await put(repairs[1]?.upload ?? null);
      await expect(files.complete(user.id, id)).resolves.toMatchObject({ id, status: "READY", width: 39, height: 61 });
      expect(await objects.get(initial.objectKey)).toEqual(bytes);
      expect(await prisma.fileAsset.findUnique({ where: { id } })).toEqual(ready);
      expect(await assets.importFile(user.id, first.id, id)).toEqual(originalAsset);
      expect((await sign(second.id)).upload).toBeNull();
    }
    const secondAsset = await assets.importFile(user.id, second.id, id);
    expect(secondAsset.id).not.toBe(originalAsset.id);
    expect(await prisma.designAsset.count({ where: { sourceFileId: id } })).toBe(2);
    expect(await prisma.fileAsset.count({ where: { ownerId: user.id, sha256 } })).toBe(1);
    expect(jobs.enqueue).not.toHaveBeenCalled();
  } finally {
    for (const key of keys) await storage.delete(key);
    await prisma.user.delete({ where: { id: user.id } });
  }
}, 30_000);
