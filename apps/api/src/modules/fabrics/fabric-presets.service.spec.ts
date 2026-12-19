import { Logger } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import { fabricPresets } from "./fabric-presets";
import { FabricPresetsService } from "./fabric-presets.service";

const ids = fabricPresets.map(preset => ({ id: `fabric-preset-${preset.slug}` }));

function fixture(existing: typeof ids = []) {
  const database = {
    fabric: { findMany: vi.fn().mockResolvedValue(existing), createMany: vi.fn() },
    fileAsset: { createMany: vi.fn() },
    user: { createMany: vi.fn() },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  const storage = { uploadBuffer: vi.fn().mockResolvedValue(undefined) };
  const service = new FabricPresetsService(database as unknown as ConstructorParameters<typeof FabricPresetsService>[0], storage);
  return { database, service, storage };
}

describe("内置面料登记", () => {
  it("上传原图和两种缩略图，再一次写入十条面料与就绪文件", async () => {
    const { database, service, storage } = fixture();
    await service.onModuleInit();

    expect(storage.uploadBuffer).toHaveBeenCalledTimes(30);
    expect(database.$transaction).toHaveBeenCalledOnce();
    expect(database.user.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ name: "Atelier 面料库" })],
    }));
    const files = database.fileAsset.createMany.mock.calls[0]?.[0];
    expect(files.skipDuplicates).toBe(true);
    expect(files.data).toHaveLength(10);
    expect(files.data[0]).toMatchObject({
      id: "fabric-preset-ivory-cotton-poplin-image",
      mimeType: "image/webp",
      status: "READY",
      width: 900,
      height: 1200,
    });
    const fabrics = database.fabric.createMany.mock.calls[0]?.[0];
    expect(fabrics.data.map((row: { id: string }) => ({ id: row.id }))).toEqual(ids);
    expect(fabrics.data[0]).toMatchObject({
      scope: "PRESET",
      mainFileId: files.data[0].id,
      details: {
        name: "象牙白棉府绸",
        provenance: { appearanceNotes: { source: "ai_visual" } },
      },
    });
    expect(fabrics.data[0].details).not.toHaveProperty("composition");
    expect(fabrics.skipDuplicates).toBe(true);
  });

  it("已有条目不重复上传或写入", async () => {
    const { database, service, storage } = fixture(ids);
    await service.onModuleInit();
    expect(storage.uploadBuffer).not.toHaveBeenCalled();
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it("上传失败时不登记条目，恢复后可重新登记", async () => {
    const { database, service, storage } = fixture(ids.slice(0, -1));
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    storage.uploadBuffer.mockRejectedValueOnce(new Error("存储暂不可用"));
    try {
      await service.onModuleInit();
      expect(database.$transaction).not.toHaveBeenCalled();
      await service.onModuleInit();
      expect(database.$transaction).toHaveBeenCalledOnce();
      expect(database.fabric.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ id: ids.at(-1)?.id })],
        skipDuplicates: true,
      });
    } finally {
      service.onModuleDestroy();
      warn.mockRestore();
    }
  });
});
