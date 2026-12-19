import { GenerationTaskStatus, SimilarityAnalysisStatus } from "@fashion/db";
import type { GenerationJobData } from "@fashion/shared";
import { DelayedError, type Job } from "bullmq";
import { describe, expect, it, vi } from "vitest";

import { createGenerationProcessor } from "./generation.processor";

function createHarness(imageCount = 1, { receiptFailures = 0, committed = false } = {}) {
  const providerJob = {
    provider: "mock",
    providerJobId: "remote-a",
    model: "mock/image-generator",
    taskType: "t2i" as const,
    submittedAt: "2026-01-01T00:00:00.000Z",
  };
  const task = {
    id: "task-a",
    userId: "user-a",
    projectId: "project-a",
    project: { deletedAt: null, workspace: { ownerId: "user-a" } },
    collectionId: "collection-a",
    parentAssetId: null,
    attemptCount: 0,
    status: GenerationTaskStatus.QUEUED as GenerationTaskStatus,
    updatedAt: new Date(),
    startedAt: null,
    providerJob: receiptFailures ? null : providerJob,
    input: {
      height: 512,
      width: 512,
      prompt: "fashion editorial",
      taskType: "t2i",
    },
    taskType: "t2i",
    variationAxis: null,
    garmentTypeCode: null,
    garmentTypeLabel: null,
    slotKey: null,
  };
  const assets: Array<{ id: string }> = [];
  const looks: Array<{
    designAssetId: string;
    generationTaskId: string;
    analysisStatus: SimilarityAnalysisStatus;
    analysisAttemptId?: string;
  }> = [
    {
      designAssetId: "ready-asset",
      generationTaskId: "older-task",
      analysisStatus: SimilarityAnalysisStatus.READY,
    },
    {
      designAssetId: "pending-asset",
      generationTaskId: "older-task",
      analysisStatus: SimilarityAnalysisStatus.PENDING,
    },
    {
      designAssetId: "running-asset",
      generationTaskId: task.id,
      analysisStatus: SimilarityAnalysisStatus.RUNNING,
    },
  ];
  const database = {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(async (query: TemplateStringsArray | { values: unknown[] }, ...parameters: unknown[]) => {
      // The project and collection locks use a tagged template and Prisma.sql respectively.
      if ("raw" in query) {
        const [projectId, ownerId] = parameters;
        return projectId === task.projectId && ownerId === task.project.workspace.ownerId && !task.project.deletedAt
          ? [{ id: task.projectId }] : [];
      }
      return query.values[0] === task.collectionId ? [{ id: task.collectionId }] : [];
    }),
    generationTask: {
      findUnique: vi.fn(async () => ({ ...task })),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn(async ({ where, data }) => {
        if (
          where.status !== task.status ||
          where.attemptCount !== task.attemptCount
        ) {
          return { count: 0 };
        }
        if (data.providerJob?.providerJobId) {
          if (committed || !receiptFailures) task.providerJob = data.providerJob;
          if (receiptFailures > 0) {
            receiptFailures--;
            throw new Error("远端任务编号写入回执丢失");
          }
        }
        if (data.status) task.status = data.status;
        if (data.attemptCount) task.attemptCount += data.attemptCount.increment;
        return { count: 1 };
      }),
    },
    designAsset: {
      create: vi.fn(async ({ data }) => {
        assets.push({ id: data.id });
      }),
      findMany: vi.fn(async ({ where }) => assets.filter((asset) => {
        const scope = where.collectionLook?.is;
        if (!scope) return true;
        const look = looks.find((row) => row.designAssetId === asset.id);
        return look && look.analysisStatus === scope.analysisStatus &&
          (scope.analysisAttemptId !== null || look.analysisAttemptId === undefined);
      })),
    },
    collectionLook: {
      aggregate: vi.fn().mockResolvedValue({ _max: { ordinal: 1 } }),
      create: vi.fn(async ({ data }) => {
        looks.push({
          designAssetId: data.designAssetId,
          generationTaskId: task.id,
          analysisStatus: data.analysisStatus,
        });
      }),
      updateMany: vi.fn(async ({ where, data }) => {
        for (const look of looks) {
          if (
            (!where.analysisStatus ||
              look.analysisStatus === where.analysisStatus) &&
            (where.analysisAttemptId !== null || look.analysisAttemptId === undefined) &&
            (!where.designAsset ||
              look.generationTaskId === where.designAsset.generationTaskId) &&
            (!where.designAssetId ||
              where.designAssetId.in.includes(look.designAssetId))
          ) {
            look.analysisStatus = data.analysisStatus;
          }
        }
        return { count: 1 };
      }),
    },
    workflowAttempt: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: "attempt-a",
          projectId: task.projectId,
          executionId: "execution-a",
        },
      ]),
    },
    workflowOutbox: { upsert: vi.fn().mockResolvedValue({}) },
  };
  database.$transaction.mockImplementation(
    async (operation: (transaction: typeof database) => Promise<unknown>) =>
      operation(database),
  );
  const similarityJobs = { enqueue: vi.fn().mockResolvedValue(undefined) };
  const visualSummaryJobs = { enqueue: vi.fn().mockResolvedValue(undefined) };
  const job = {
    attemptsMade: 0,
    data: { taskId: task.id, userId: task.userId },
    opts: { attempts: 2 },
    moveToDelayed: vi.fn().mockResolvedValue(undefined),
    updateProgress: vi.fn().mockResolvedValue(undefined),
  } as unknown as Job<GenerationJobData>;
  const ai = {
    getResult: vi.fn().mockResolvedValue({
      images: Array.from({ length: imageCount }, (_, index) => ({
        url: `https://cdn.test/generated-${index}.png`,
      })),
      job: providerJob,
    }),
    getStatus: vi.fn().mockResolvedValue({ status: "completed" }),
    submit: vi.fn().mockResolvedValue(providerJob),
  };
  const process = createGenerationProcessor({
    database: database as never,
    ai,
    moderator: {
      moderate: vi
        .fn()
        .mockResolvedValue({ status: "approved", categories: [] }),
    },
    similarityJobs,
    visualSummaryJobs,
  });
  return {
    assets,
    ai,
    database,
    job,
    looks,
    process,
    similarityJobs,
    task,
    visualSummaryJobs,
  };
}

