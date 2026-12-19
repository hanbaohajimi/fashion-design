import { describe, expect, it, vi } from "vitest";
import { AssetLibraryService } from "./asset-library.service";

function setup(domain: "asset" | "file" | "runway") {
  const row = {
    domain,
    resource_id: "id",
    status: "ready",
    object_key: domain === "asset" ? "s3://private/original" : "private/original",
    size_bytes: domain === "asset" ? null : 1234n,
    expires_at: null,
    title: "作品",
    mime_type: null,
  };
  const db = { $queryRaw: vi.fn().mockResolvedValue([row]) };
  const storage = {
    head: vi.fn().mockResolvedValue({ contentLength: 1234, contentType: "image/png" }),
    createDownloadUrl: vi.fn().mockResolvedValue("https://storage.example/signed"),
  };
  const service = new AssetLibraryService(db as never, {} as never, storage as never);
  return { db, storage, service, row };
}

describe("资产库预览与原件下载", () => {
  it.each(["file", "runway"] as const)("%s 检查字节数，原件修复后可再次下载", async domain => {
    const { service, storage } = setup(domain);
    for (const contentLength of [-1, 0, 1200, 1300]) {
      storage.head.mockResolvedValueOnce({ contentLength });
      await expect(service.file("user", domain, "id", true)).rejects.toMatchObject({ status: 503 });
    }
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
    await expect(service.file("user", domain, "id", true)).resolves.toMatchObject({ fileName: "作品" });
    expect(storage.createDownloadUrl).toHaveBeenCalledExactlyOnceWith("private/original", 60, "作品");
  });

  it.each(["asset", "file", "runway"] as const)("%s 在存储读取期间失去访问权或更换原件时不签名", async domain => {
    const { db, service, storage, row } = setup(domain);
    for (const current of [[], [{ ...row, object_key: "private/replaced" }]]) {
      db.$queryRaw.mockResolvedValue([row]);
      storage.head.mockImplementationOnce(async () => {
        db.$queryRaw.mockResolvedValue(current);
        return { contentLength: 1234, contentType: "image/png" };
      });
      await expect(service.file("user", domain, "id", false)).rejects.toMatchObject({ status: 404 });
    }
    expect(storage.createDownloadUrl).not.toHaveBeenCalled();
  });

  it("生成图没有大小记录时仍可预览，签名失败可重试", async () => {
    const { storage, service } = setup("asset");
    storage.createDownloadUrl.mockRejectedValueOnce(new Error("Signing unavailable"));
    await expect(service.file("user", "asset", "id", false)).rejects.toMatchObject({ status: 503 });
    await expect(service.file("user", "asset", "id", false)).resolves.toEqual({
      url: "https://storage.example/signed", fileName: "作品-id.png",
    });
    expect(storage.createDownloadUrl).toHaveBeenLastCalledWith("private/original", 60, undefined);
  });
});
