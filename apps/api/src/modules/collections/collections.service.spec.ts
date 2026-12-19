import { DnaExtractionStatus } from "@fashion/db";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import type { DnaExtractor } from "./dna-extractor";
import { dnaDraftSchema, updateDnaSchema } from "./collections.schemas";
import { CollectionsService } from "./collections.service";

const extractedDna = {
  fabrics: ["欧根纱", "哑光皮革"],
  moodWords: ["克制", "未来感"],
  palette: [
    { hex: "#1D232A", name: "深石墨" },
    { hex: "#E7DDD0", name: "暖象牙" },
  ],
  silhouettes: ["茧型", "低腰直筒"],
} as const;

function collectionRecord(overrides: Record<string, unknown> = {}) {
  return {
    createdAt: new Date("2026-07-28T08:00:00.000Z"),
    dna: {
      collectionId: "collection-1",
      extractionStatus: DnaExtractionStatus.READY,
      fabrics: [...extractedDna.fabrics],
      fabricsLocked: false,
      moodWords: [...extractedDna.moodWords],
      moodWordsLocked: false,
      palette: [...extractedDna.palette],
      paletteLocked: false,
      referenceFileIds: [],
      signatureDetails: [],
      silhouettes: [...extractedDna.silhouettes],
      silhouettesLocked: false,
      updatedAt: new Date("2026-07-28T08:00:00.000Z"),
    },
    heroAsset: {
      id: "hero-1",
      thumbnailUrl: "https://cdn.test/hero-thumb.png",
      url: "https://cdn.test/hero.png",
    },
    heroAssetId: "hero-1",
    id: "collection-1",
    name: "系列 · HERO-1",
    projectId: "project-1",
    sourceGarmentTypeCode: null,
    sourceGarmentTypeLabel: null,
    updatedAt: new Date("2026-07-28T08:00:00.000Z"),
    ...overrides,
  };
}