describe("generation postprocessing", () => {
  it.each([false, true])("远端任务编号首次保存异常时只重试同一租约的写入，已提交=%s", async (committed) => {
    const h = createHarness(1, { receiptFailures: 1, committed });
    await expect(h.process(h.job)).resolves.toMatchObject({ status: "succeeded" });
    expect(h.ai.submit).toHaveBeenCalledOnce();
    const writes = h.database.generationTask.updateMany.mock.calls.filter(([{ data }]) => data.providerJob?.providerJobId);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0]?.[0].where).toEqual({ id: h.task.id, status: "RUNNING", attemptCount: 1 });
    expect(h.assets).toHaveLength(1);
  });

  it.each([false, true])("远端任务编号连续保存异常，延迟对账后仍不重新提交，已提交=%s", async (committed) => {
    const h = createHarness(1, { receiptFailures: 2, committed });
    await expect(h.process(h.job)).rejects.toBeInstanceOf(DelayedError);
    expect(h.job.moveToDelayed).toHaveBeenCalledOnce();
    expect(h.task.status).toBe(GenerationTaskStatus.RUNNING);
    expect(h.ai.getStatus).not.toHaveBeenCalled();
    expect(h.assets).toHaveLength(0);

    h.task.updatedAt = new Date(Date.now() - 60_000);
    if (committed) {
      await expect(h.process(h.job)).resolves.toMatchObject({ status: "succeeded" });
      expect(h.ai.getStatus).toHaveBeenCalledWith(expect.objectContaining({ providerJobId: "remote-a" }), expect.anything());
      expect(h.assets).toHaveLength(1);
    } else {
      await expect(h.process(h.job)).rejects.toThrow("无法安全恢复");
      expect(h.task.status).toBe(GenerationTaskStatus.FAILED);
      expect(h.assets).toHaveLength(0);
    }
    expect(h.ai.submit).toHaveBeenCalledOnce();
  });

  it("写入异常后用户已取消任务，补写不能重新激活任务", async () => {
    const h = createHarness(1, { receiptFailures: 1 });
    const update = h.database.generationTask.updateMany;
    const claim = update.getMockImplementation();
    if (!claim) throw new Error("缺少任务领取逻辑");
    update.mockImplementationOnce(claim).mockImplementationOnce(async () => {
      h.task.status = GenerationTaskStatus.CANCELED;
      throw new Error("远端任务编号写入回执丢失");
    });
    await expect(h.process(h.job)).resolves.toMatchObject({ status: "canceled", skipped: true });
    expect(h.task.status).toBe(GenerationTaskStatus.CANCELED);
    expect(h.task.providerJob).toBeNull();
    expect(h.ai.submit).toHaveBeenCalledOnce();
    expect(h.ai.getStatus).not.toHaveBeenCalled();
    expect(h.assets).toHaveLength(0);
  });

  it.each(["资产查询", "队列投递", "失败状态回写"])(
    "%s 失败不改变已经提交的生成成功结果，重复投递不会再次持久化结果",
    async (failure) => {
      const h = createHarness();
      if (failure === "资产查询") {
        h.database.designAsset.findMany.mockRejectedValueOnce(
          new Error("数据库暂时不可用"),
        );
      } else {
        h.similarityJobs.enqueue.mockRejectedValueOnce(
          new Error("队列暂时不可用"),
        );
        if (failure === "失败状态回写") {
          h.database.collectionLook.updateMany.mockRejectedValueOnce(
            new Error("数据库暂时不可用"),
          );
        }
      }

      await expect(h.process(h.job)).resolves.toEqual({
        status: "succeeded",
        taskId: h.task.id,
      });

      expect(h.task.status).toBe(GenerationTaskStatus.SUCCEEDED);
      expect(h.assets).toHaveLength(1);
      expect(h.visualSummaryJobs.enqueue).toHaveBeenCalledWith({
        kind: "asset",
        id: h.assets[0]?.id,
      });
      expect(h.job.updateProgress).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "succeeded" }),
      );
      expect(h.database.workflowOutbox.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            payload: expect.objectContaining({ status: "SUCCEEDED" }),
          }),
        }),
      );

      await expect(h.process(h.job)).resolves.toEqual({
        skipped: true,
        status: "succeeded",
        taskId: h.task.id,
      });
      expect(h.ai.getResult).toHaveBeenCalledOnce();
      expect(h.assets).toHaveLength(1);
    },
  );

  it("投递失败只标记本次尚未开始分析的 Look，保留已就绪和运行中的结果", async () => {
    const h = createHarness();
    h.similarityJobs.enqueue.mockRejectedValueOnce(new Error("队列暂时不可用"));

    await h.process(h.job);

    expect(h.looks).toEqual([
      {
        designAssetId: "ready-asset",
        generationTaskId: "older-task",
        analysisStatus: SimilarityAnalysisStatus.READY,
      },
      {
        designAssetId: "pending-asset",
        generationTaskId: "older-task",
        analysisStatus: SimilarityAnalysisStatus.PENDING,
      },
      {
        designAssetId: "running-asset",
        generationTaskId: h.task.id,
        analysisStatus: SimilarityAnalysisStatus.RUNNING,
      },
      {
        designAssetId: h.assets[0]?.id,
        generationTaskId: h.task.id,
        analysisStatus: SimilarityAnalysisStatus.FAILED,
      },
    ]);
  });

  it("多图投递部分失败时等待全部结果，仅标记明确失败的图片", async () => {
    const h = createHarness(2);
    let completeFirst: (() => void) | undefined;
    h.similarityJobs.enqueue
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            completeFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("第二张图片投递失败"));

    const processing = h.process(h.job);
    await vi.waitFor(() =>
      expect(h.similarityJobs.enqueue).toHaveBeenCalledTimes(2),
    );
    expect(h.database.collectionLook.updateMany).not.toHaveBeenCalled();
    completeFirst?.();

    await expect(processing).resolves.toEqual({
      status: "succeeded",
      taskId: h.task.id,
    });
    expect(
      h.looks.find((look) => look.designAssetId === h.assets[0]?.id)
        ?.analysisStatus,
    ).toBe(SimilarityAnalysisStatus.PENDING);
    expect(
      h.looks.find((look) => look.designAssetId === h.assets[1]?.id)
        ?.analysisStatus,
    ).toBe(SimilarityAnalysisStatus.FAILED);
  });

  it("成功投递相似度分析后保留待分析状态", async () => {
    const h = createHarness();

    await expect(h.process(h.job)).resolves.toEqual({
      status: "succeeded",
      taskId: h.task.id,
    });

    expect(h.similarityJobs.enqueue).toHaveBeenCalledExactlyOnceWith(
      h.task.collectionId,
      h.assets[0]?.id,
    );
    expect(h.database.collectionLook.updateMany).not.toHaveBeenCalled();
    expect(h.looks.at(-1)?.analysisStatus).toBe(
      SimilarityAnalysisStatus.PENDING,
    );
  });

  it("重投原生成回执及其失败补偿都不会接管手动重新分析的款式", async () => {
    const h = createHarness();
    await h.process(h.job);
    const look = h.looks.at(-1);
    if (!look) throw new Error("Missing generated look");
    look.analysisAttemptId = "new-manual-attempt";
    h.similarityJobs.enqueue.mockClear();

    await h.process(h.job);
    expect(h.similarityJobs.enqueue).not.toHaveBeenCalled();
    h.database.designAsset.findMany.mockImplementation(async ({ where }) => {
      if (where.collectionLook) throw new Error("DB lookup failed");
      return h.assets;
    });
    await h.process(h.job);
    expect(h.database.collectionLook.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ designAsset: { generationTaskId: h.task.id }, analysisAttemptId: null }),
    }));
    expect(look.analysisStatus).toBe(SimilarityAnalysisStatus.PENDING);
    expect(h.ai.getResult).toHaveBeenCalledOnce();
  });
});
