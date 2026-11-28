import type { PrismaClient } from "@fashion/db";
import { runwayActionSchema, runwayDraftSchema } from "@fashion/shared";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectAccessPolicy } from "../studio/project-access.policy";
import { normalizedRange } from "./runway.controller";
import type { RunwayStorage } from "./runway-storage.service";
import { RunwayService } from "./runway.service";

const draft = {
  prompt: "亚麻夏季服装秀",
  modelCount: 2,
  withMusic: true,
  inputs: [],
};
const readyWorker = { mode: "live", capabilities: { llm: true, image: true, video: true, music: true } };
function fixture() {
  vi.stubEnv("RUNWAY_ENABLED", "true");
  const now = new Date("2026-10-26T00:00:00Z");
  const run = {
    id: "run-a",
    showId: "show-a",
    projectId: "project-a",
    userId: "owner-a",
    status: "WAITING_INPUT",
    stage: "prepare",
    inputSnapshot: draft,
    modelSnapshot: { mode: "live" },
    state: { mediaByStage: { model: ["model-a"], cloth: ["cloth-a"] } },
    pendingInput: {
      interruptId: "interrupt-a",
      kind: "confirm",
      stage: "prepare",
      message: "请确认图片",
      mediaIds: ["model-a"],
    },
    version: 3,
    eventSequence: 4,
    parentRunId: null,
    parentStage: null,
    cancelRequestedAt: null as Date | null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    media: [],
    attempts: [],
  };
  let command: { kind: string; payload: unknown } | null = null;
  const database = {
    $queryRaw: vi.fn((query: TemplateStringsArray): Promise<Record<string, unknown>[]> =>
      Promise.resolve(query.join("").includes("FROM runway_shows") ? [{ archived: false }] : []),
    ),
    $transaction: vi.fn(),
    runwayRun: {
      findFirst: vi.fn().mockImplementation(() => Promise.resolve(run)),
      update: vi.fn().mockImplementation(({ data }) => {
        if (data.status) run.status = data.status;
        if (data.version) run.version++;
        if (data.cancelRequestedAt)
          run.cancelRequestedAt = data.cancelRequestedAt;
        if (data.eventSequence) run.eventSequence++;
        return Promise.resolve(run);
      }),
    },
    runwayCommand: {
      findUnique: vi.fn().mockImplementation(() => Promise.resolve(command)),
      create: vi.fn().mockImplementation(({ data }) => {
        command = data;
        return Promise.resolve(data);
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    runwayMedia: {
      findFirst: vi.fn().mockResolvedValue({
        id: "model-a",
        kind: "model",
        runId: "run-a",
        mimeType: "image/png",
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    runwayEvent: {
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
    },
    runwayWorkerHeartbeat: { findFirst: vi.fn().mockResolvedValue(readyWorker) },
  };
  database.$transaction.mockImplementation((callback) => callback(database));
  const access = {
    require: vi.fn().mockResolvedValue({
      capabilities: { edit: true },
      archived: false,
    }),
  };
  const storage = { copy: vi.fn(), get: vi.fn(), delete: vi.fn() };
  const service = new RunwayService(
    database as unknown as PrismaClient,
    access as unknown as ProjectAccessPolicy,
    storage as unknown as RunwayStorage,
  );
  return { service, database, access, run };
}
beforeEach(() => {
  vi.stubEnv("RUNWAY_PROVIDER_MODE", "live");
  vi.stubEnv("RUNWAY_INTEGRATION", "0");
});
afterEach(() => vi.unstubAllEnvs());

describe("服装秀操作契约", () => {
  it.each([
    [undefined, true],
    ["", true],
    ["false", false],
  ] as const)("配乐环境配置为 %s 时，API 报告配乐能力为 %s", async (setting, music) => {
    const { service } = fixture();
    vi.stubEnv("RUNWAY_MUSIC_ENABLED", setting);
    await expect(service.capabilities("owner-a", "project-a")).resolves.toMatchObject({
      capabilities: { music, video: true },
    });
  });
  it("API 切换为真实模式后，旧模拟执行器不能冒充当前就绪能力", async () => {
    const { service, database } = fixture();
    vi.stubEnv("RUNWAY_PROVIDER_MODE", " LIVE ");
    const mockWorker = {
      mode: "mock",
      capabilities: { image: true, video: true, music: true },
    };
    database.runwayWorkerHeartbeat.findFirst.mockImplementation(
      async (query: { where: { mode: string } }) =>
        query.where.mode === mockWorker.mode ? mockWorker : null,
    );
    await expect(
      service.capabilities("owner-a", "project-a"),
    ).resolves.toMatchObject({
      mode: "live",
      workerOnline: false,
      capabilities: {},
    });
    expect(database.runwayWorkerHeartbeat.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ mode: "live" }),
      }),
    );
  });
  it("集成测试显式启用模拟模式时只读取模拟执行器心跳", async () => {
    const { service, database } = fixture();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("RUNWAY_PROVIDER_MODE", "mock");
    vi.stubEnv("RUNWAY_INTEGRATION", "1");
    database.runwayWorkerHeartbeat.findFirst.mockImplementation(
      async (query: { where: { mode: string } }) =>
        query.where.mode === "mock" ? { mode: "mock", capabilities: { video: true } } : null,
    );
    await expect(
      service.capabilities("owner-a", "project-a"),
    ).resolves.toMatchObject({
      mode: "mock",
      workerOnline: true,
      capabilities: { video: true },
    });
  });
  it.each([
    ["test", "0"],
    ["development", "1"],
    ["production", "1"],
  ] as const)("NODE_ENV=%s、RUNWAY_INTEGRATION=%s 时禁用模拟模式", async (environment, integration) => {
    const { service, database } = fixture();
    vi.stubEnv("NODE_ENV", environment);
    vi.stubEnv("RUNWAY_PROVIDER_MODE", "mock");
    vi.stubEnv("RUNWAY_INTEGRATION", integration);
    await expect(service.capabilities("owner-a", "project-a")).resolves.toMatchObject({
      mode: null, workerOnline: false, capabilities: {},
    });
    expect(database.runwayWorkerHeartbeat.findFirst).not.toHaveBeenCalled();
  });
  it("拒绝不完整配对和空白修改，并兼容未记录配乐的旧数据", () => {
    expect(
      runwayActionSchema.safeParse({
        kind: "edit",
        requestKey: "key",
        expectedVersion: 1,
        instruction: " ",
      }).success,
    ).toBe(false);
    expect(
      runwayActionSchema.safeParse({
        kind: "pair",
        requestKey: "key",
        expectedVersion: 1,
      }).success,
    ).toBe(false);
    expect(runwayDraftSchema.parse({ prompt: "走秀" })).toMatchObject({
      modelCount: 6,
      withMusic: false,
      inputs: [],
    });
  });
  it("拒绝过期确认，且不创建命令", async () => {
    const { service, database } = fixture();
    await expect(
      service.action("editor-a", "project-a", "run-a", {
        kind: "confirm",
        requestKey: "confirm-a",
        expectedVersion: 3,
        interruptId: "old",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });
  it("相同动作幂等，并记录实际操作者；不同请求不能复用编号", async () => {
    const { service, database } = fixture();
    const action = {
      kind: "confirm",
      requestKey: "confirm-a",
      expectedVersion: 3,
      interruptId: "interrupt-a",
    };
    await service.action("editor-a", "project-a", "run-a", action);
    await service.action("editor-a", "project-a", "run-a", action);
    expect(database.runwayCommand.create).toHaveBeenCalledTimes(1);
    expect(database.runwayCommand.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          payload: { ...action, actorUserId: "editor-a" },
        }),
      }),
    );
    await expect(
      service.action("editor-a", "project-a", "run-a", {
        ...action,
        kind: "continue",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it("不能通过改动版本或编辑无关图片绕过待确认状态", async () => {
    const { service, database } = fixture();
    await expect(
      service.action("editor-a", "project-a", "run-a", {
        kind: "confirm",
        requestKey: "key",
        expectedVersion: 2,
        interruptId: "interrupt-a",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    database.runwayMedia.findFirst.mockResolvedValueOnce({
      id: "other-image",
      mimeType: "image/png",
    });
    await expect(
      service.action("editor-a", "project-a", "run-a", {
        kind: "edit",
        mediaId: "other-image",
        instruction: "改蓝色",
        requestKey: "key",
        expectedVersion: 3,
        interruptId: "interrupt-a",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it("执行中取消立即保存意图，不虚构远端取消成功", async () => {
    const { service, database, run } = fixture();
    run.status = "RUNNING";
    database.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ archived: false }])
      .mockResolvedValueOnce([{ status: "RUNNING" }]);
    await service.cancel("editor-a", "project-a", "run-a", {
      requestKey: "cancel-a",
      expectedVersion: 3,
    });
    expect(run.cancelRequestedAt).toBeInstanceOf(Date);
    expect(run.status).toBe("RUNNING");
    expect(database.$queryRaw.mock.calls.map(([query]) => query.join("?"))).toEqual([
      expect.stringContaining("FROM projects WHERE id = ? FOR SHARE"),
      expect.stringContaining("FOR NO KEY UPDATE OF s"),
      expect.stringContaining("AND status IN ('QUEUED', 'RUNNING') FOR UPDATE"),
      expect.stringContaining("FROM runway_runs WHERE id = ? FOR UPDATE"),
    ]);
    expect(database.runwayCommand.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { runId: "run-a", status: "QUEUED" },
    }));
    expect(database.runwayEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "cancel_requested",
          data: { remoteCancellationConfirmed: false },
        }),
      }),
    );
  });
  it("只读、归档和关闭功能均不能接纳新任务", async () => {
    const { service, access } = fixture();
    access.require.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      service.create("viewer", "project-a", {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    access.require.mockResolvedValueOnce({
      capabilities: { edit: true },
      archived: true,
    });
    await expect(
      service.create("editor", "project-a", {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    vi.stubEnv("RUNWAY_ENABLED", "false");
    await expect(
      service.create("owner", "project-a", {}),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it("模拟历史和离线执行器不能继续制作，已有请求可重读", async () => {
    const { service, database, run } = fixture();
    const input = { kind: "confirm", requestKey: "checked", expectedVersion: 3, interruptId: "interrupt-a" };
    run.modelSnapshot.mode = "mock";
    await expect(service.action("owner-a", "project-a", run.id, input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    run.modelSnapshot.mode = "live";
    database.runwayWorkerHeartbeat.findFirst.mockResolvedValueOnce(null);
    await expect(service.action("owner-a", "project-a", run.id, input)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
    await service.action("owner-a", "project-a", run.id, input);
    database.runwayWorkerHeartbeat.findFirst.mockResolvedValue(null);
    await service.action("owner-a", "project-a", run.id, input);
    expect(database.runwayCommand.create).toHaveBeenCalledTimes(1);
  });

  it("事件读取重新检查项目权限，以便撤权后断开订阅", async () => {
    const { service, access, database } = fixture();
    access.require.mockRejectedValueOnce(new ForbiddenException());
    await expect(
      service.events("viewer", "project-a", "run-a", 10),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(database.runwayEvent.findMany).not.toHaveBeenCalled();
  });
});

describe("私有媒体 Range", () => {
  it("接受完整、开放结尾和后缀范围，超出结尾自动裁剪", () => {
    expect(normalizedRange(undefined, 100)).toBeUndefined();
    expect(normalizedRange("bytes=10-20", 100)).toBe("bytes=10-20");
    expect(normalizedRange("bytes=90-", 100)).toBe("bytes=90-99");
    expect(normalizedRange("bytes=-200", 100)).toBe("bytes=0-99");
    expect(normalizedRange("bytes=90-200", 100)).toBe("bytes=90-99");
  });
  it("拒绝多范围、倒置、空文件和越界范围", () => {
    for (const range of [
      "bytes=100-",
      "bytes=50-20",
      "bytes=0-1,4-5",
      "bytes=-0",
      "bytes=-",
    ])
      expect(normalizedRange(range, 100)).toBeNull();
    expect(normalizedRange("bytes=0-", 0)).toBeNull();
  });
});

describe("输入素材私有快照", () => {
  function sources(kind: "file" | "asset" | "style_revision") {
    vi.stubEnv("RUNWAY_ENABLED", "true");
    const now = new Date();
    vi.stubEnv("RUNWAY_MUSIC_ENABLED", "true");
    const source = { kind: "cloth", sourceType: kind, sourceId: "source-a" };
    const show = {
      id: "show-a",
      projectId: "project-a",
      archived: false,
      version: 1,
      draft: { ...draft, inputs: [source] },
    };
    const database = {
      $transaction: vi.fn(),
      $queryRaw: vi.fn().mockResolvedValue([]),
      runwayWorkerHeartbeat: { findFirst: vi.fn().mockResolvedValue(readyWorker) },
      runwayShow: {
        findFirst: vi.fn().mockResolvedValue(show),
        findUnique: vi.fn().mockResolvedValue(show),
      },
      runwayRun: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({ eventSequence: 1 }),
        findFirst: vi.fn(),
      },
      runwayMedia: { createMany: vi.fn().mockResolvedValue({ count: 1 }) },
      runwayCommand: { create: vi.fn().mockResolvedValue({}) },
      runwayEvent: { create: vi.fn().mockResolvedValue({}) },
      fileAsset: {
        findUnique: vi.fn().mockResolvedValue({
          id: "source-a",
          ownerId: "owner-a",
          status: "READY",
          mimeType: "image/png",
          objectKey: "uploads/original.png",
          originalName: "夏装.png",
          sha256: "a".repeat(64),
          width: 100,
          height: 200,
          fabricMainImages: [],
        }),
      },
      designAsset: {
        findFirst: vi.fn().mockResolvedValue({
          id: "asset-a",
          projectId: "project-a",
          url: "s3://generated/look.png",
          sourceFile: null,
          width: 256,
          height: 512,
        }),
      },
    };
    database.$transaction.mockImplementation((callback) => callback(database));
    const access = {
      require: vi
        .fn()
        .mockResolvedValue({ capabilities: { edit: true }, archived: false }),
    };
    const storage = {
      copy: vi.fn().mockResolvedValue({
        sizeBytes: 123,
        mimeType: "image/png",
        sha256: "b".repeat(64),
      }),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const service = new RunwayService(
      database as unknown as PrismaClient,
      access as unknown as ProjectAccessPolicy,
      storage as unknown as RunwayStorage,
    );
    vi.spyOn(service, "run").mockResolvedValue({
      id: "created-run",
      createdAt: now.toISOString(),
    } as Awaited<ReturnType<RunwayService["run"]>>);
    return { service, database, storage, access };
  }
  it.each(["file", "asset"] as const)(
    "%s 输入复制到运行私有目录并保留来源，生成图可没有 sourceFile",
    async (kind) => {
      const { service, storage, database } = sources(kind);
      await service.start("owner-a", "project-a", "show-a", {
        requestKey: "start",
        expectedVersion: 1,
      });
      expect(database.runwayRun.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          modelSnapshot: expect.objectContaining({
            videoProvider: "ark", videoModel: "doubao-seedance-2-5-260628", videoResolution: "1080p",
          }),
        }),
      }));
      expect(storage.copy).toHaveBeenCalledWith(
        kind === "file" ? "uploads/original.png" : "generated/look.png",
        expect.stringMatching(/^runway\/project-a\/[^/]+\/inputs\//),
        true,
      );
      expect(database.runwayMedia.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            kind: "cloth",
            sha256: "b".repeat(64),
            source: {
              input: true,
              kind: "cloth",
              sourceType: kind,
              sourceId: "source-a",
            },
          }),
        ],
      });
      expect(database.runwayCommand.create).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["mock", "invalid", "offline", "video"])("配置或能力为 %s 时，开始制作不拷贝素材或创建命令", async (problem) => {
    const { service, database, storage } = sources("asset");
    if (problem === "mock" || problem === "invalid") {
      vi.stubEnv("RUNWAY_PROVIDER_MODE", problem);
      vi.stubEnv("RUNWAY_INTEGRATION", "0");
    } else {
      database.runwayWorkerHeartbeat.findFirst.mockResolvedValue(problem === "offline" ? null
        : { ...readyWorker, capabilities: { ...readyWorker.capabilities, video: false } });
    }
    await expect(service.start("owner-a", "project-a", "show-a", { requestKey: "start", expectedVersion: 1 }))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storage.copy).not.toHaveBeenCalled();
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });

  it("要求替换无法迁移的历史参考图", async () => {
    const { service, database, storage } = sources("style_revision");
    await expect(service.start("owner-a", "project-a", "show-a", {
      requestKey: "start",
      expectedVersion: 1,
    })).rejects.toThrow("重新从画布选择");
    expect(storage.copy).not.toHaveBeenCalled();
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });
  it("拒绝其他项目或已归档的素材，且不接纳命令", async () => {
    const { service, database, storage } = sources("asset");
    database.designAsset.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.start("owner-a", "project-a", "show-a", {
        requestKey: "start",
        expectedVersion: 1,
      }),
    ).rejects.toThrow();
    expect(database.designAsset.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "source-a", projectId: "project-a", archivedAt: null },
      }),
    );
    expect(storage.copy).not.toHaveBeenCalled();
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });
  it("素材复制后项目被归档会清理未被接纳的快照", async () => {
    const { service, access, storage, database } = sources("file");
    access.require.mockImplementation(
      async () => ({
        capabilities: { edit: true },
        archived: storage.copy.mock.calls.length > 0,
      }),
    );
    await expect(
      service.start("owner-a", "project-a", "show-a", {
        requestKey: "start",
        expectedVersion: 1,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });

  it.each(["accepted", "absent", "unknown"])("开始制作丢失提交回执后依据受理结果处理副本：%s", async outcome => {
    const { database, storage, service } = sources("file");
    const lost = new Error("commit response lost");
    database.$transaction.mockImplementationOnce(async callback => { await callback(database); throw lost; });
    if (outcome === "unknown") database.$transaction.mockRejectedValueOnce(new Error("offline"));
    database.runwayRun.findUnique.mockImplementation(async ({ where }) =>
      outcome === "accepted" && where.id ? { id: where.id } : null);
    const result = service.start("owner-a", "project-a", "show-a", { requestKey: "lost", expectedVersion: 1 });
    if (outcome === "accepted") await expect(result).resolves.toMatchObject({ id: "created-run" });
    else await expect(result).rejects.toBe(lost);
    expect(database.runwayRun.create).toHaveBeenCalledOnce();
    expect(storage.delete).toHaveBeenCalledTimes(outcome === "absent" ? 1 : 0);
  });
});

describe("按镜头建立历史分支", () => {
  function history() {
    vi.stubEnv("RUNWAY_ENABLED", " YeS ");
    vi.stubEnv("RUNWAY_MUSIC_ENABLED", "true");
    const now = new Date("2026-10-26T00:00:00Z");
    const byStage: Record<string, string[]> = {
      model: ["model-a", "model-b"],
      cloth: ["cloth-a", "cloth-b"],
      background: ["background"],
      tryon: ["tryon-a", "tryon-b"],
      storyboard: ["storyboard-a", "storyboard-b"],
      video: ["video-a", "video-b"],
      silent_video: ["silent"],
      music: ["music"],
      final_video: ["final"],
      poster: ["poster"],
    };
    const media = Object.entries(byStage).flatMap(([kind, values]) =>
      values.map((id) => ({
        id,
        runId: "parent",
        projectId: "project-a",
        kind,
        objectKey: `old/${id}`,
        mimeType: kind === "video" ? "video/mp4" : "image/png",
        originalName: `${id}.png`,
        sizeBytes: 100,
        sha256: "a".repeat(64),
        width: 100,
        height: 200,
        durationMs: null,
        source: {},
        createdAt: now,
      })),
    );
    const source = {
      show: { archived: false },
      id: "parent",
      showId: "show-a",
      projectId: "project-a",
      userId: "owner-a",
      status: "SUCCEEDED",
      stage: "finished",
      version: 12,
      inputSnapshot: draft,
      modelSnapshot: { mode: "live" },
      state: {
        mediaByStage: byStage,
        improvedPrompt: "summer runway",
        approvedStages: ["prepare", "tryon", "storyboard"],
        pairings: [
          { modelMediaId: "model-a", clothMediaId: "cloth-a" },
          { modelMediaId: "model-b", clothMediaId: "cloth-b" },
        ],
      },
      media,
    };
    const database = {
      $transaction: vi.fn(),
      $queryRaw: vi.fn().mockResolvedValue([{ archived: false }]),
      runwayWorkerHeartbeat: { findFirst: vi.fn().mockResolvedValue(readyWorker) },
      runwayRun: {
        findFirst: vi.fn().mockResolvedValue(source),
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({ eventSequence: 1 }),
      },
      runwayMedia: { createMany: vi.fn().mockResolvedValue({}) },
      runwayCommand: { create: vi.fn().mockResolvedValue({}) },
      runwayEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    database.$transaction.mockImplementation((callback) => callback(database));
    const access = {
      require: vi
        .fn()
        .mockResolvedValue({ archived: false, capabilities: { edit: true } }),
    };
    const storage = {
      copy: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const service = new RunwayService(
      database as unknown as PrismaClient,
      access as unknown as ProjectAccessPolicy,
      storage as unknown as RunwayStorage,
    );
    vi.spyOn(service, "run").mockResolvedValue({ id: "fork" } as Awaited<
      ReturnType<RunwayService["run"]>
    >);
    return { service, database, storage, source };
  }
  it("重做第一个分镜保留第二个分镜和视频，映射新媒体编号并清除合成成果", async () => {
    const { service, database, storage, source } = history();
    await service.fork("editor-a", "project-a", "parent", {
      requestKey: "shot-a",
      expectedVersion: 12,
      stage: "storyboard",
      mediaId: "storyboard-a",
    });
    const created = database.runwayRun.create.mock.calls[0]?.[0] as {
      data: {
        state: {
          mediaByStage: Record<string, (string | null)[]>;
          pairings: unknown[];
          forkMediaId: string;
          forkIndex: number;
        };
      };
    };
    const copies = database.runwayMedia.createMany.mock.calls[0]?.[0] as {
      data: {
        id: string;
        kind: string;
        objectKey: string;
        source: { parentMediaId: string };
      }[];
    };
    const mapped = (oldId: string) =>
      copies.data.find((media) => media.source.parentMediaId === oldId)?.id;
    expect(created.data.state.mediaByStage.storyboard).toEqual([
      null,
      mapped("storyboard-b"),
    ]);
    expect(created.data.state.mediaByStage.video).toEqual([
      null,
      mapped("video-b"),
    ]);
    expect(created.data.state.mediaByStage.tryon).toEqual([
      mapped("tryon-a"),
      mapped("tryon-b"),
    ]);
    expect(created.data.state).toMatchObject({
      forkMediaId: "storyboard-a",
      forkIndex: 0,
    });
    for (const kind of ["silent_video", "music", "final_video", "poster"])
      expect(created.data.state.mediaByStage[kind]).toBeUndefined();
    expect(
      copies.data.some(
        (media) =>
          media.source.parentMediaId === "storyboard-a" ||
          media.source.parentMediaId === "video-a",
      ),
    ).toBe(false);
    expect(storage.copy).toHaveBeenCalledWith(
      "old/storyboard-b",
      expect.stringMatching(/^runway\/project-a\//),
    );
    expect(source.state.mediaByStage.storyboard).toEqual([
      "storyboard-a",
      "storyboard-b",
    ]);
  });
  it("历史模拟素材不能复制到真实重做分支", async () => {
    const { service, source, database, storage } = history();
    source.modelSnapshot.mode = "mock";
    await expect(service.fork("owner-a", "project-a", "parent", {
      requestKey: "fork-mock", expectedVersion: 12, stage: "storyboard",
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storage.copy).not.toHaveBeenCalled();
    expect(database.runwayCommand.create).not.toHaveBeenCalled();
  });

  it("分支提交回执丢失时找回新运行，同时保留全部已经绑定的复制素材", async () => {
    const { service, database, storage } = history();
    database.$transaction.mockImplementationOnce(async callback => { await callback(database); throw new Error("lost"); });
    database.runwayRun.findUnique.mockImplementation(async ({ where }) => where.id ? { id: where.id } : null);
    const run = await service.fork("owner-a", "project-a", "parent", { requestKey: "lost", expectedVersion: 12, stage: "video" });
    expect(run.id).toBe("fork");
    expect(database.runwayRun.create).toHaveBeenCalledOnce();
    expect(storage.copy).toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("归档后的历史记录可读，但不能再发起制作分支", async () => {
    const { service, source, database, storage } = history();
    source.show.archived = true;
    await expect(service.fork("owner-a", "project-a", "parent", { requestKey: "new", expectedVersion: 12, stage: "video" }))
      .rejects.toMatchObject({ status: 409, response: { code: "RUNWAY_SHOW_ARCHIVED" } });
    expect(storage.copy).not.toHaveBeenCalled();
    expect(database.runwayRun.create).not.toHaveBeenCalled();
  });

  it("早期分支中明确标记模拟来源的镜头不能用于真实重做", async () => {
    const { service, source, storage } = history();
    const image = source.media.find((item) => item.id === "storyboard-a");
    if (!image) throw new Error("缺少测试分镜");
    image.source = { mode: "mock" };
    await expect(service.fork("owner-a", "project-a", "parent", {
      requestKey: "mixed-fork", expectedVersion: 12, stage: "video",
    })).rejects.toBeInstanceOf(ConflictException);
    expect(storage.copy).not.toHaveBeenCalled();
  });

  it("不指定镜头时继续执行整阶段重跑", async () => {
    const { service, database } = history();
    await service.fork("editor-a", "project-a", "parent", {
      requestKey: "stage",
      expectedVersion: 12,
      stage: "storyboard",
    });
    const created = database.runwayRun.create.mock.calls[0]?.[0] as {
      data: { state: { mediaByStage: Record<string, unknown> } };
    };
    expect(created.data.state.mediaByStage.storyboard).toBeUndefined();
    expect(created.data.state.mediaByStage.video).toBeUndefined();
    expect(created.data.state.mediaByStage.tryon).toHaveLength(2);
  });
  it.each([
    ["volcengine", "v5.0", "postpaid"],
    ["seed_audio", "seed-audio-1.0", undefined],
  ])("从无配乐成片分支时复用视频并记录 %s 配乐模型", async (provider, model, billing) => {
    const { service, database, source, storage } = history();
    source.inputSnapshot = { ...draft, withMusic: false };
    source.state.mediaByStage.music = [];
    source.state.mediaByStage.final_video = [];
    vi.stubEnv("RUNWAY_MUSIC_ENABLED", "true");
    vi.stubEnv("RUNWAY_MUSIC_PROVIDER", provider);
    vi.stubEnv("RUNWAY_MUSIC_VOLC_BILLING", "postpaid");
    await service.fork("editor-a", "project-a", "parent", {
      requestKey: "music",
      expectedVersion: 12,
      stage: "music",
    });
    expect(database.runwayRun.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        stage: "music",
        inputSnapshot: expect.objectContaining({ withMusic: true }),
        modelSnapshot: expect.objectContaining({
          musicProvider: provider,
          musicModel: model,
          ...(billing ? { musicVolcBilling: billing } : {}),
        }),
        state: expect.objectContaining({
          mediaByStage: expect.objectContaining({
            silent_video: [expect.any(String)],
            video: [expect.any(String), expect.any(String)],
          }),
        }),
      }),
    });
    expect(storage.copy).toHaveBeenCalledWith(
      "old/silent",
      expect.stringMatching(/^runway\/project-a\//),
    );
  });
  it.each([false, true])(
    "配乐关闭或无可用静音成片时拒绝分支",
    async (musicEnabled) => {
      const { service, source, storage } = history();
      vi.stubEnv("RUNWAY_MUSIC_ENABLED", String(musicEnabled));
      if (musicEnabled) source.state.mediaByStage.silent_video = [];
      await expect(
        service.fork("editor-a", "project-a", "parent", {
          requestKey: "music",
          expectedVersion: 12,
          stage: "music",
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(storage.copy).not.toHaveBeenCalled();
    },
  );
  it("拒绝阶段不匹配或已不在当前镜头列表中的历史媒体", async () => {
    const { service, source, storage } = history();
    await expect(
      service.fork("editor-a", "project-a", "parent", {
        requestKey: "wrong",
        expectedVersion: 12,
        stage: "storyboard",
        mediaId: "video-a",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    source.state.mediaByStage.storyboard = ["storyboard-b"];
    await expect(
      service.fork("editor-a", "project-a", "parent", {
        requestKey: "old",
        expectedVersion: 12,
        stage: "storyboard",
        mediaId: "storyboard-a",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storage.copy).not.toHaveBeenCalled();
  });
});