function setup() {
  const database = {
    $transaction: vi.fn(),
    $queryRaw: vi.fn().mockResolvedValue([]),
    project: { findUnique: vi.fn().mockResolvedValue({ id: "project-1", wsId: "workspace-1", deletedAt: null, workspace: { ownerId: "user-1" } }) },
    collection: {
      create: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn().mockResolvedValue(collectionRecord()),
      update: vi.fn().mockResolvedValue(collectionRecord()),
      upsert: vi.fn().mockResolvedValue({ id: "collection-1" }),
    },
    collectionDna: {
      findFirst: vi.fn().mockResolvedValue({ collectionId: "collection-1" }),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    collectionLook: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
    generationTask: {
      findFirst: vi.fn(),
    },
    collectionLookSimilarity: {
      findMany: vi.fn(),
    },
    designAsset: {
      findUnique: vi.fn().mockResolvedValue({
        project: { name: "春夏企划" },
        projectId: "project-1",
      }),
    },
    fileAsset: {
      count: vi.fn(),
    },
  };
  function storeCollection(row: ReturnType<typeof collectionRecord>) {
    database.collection.findUnique.mockImplementation(async () => ({ ...row, dna: { ...row.dna } }));
    database.collectionDna.update.mockImplementation(async ({ data }) => {
      Object.assign(row.dna, data);
      return { ...row.dna };
    });
    return { ...row, dna: { ...row.dna } };
  }
  database.collection.create.mockImplementation(async ({ data }) => storeCollection(collectionRecord({
    name: data.name, dna: { ...collectionRecord().dna, ...data.dna.create },
  })));
  database.$transaction.mockImplementation(
    async (
      callback: (transaction: typeof database) => Promise<unknown>,
    ): Promise<unknown> => callback(database),
  );
  const extractor: DnaExtractor = {
    extract: vi.fn().mockResolvedValue(extractedDna),
  };
  const generation = {
    createForCollection: vi.fn(),
  };
  const storage = {
    createDownloadUrl: vi.fn(),
    head: vi.fn(),
    readPrefix: vi.fn(),
  };
  return {
    database,
    extractor,
    generation,
    storeCollection,
    service: new CollectionsService(
      database as never,
      extractor,
      generation as never,
      storage as never,
    ),
    storage,
  };
}

describe("CollectionsService", () => {
  it("两个窗口在提取和落库期间重开同一核心款只调用一次模型，每个请求仍核验归属", async () => {
    const { service, extractor, database } = setup();
    const gate = () => {
      let resolve!: () => void;
      const promise = new Promise<void>(open => { resolve = open; });
      return { promise, resolve };
    };
    const started = gate(), releaseModel = gate(), committing = gate(), releaseCommit = gate();
    vi.mocked(extractor.extract).mockImplementation(async () => {
      started.resolve(); await releaseModel.promise; return dnaDraftSchema.parse(extractedDna);
    });
    database.$transaction.mockImplementationOnce(async work => {
      committing.resolve(); await releaseCommit.promise; return work(database);
    });
    const requests = [service.createFromHero("user-1", "hero-1")];
    await committing.promise;
    expect(extractor.extract).not.toHaveBeenCalled();
    releaseCommit.resolve();
    await started.promise;
    try {
      requests.push(service.createFromHero("user-1", "hero-1", undefined, "另一个标题", "project-1"));
      await expect(service.createFromHero("wrong-user", "hero-1")).rejects.toMatchObject({ status: 403 });
      requests.push(service.createFromHero("user-1", "hero-1", undefined, undefined, undefined, true));
    } finally { releaseModel.resolve(); }
    expect((await Promise.all(requests)).map(item => item.id)).toEqual(["collection-1", "collection-1", "collection-1"]);
    expect(extractor.extract).toHaveBeenCalledOnce();
  });

  it("从 Hero 提取 DNA，并以一对一结构创建系列", async () => {
    const { database, extractor, service } = setup();
    database.collection.findUnique.mockResolvedValue(null);

    const created = await service.createFromHero("user-1", "hero-1");

    expect(database.designAsset.findUnique).toHaveBeenCalledWith({
      where: { id: "hero-1" },
      select: { projectId: true, project: { select: { name: true } } },
    });
    expect(extractor.extract).toHaveBeenCalledWith(
      "https://cdn.test/hero-thumb.png",
    );
    expect(database.collection.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        heroAssetId: "hero-1", projectId: "project-1", name: "春夏企划 · 系列",
        dna: { create: expect.objectContaining({ extractionPhase: "running", palette: [] }) },
        looks: { create: expect.objectContaining({ designAssetId: "hero-1", ordinal: 1, isHero: true }) },
      }),
      include: { dna: true, heroAsset: { select: { id: true, thumbnailUrl: true, url: true } } },
    }));
    expect(database.collectionDna.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      extractionStatus: DnaExtractionStatus.READY, palette: [...extractedDna.palette],
    }) }));
    expect(created.dna.palette).toEqual(extractedDna.palette);
  });

  it("模型回执丢失时仍可读取空 DNA 和未确认状态", async () => {
    const { extractor, service } = setup();
    vi.mocked(extractor.extract).mockRejectedValue(new Error("响应中断"));
    const created = await service.createFromHero("user-1", "hero-1");
    expect(created.dna).toMatchObject({ extractionStatus: "unconfirmed", extractionRetryable: true, palette: [] });
  });

  it("已返回但全空的提取结果标记为失败，重开不会自行付费重试", async () => {
    const { extractor, service } = setup();
    vi.mocked(extractor.extract).mockResolvedValue({ fabrics: [], moodWords: [], palette: [], silhouettes: [] });
    const created = await service.createFromHero("user-1", "hero-1");
    expect(created.dna).toMatchObject({ extractionStatus: "failed", extractionRetryable: true });
    expect((await service.createFromHero("user-1", "hero-1")).dna).toEqual(created.dna);
    expect(extractor.extract).toHaveBeenCalledOnce();
  });

  it("私有 Hero 使用缩略图字节调用 VLM，避免外部模型访问本机签名 URL", async () => {
    const { database, extractor, service, storage } = setup();
    storage.head.mockResolvedValue({
      checksumSha256: undefined,
      contentLength: 3,
      contentType: "image/webp",
    });
    storage.readPrefix.mockResolvedValue(Uint8Array.from([1, 2, 3]));
    database.collection.create.mockImplementationOnce(async ({ data }) => collectionRecord({
      heroAsset: { id: "hero-1", thumbnailUrl: "s3://generated/hero/thumbnail.webp", url: "s3://generated/hero/source.png" },
      name: data.name,
      dna: { ...collectionRecord().dna, ...data.dna.create },
    }));
    database.collection.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(collectionRecord({
      heroAsset: { id: "hero-1", thumbnailUrl: "s3://generated/hero/thumbnail.webp", url: "s3://generated/hero/source.png" },
      }));

    await service.createFromHero("user-1", "hero-1");

    expect(extractor.extract).toHaveBeenCalledWith(
      "data:image/webp;base64,AQID",
    );
  });

  it("扩展 Look 时把锁定 DNA 与变化轴注入生成提示", async () => {
    const { database, generation, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          paletteLocked: true,
        },
      }),
    );
    generation.createForCollection.mockResolvedValue({ taskId: "task-1" });

    const created = await service.createLook(
      "user-1",
      "collection-1",
      {
        prompt: "增加不对称门襟",
        variationAxis: "detail",
      },
      "collection-look-1",
    );

    expect(created).toEqual({ taskId: "task-1" });
    expect(generation.createForCollection).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        parentAssetId: "hero-1",
        projectId: "project-1",
        referenceImageUrl: "https://cdn.test/hero.png",
        taskType: "i2i",
        prompt: expect.stringMatching(
          /必须保持的锁定 DNA：色板=.*深石墨 #1D232A/,
        ),
      }),
      {
        collectionId: "collection-1",
        lookRequest: { prompt: "增加不对称门襟", variationAxis: "detail" },
        variationAxis: "DETAIL",
      },
      "collection-look-1",
    );
  });

  it("面料变化轴要求替换面料且不会把面料列为保持项", async () => {
    const { database, generation, service } = setup();
    database.collection.findUnique.mockResolvedValue(collectionRecord());
    generation.createForCollection.mockResolvedValue({ taskId: "task-fabric" });

    await service.createLook(
      "user-1",
      "collection-1",
      {
        prompt: "改成有光泽且垂坠的面料",
        variationAxis: "fabric",
      },
      "collection-look-fabric",
    );

    const request = generation.createForCollection.mock.calls[0]?.[1];
    expect(request).toBeDefined();
    expect(request?.prompt).toContain(
      "必须替换面料材质、织法、表面肌理或垂坠表现",
    );
    expect(request?.prompt).toContain("设计师补充方向：改成有光泽且垂坠的面料");
    const preserveLine = request?.prompt
      .split("\n")
      .find((line: string) => line.startsWith("除变化轴"));
    expect(preserveLine).toBeDefined();
    expect(preserveLine).not.toContain("保持以下维度与 Hero Look 一致：面料");
    expect(preserveLine).not.toContain("、面料");
  });

  it("服装类型扩展会保存槽位上下文并注入核心款、目标类型与标志性细节", async () => {
    const { database, generation, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          signatureDetails: ["模块化口袋", "弧形分割线", "金属扣件"],
        },
        sourceGarmentTypeCode: "jacket",
        sourceGarmentTypeLabel: "夹克",
      }),
    );
    database.collectionLook.findFirst.mockResolvedValue(null);
    database.generationTask.findFirst.mockResolvedValue(null);
    generation.createForCollection.mockResolvedValue({ taskId: "task-dress" });

    await service.createLook(
      "user-1",
      "collection-1",
      {
        garmentType: { code: "dress", label: "连衣裙" },
        prompt: "中长比例",
        slotKey: "slot-02",
        variationAxis: "garmentType",
      },
      "collection-look-dress",
    );

    const request = generation.createForCollection.mock.calls[0]?.[1];
    expect(request?.prompt).toContain("核心款来源类型：夹克");
    expect(request?.prompt).toContain("当前扩展款类型：连衣裙");
    expect(request?.prompt).toContain(
      "所有扩展款必须延续以下系列标志性构造细节：模块化口袋、弧形分割线、金属扣件",
    );
    expect(generation.createForCollection).toHaveBeenCalledWith(
      "user-1",
      expect.any(Object),
      {
        collectionId: "collection-1",
        garmentTypeCode: "dress",
        garmentTypeLabel: "连衣裙",
        lookRequest: {
          garmentType: { code: "dress", label: "连衣裙" },
          prompt: "中长比例",
          slotKey: "slot-02",
          variationAxis: "garmentType",
        },
        slotKey: "slot-02",
        variationAxis: "GARMENT_TYPE",
      },
      "collection-look-dress",
    );
  });

  it("拒绝沿已锁定的 DNA 维度生成", async () => {
    const { database, generation, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          silhouettesLocked: true,
        },
      }),
    );

    await expect(
      service.createLook(
        "user-1",
        "collection-1",
        {
          variationAxis: "silhouette",
        },
        "collection-look-2",
      ),
    ).rejects.toMatchObject({
      response: { code: "VARIATION_AXIS_LOCKED" },
    });
    expect(generation.createForCollection).not.toHaveBeenCalled();
  });

  it("同一个 Hero 再次建系列时直接返回原系列，不重复提取", async () => {
    const { database, extractor, service } = setup();
    database.collection.findUnique.mockResolvedValue(collectionRecord());

    const existing = await service.createFromHero("user-1", "hero-1", undefined, "迟到的新名称");

    expect(existing.id).toBe("collection-1");
    expect(existing.name).toBe("系列 · HERO-1");
    expect(database.collection.update).not.toHaveBeenCalled();
    expect(extractor.extract).not.toHaveBeenCalled();
    expect(database.collection.upsert).not.toHaveBeenCalled();
  });

  it("显式名字已占用时在提取前拒绝，数字默认名跳过已有系列", async () => {
    const { database, extractor, service } = setup();
    database.collection.findFirst.mockResolvedValueOnce({ id: "other" });
    await expect(service.createFromHero("user-1", "hero-1", undefined, "晨光")).rejects.toMatchObject({
      status: 409, response: { code: "COLLECTION_NAME_TAKEN" },
    });
    expect(extractor.extract).not.toHaveBeenCalled();
    database.collection.findMany.mockResolvedValue([{ name: "春夏企划 · 系列" }, { name: "春夏企划 · 系列 2" }]);
    await service.createFromHero("user-1", "hero-1");
    expect(database.collection.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: "春夏企划 · 系列 3" }),
    }));
  });

  it("带项目的创建只读取该项目的 Hero，外项目素材在重开或提取前拒绝", async () => {
    const { database, extractor, service } = setup();
    database.designAsset.findUnique.mockResolvedValue(null);
    await expect(service.createFromHero("user-1", "hero-1", undefined, "新系列", "other-project")).rejects.toMatchObject({
      status: 404, response: { code: "HERO_ASSET_NOT_FOUND" },
    });
    expect(database.designAsset.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "hero-1", projectId: "other-project" } }));
    expect(database.collection.findUnique).not.toHaveBeenCalled();
    expect(extractor.extract).not.toHaveBeenCalled();
    expect(database.$transaction).not.toHaveBeenCalled();
  });

  it("项目归属变化后，原用户不能再读取系列或发起扩款", async () => {
    const { database, service, generation } = setup();
    database.collection.findUnique.mockResolvedValue(collectionRecord());
    await expect(service.get("user-1", "collection-1")).resolves.toMatchObject({ projectId: "project-1" });

    database.project.findUnique.mockResolvedValue({ deletedAt: null, workspace: { ownerId: "user-2" } });
    const forbidden = { status: 403, response: { code: "PROJECT_FORBIDDEN" } };
    await expect(service.get("user-1", "collection-1")).rejects.toMatchObject(forbidden);
    await expect(service.createLook("user-1", "collection-1", { variationAxis: "detail" }, "denied-look"))
      .rejects.toMatchObject(forbidden);
    expect(generation.createForCollection).not.toHaveBeenCalled();
  });

  it("按锁内最新名称比较，丢回执重试原样返回，改名不会清空已有品类", async () => {
    const { database, service } = setup();
    const old = collectionRecord(), newName = "冬至织物";
    const latest = { ...old, name: newName, sourceGarmentTypeCode: "vest", sourceGarmentTypeLabel: "背心" };
    database.collection.findUnique.mockResolvedValue(old);
    database.collection.findUniqueOrThrow.mockResolvedValue(latest);
    await expect(service.update("user-1", old.id, { expectedName: old.name, name: "云纹" })).rejects.toMatchObject({
      status: 409, response: { code: "COLLECTION_NAME_CONFLICT", currentName: newName },
    });
    await expect(service.update("user-1", old.id, { expectedName: old.name, name: newName })).resolves.toMatchObject({
      name: newName, sourceGarmentType: { code: "vest", label: "背心" }, updatedAt: latest.updatedAt,
    });
    expect(database.collection.update).not.toHaveBeenCalled();
    await service.update("user-1", old.id, { expectedName: newName, name: "云纹" });
    expect(database.collection.update).toHaveBeenCalledWith(expect.objectContaining({ data: { name: "云纹" } }));
  });

  it("历史 FAILED 保留原状；显式重试返回运行中，重复同一版本不会新开尝试", async () => {
    const { database, extractor, service, storeCollection } = setup();
    storeCollection(collectionRecord({ dna: blankDna() }));
    const initial = await service.createFromHero("user-1", "hero-1");
    expect(initial.dna.extractionStatus).toBe("failed");
    expect(extractor.extract).not.toHaveBeenCalled();
    const version = initial.dna.updatedAt.toISOString();
    expect((await service.retryExtraction("user-1", initial.id, version)).extractionStatus).toBe("running");
    await vi.waitFor(() => expect(database.collectionDna.update).toHaveBeenCalledTimes(2));
    expect((await service.retryExtraction("user-1", initial.id, version)).extractionStatus).toBe("ready");
    expect(extractor.extract).toHaveBeenCalledOnce();
  });

  const blankDna = () => ({ ...collectionRecord().dna, extractionStatus: DnaExtractionStatus.FAILED,
    palette: [], fabrics: [], moodWords: [], silhouettes: [] });
  const manualPalette = [{ hex: "#ab4837", name: "陶土" }, { hex: "#263950", name: "墨蓝" }];

  it("读取到已过期的预约显示回执未确认，刷新不会派发", async () => {
    const { service, extractor, storeCollection } = setup();
    storeCollection(collectionRecord({ dna: { ...blankDna(), extractionPhase: "running",
      extractionAttemptId: crypto.randomUUID(), extractionDeadlineAt: new Date(0) } }));
    const result = await service.createFromHero("user-1", "hero-1");
    expect(result.dna).toMatchObject({ extractionStatus: "unconfirmed", extractionRetryable: true });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it("再次打开曾提取失败的系列，保留设计师手工确定并锁定的色板", async () => {
    const { database, service, extractor } = setup();
    database.collection.findUnique.mockResolvedValue(collectionRecord({
      dna: { ...blankDna(), palette: manualPalette, paletteLocked: true },
    }));
    database.collectionDna.update.mockResolvedValue(collectionRecord().dna);
    const opened = await service.createFromHero("user-1", "hero-1");
    expect(opened.dna).toMatchObject({ palette: manualPalette, locks: { palette: true } });
    expect(extractor.extract).not.toHaveBeenCalled();
    expect(database.collectionDna.update).not.toHaveBeenCalled();
  });

  it("尝试期间人工改稿会清除预约，迟到的提取结果不能修改手工色板", async () => {
    const { database, service, extractor, storeCollection } = setup();
    storeCollection(collectionRecord({ dna: blankDna() }));
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(extractor.extract).mockImplementationOnce(async () => { await wait; return dnaDraftSchema.parse(extractedDna); });
    const running = await service.retryExtraction("user-1", "collection-1", blankDna().updatedAt.toISOString());
    await vi.waitFor(() => expect(extractor.extract).toHaveBeenCalledOnce());
    const saved = await service.updateDna("user-1", "collection-1", { expectedUpdatedAt: running.updatedAt.toISOString(),
      palette: manualPalette, locks: { palette: true } });
    release();
    await new Promise(resolve => setImmediate(resolve));
    expect((await service.get("user-1", "collection-1")).dna).toMatchObject({ extractionStatus: "manual", palette: manualPalette, updatedAt: saved.updatedAt });
    expect(database.collectionDna.update).toHaveBeenCalledTimes(2);
  });

  it("归档项目的 DNA 可读取，色板编辑会拒绝", async () => {
    const { database, service } = setup();
    database.project.findUnique.mockResolvedValue({ archived: true, deletedAt: null, workspace: { ownerId: "user-1" } });
    database.collection.findUnique.mockResolvedValue(collectionRecord());
    database.collectionDna.update.mockResolvedValue(collectionRecord().dna);
    await expect(service.get("user-1", "collection-1")).resolves.toMatchObject({ id: "collection-1" });
    await expect(service.updateDna("user-1", "collection-1", { palette: manualPalette })).rejects.toMatchObject({ status: 403 });
    expect(database.collectionDna.update).not.toHaveBeenCalled();
  });

  it("保存期间归档会回滚已经准备写入的色板", async () => {
    const { database, service } = setup();
    let archived = false, committed = false;
    database.collection.findUnique.mockResolvedValue(collectionRecord());
    database.project.findUnique.mockImplementation(async () => ({ archived, deletedAt: null, workspace: { ownerId: "user-1" } }));
    database.collectionDna.update.mockImplementation(async () => { archived = true; return collectionRecord().dna; });
    database.$transaction.mockImplementation(async work => { const result = await work(database); committed = true; return result; });
    await expect(service.updateDna("user-1", "collection-1", { palette: manualPalette })).rejects.toMatchObject({
      status: 403, response: { code: "PROJECT_ARCHIVED" },
    });
    expect(database.collectionDna.update).toHaveBeenCalledOnce();
    expect(committed).toBe(false);
  });

  it("已成功提取后主动清空的设计方向，重开不会自行补色", async () => {
    const { database, service, extractor } = setup();
    database.collection.findUnique.mockResolvedValue(collectionRecord({
      dna: { ...blankDna(), extractionStatus: DnaExtractionStatus.READY },
    }));
    await expect(service.createFromHero("user-1", "hero-1")).resolves.toMatchObject({ dna: { palette: [] } });
    expect(extractor.extract).not.toHaveBeenCalled();
  });

  it("旧版本的完整表单不能撤回新色板，同一已落地请求重放不改版本", async () => {
    const { database, service } = setup();
    const current = { ...collectionRecord().dna, palette: manualPalette, paletteLocked: true };
    database.collection.findUnique.mockResolvedValue(collectionRecord({ dna: current }));
    const expectedUpdatedAt = new Date(current.updatedAt.getTime() - 1).toISOString();
    await expect(service.updateDna("user-1", "collection-1", { expectedUpdatedAt, palette: [], fabrics: ["新面料"], locks: { palette: false } }))
      .rejects.toMatchObject({ status: 409, response: { code: "COLLECTION_DNA_VERSION_CONFLICT" } });
    await expect(service.updateDna("user-1", "collection-1", { expectedUpdatedAt, palette: manualPalette, locks: { palette: true } }))
      .resolves.toMatchObject({ palette: manualPalette, locks: { palette: true }, updatedAt: current.updatedAt });
    expect(database.collectionDna.update).not.toHaveBeenCalled();
  });

  it("DNA 版本字段可省略，不能单独作为一次编辑", () => {
    const expectedUpdatedAt = new Date().toISOString();
    expect(updateDnaSchema.safeParse({ palette: manualPalette }).success).toBe(true);
    expect(updateDnaSchema.safeParse({ expectedUpdatedAt, palette: manualPalette }).success).toBe(true);
    expect(updateDnaSchema.safeParse({ expectedUpdatedAt }).success).toBe(false);
    expect(updateDnaSchema.safeParse({ expectedUpdatedAt: "invalid", palette: manualPalette }).success).toBe(false);
  });

  it("锁定色板后拒绝覆盖，解锁与编辑可在同一请求原子完成", async () => {
    const { database, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          paletteLocked: true,
        },
      }),
    );

    await expect(
      service.updateDna("user-1", "collection-1", {
        palette: [{ hex: "#000000", name: "黑" }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    database.collectionDna.update.mockResolvedValue({
      ...collectionRecord().dna,
      palette: [{ hex: "#000000", name: "黑" }],
      paletteLocked: false,
    });
    const updated = await service.updateDna("user-1", "collection-1", {
      locks: { palette: false },
      palette: [{ hex: "#000000", name: "黑" }],
    });

    expect(updated.palette).toEqual([{ hex: "#000000", name: "黑" }]);
    expect(updated.locks.palette).toBe(false);
  });

  it("色板锁定时仍允许保存其他维度携带的未变色板快照", async () => {
    const { database, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          paletteLocked: true,
        },
      }),
    );
    database.collectionDna.update.mockResolvedValue({
      ...collectionRecord().dna,
      moodWords: ["冷静", "雕塑感"],
      paletteLocked: true,
    });

    await expect(
      service.updateDna("user-1", "collection-1", {
        locks: { palette: true },
        moodWords: ["冷静", "雕塑感"],
        palette: [...extractedDna.palette],
      }),
    ).resolves.toMatchObject({
      locks: { palette: true },
      moodWords: ["冷静", "雕塑感"],
    });
  });

  it("拒绝锁定尚未定义的 DNA 维度", async () => {
    const { database, service } = setup();
    database.collection.findUnique.mockResolvedValue(
      collectionRecord({
        dna: {
          ...collectionRecord().dna,
          silhouettes: [],
        },
      }),
    );

    await expect(
      service.updateDna("user-1", "collection-1", {
        locks: { silhouettes: true },
      }),
    ).rejects.toMatchObject({
      response: { code: "DNA_DIMENSION_EMPTY" },
    });
  });
});
