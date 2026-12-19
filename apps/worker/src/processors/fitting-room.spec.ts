import {
  ARK_VIDEO_PORTRAIT_REJECTED, WAN_MEDIA_UNREACHABLE, AmuxVideoError, ArkHttpError,
  verifyFittingOrbitInput, type AmuxClaudeJsonClient,
} from "@fashion/ai";
import type { PrismaClient } from "@fashion/db";
import { FITTING_ROOM_ATLAS_VERSION, fittingOrbitFrameKey } from "@fashion/shared";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFittingRoomProcessor } from "./fitting-room.processor";
import * as frameProcessor from "./fitting-room-frames";
import { matchPublishedViews, motionFrameIndex, silhouetteAnchors } from "./fitting-orbit-motion";
import { restoreFittingFootwear } from "../../../../packages/ai/src/fitting-footwear";
import { restoreFittingHead } from "../../../../packages/ai/src/fitting-head";

describe("试衣间转台队列", () => {
  const orbit = {
    id: "test-orbit", status: "queued", prompt: "完整环绕一周", frontAssetId: "front-1", frontObjectKey: "private/front.png",
    providerTaskId: null, submittedAt: null, pollAfter: null, updatedAt: new Date(),
  };
  const db = {
    $queryRaw: vi.fn(),
    fittingOrbit: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  };
  const storage = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
  const video = { submit: vi.fn(), submitWan: vi.fn(), retrieve: vi.fn(), download: vi.fn() };
  const queue = { add: vi.fn() };
  const run = () => createFittingRoomProcessor(
    db as unknown as PrismaClient, storage, video, {} as AmuxClaudeJsonClient, queue,
  );
  function configureWan() {
    vi.stubEnv("AMUX_API_KEY", "test-wan-key");
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_ORIGIN", "https://provider-media.example.com");
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_SECRET", "a-long-test-secret-with-32-characters");
  }

  beforeEach(() => {
    vi.resetAllMocks();
    db.fittingOrbit.updateMany.mockResolvedValue({ count: 1 });
    storage.get.mockResolvedValue(Buffer.from("private-front"));
    db.fittingOrbit.findFirst.mockResolvedValue(orbit);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("先领取持久任务，再提交首尾图，重启后只查询同一个供应商任务", async () => {
    video.submit.mockResolvedValue("provider-1");
    await run()({ orbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: orbit.id, status: "queued" },
      data: expect.objectContaining({ status: "submitting" }),
    }));
    expect(video.submit).toHaveBeenCalledOnce();
    expect(video.submitWan).not.toHaveBeenCalled();
    expect(storage.get).toHaveBeenCalledWith(orbit.frontObjectKey);
    expect(video.submit).toHaveBeenCalledWith(Buffer.from("private-front"), orbit.prompt);
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ providerTaskId: "provider-1", status: "polling" }),
    }));
    db.fittingOrbit.findFirst.mockResolvedValue({
      ...orbit, status: "polling", providerTaskId: "provider-1", submittedAt: new Date(), pollAfter: new Date(Date.now() - 1000),
    });
    video.retrieve.mockResolvedValue({ status: "succeeded", videoUrl: "https://cdn.amux.ai/mock" });
    video.download.mockResolvedValue(Buffer.from("video"));
    await run()({ orbitId: orbit.id });
    expect(video.submit).toHaveBeenCalledOnce();
    expect(video.retrieve).toHaveBeenCalledWith("provider-1");
    expect(video.download).toHaveBeenCalledWith("provider-1", "https://cdn.amux.ai/mock");
    expect(storage.put).toHaveBeenCalledWith("fitting-room/orbits/test-orbit/source.mp4", Buffer.from("video"), "video/mp4");
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "processing", videoKey: "fitting-room/orbits/test-orbit/source.mp4" }),
    }));
  });

  it.each([false, true])("视频任务编号保存异常后只补写同一次提交，首次已提交=%s", async (committed) => {
    video.submit.mockResolvedValue("provider-1");
    db.fittingOrbit.updateMany.mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error("视频任务编号写入回执丢失"))
      .mockResolvedValueOnce({ count: committed ? 0 : 1 });
    await run()({ orbitId: orbit.id });
    expect(video.submit).toHaveBeenCalledOnce();
    expect(video.submitWan).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledTimes(3);
    const [claim, first, retry] = db.fittingOrbit.updateMany.mock.calls;
    expect(retry).toEqual(first);
    expect(retry?.[0]).toEqual({
      where: { id: orbit.id, status: "submitting", submittedAt: claim?.[0].data.submittedAt, providerTaskId: null },
      data: { status: "polling", providerTaskId: "provider-1", pollAfter: expect.any(Date) },
    });
  });

  it("视频任务编号连续写入失败后只核对原任务，不重新提交", async () => {
    video.submit.mockResolvedValue("provider-1");
    db.fittingOrbit.updateMany.mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error("首次写入失败"))
      .mockRejectedValueOnce(new Error("再次写入失败"));
    await expect(run()({ orbitId: orbit.id })).rejects.toThrow("再次写入失败");
    db.fittingOrbit.findFirst.mockResolvedValueOnce({ ...orbit, status: "submitting", submittedAt: new Date(Date.now() - 120_000) });
    await run()({ orbitId: orbit.id });
    expect(video.submit).toHaveBeenCalledOnce();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "needs_attention", errorCode: "SUBMISSION_UNKNOWN" }),
    }));
  });

  it("视频文件暂时返回 404 时继续轮询同一任务，下载成功后再处理", async () => {
    const polling = { ...orbit, status: "polling", providerTaskId: "provider-1", submittedAt: new Date() };
    db.fittingOrbit.findFirst.mockResolvedValue(polling);
    video.retrieve.mockResolvedValueOnce({ status: "succeeded", videoUrl: "https://cdn.amux.ai/first" })
      .mockResolvedValueOnce({ status: "succeeded", videoUrl: "https://cdn.amux.ai/second" });
    video.download.mockRejectedValueOnce(new AmuxVideoError("无法读取供应商视频文件", 404))
      .mockResolvedValueOnce(Buffer.from("video"));

    await run()({ orbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: orbit.id, status: "polling", updatedAt: orbit.updatedAt },
      data: { pollAfter: expect.any(Date) },
    });
    expect(storage.put).not.toHaveBeenCalled();

    await run()({ orbitId: orbit.id });
    expect(video.submit).not.toHaveBeenCalled();
    expect(video.download).toHaveBeenLastCalledWith("provider-1", "https://cdn.amux.ai/second");
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "processing" }),
    }));
  });

  it("查询任务本身返回 404 时仍提示核对任务", async () => {
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "polling", providerTaskId: "ark:missing-task" });
    video.retrieve.mockRejectedValueOnce(new ArkHttpError(404));
    await run()({ orbitId: orbit.id });
    expect(video.download).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ status: "needs_attention", errorCode: "PROVIDER_TASK_MISSING" }),
    }));
  });

  it("视频下载持续失败仍遵守轮询时限", async () => {
    db.fittingOrbit.findFirst.mockResolvedValue({
      ...orbit, status: "polling", providerTaskId: "provider-1", submittedAt: new Date(Date.now() - 46 * 60_000),
    });
    video.retrieve.mockResolvedValueOnce({ status: "succeeded", videoUrl: "https://cdn.amux.ai/missing" });
    video.download.mockRejectedValueOnce(new AmuxVideoError("无法读取供应商视频文件", 404));
    await run()({ orbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ status: "needs_attention", errorCode: "POLL_TIMEOUT" }),
    }));
  });

  it("方舟拒绝人像时用同一正面图的签名地址提交 Wan", async () => {
    configureWan();
    video.submit.mockRejectedValueOnce(new ArkHttpError(400, ARK_VIDEO_PORTRAIT_REJECTED));
    video.submitWan.mockResolvedValueOnce("task_wan-fixture");

    await run()({ orbitId: orbit.id });

    expect(video.submit).toHaveBeenCalledOnce();
    expect(video.submitWan).toHaveBeenCalledExactlyOnceWith(expect.any(String), orbit.prompt, `fitting-room-wan-${orbit.id}`);
    const media = new URL(String(video.submitWan.mock.calls[0]?.[0]));
    const submittedAt = db.fittingOrbit.updateMany.mock.calls[0]?.[0].data.submittedAt;
    expect(media.origin).toBe("https://provider-media.example.com");
    expect(media.pathname).toBe(`/api/fitting-room/provider-input/${orbit.id}`);
    expect(verifyFittingOrbitInput({ ...orbit, submittedAt }, media.searchParams.get("key"))).toBe(true);
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "polling", providerTaskId: "task_wan-fixture" }),
    }));
  });

  it("方舟轮询确认人像审核失败时只领取一次 Wan 后备提交", async () => {
    configureWan();
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "polling", providerTaskId: "ark:cgt-fixture-id" });
    video.retrieve.mockResolvedValueOnce({ status: "failed", errorCode: ARK_VIDEO_PORTRAIT_REJECTED });
    video.submitWan.mockResolvedValueOnce("task_wan-fixture");

    await run()({ orbitId: orbit.id });

    expect(video.submit).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: orbit.id, status: "polling", updatedAt: orbit.updatedAt },
      data: expect.objectContaining({ status: "submitting", providerTaskId: null, pollAfter: null }),
    }));
    expect(video.submitWan).toHaveBeenCalledOnce();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "polling", providerTaskId: "task_wan-fixture" }),
    }));

    db.fittingOrbit.updateMany.mockResolvedValueOnce({ count: 0 });
    video.retrieve.mockResolvedValueOnce({ status: "failed", errorCode: ARK_VIDEO_PORTRAIT_REJECTED });
    await run()({ orbitId: orbit.id });
    expect(video.submitWan).toHaveBeenCalledOnce();
  });

  it("缺少 Wan 素材入口时保留方舟的肖像审核原因", async () => {
    configureWan();
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_ORIGIN", "");
    video.submit.mockRejectedValueOnce(new ArkHttpError(400, ARK_VIDEO_PORTRAIT_REJECTED));

    await run()({ orbitId: orbit.id });

    expect(video.submitWan).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: "INPUT_PORTRAIT_REVIEW" }),
    }));
  });

  it("自动 HTTPS 入口还未连接时保留可重试的取图错误", async () => {
    configureWan();
    vi.stubEnv("FITTING_ROOM_PROVIDER_MEDIA_ORIGIN", "auto");
    vi.stubEnv("API_PORT", "0");
    video.submit.mockRejectedValueOnce(new ArkHttpError(400, ARK_VIDEO_PORTRAIT_REJECTED));

    await run()({ orbitId: orbit.id });

    expect(video.submitWan).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: WAN_MEDIA_UNREACHABLE }),
    }));
  });

  it("方舟的通用请求拒绝不触发 Wan 后备", async () => {
    configureWan();
    video.submit.mockRejectedValueOnce(new ArkHttpError(400, "InvalidParameter"));

    await run()({ orbitId: orbit.id });

    expect(video.submitWan).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: "PROVIDER_REJECTED" }),
    }));
  });

  it("Wan 明确拒绝任务时标记失败，可由用户重新发起", async () => {
    configureWan();
    video.submit.mockRejectedValueOnce(new ArkHttpError(400, ARK_VIDEO_PORTRAIT_REJECTED));
    video.submitWan.mockRejectedValueOnce(new AmuxVideoError("Wan rejected the request", 400));

    await run()({ orbitId: orbit.id });

    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: "PROVIDER_REJECTED" }),
    }));
  });

  it("Wan 取图失败时保存素材入口错误且不再次提交", async () => {
    configureWan();
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "polling", providerTaskId: "task_wan-fixture" });
    video.retrieve.mockResolvedValueOnce({ status: "failed", errorCode: WAN_MEDIA_UNREACHABLE });

    await run()({ orbitId: orbit.id });

    expect(video.submit).not.toHaveBeenCalled();
    expect(video.submitWan).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: WAN_MEDIA_UNREACHABLE }),
    }));
  });

  it("提交回执不明时保持待核对，队列回放不重新生成", async () => {
    configureWan();
    video.submit.mockRejectedValue(new Error("timeout"));
    await run()({ orbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "needs_attention", errorCode: "SUBMISSION_UNKNOWN" }),
    }));
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "needs_attention" });
    await run()({ orbitId: orbit.id });
    expect(video.submit).toHaveBeenCalledOnce();
    expect(video.submitWan).not.toHaveBeenCalled();
  });

  it("恢复数据库里可续跑的记录并用稳定队列编号去重", async () => {
    db.fittingOrbit.findMany.mockResolvedValue([{ id: "queued-one" }, { id: "processing-one" }]);
    await run()({ recover: true });
    expect(queue.add).toHaveBeenCalledWith("orbit", { orbitId: "queued-one" },
      expect.objectContaining({ jobId: "orbit-queued-one" }));
    expect(queue.add).toHaveBeenCalledWith("orbit", { orbitId: "processing-one" },
      expect.objectContaining({ jobId: "orbit-processing-one" }));
  });

  function stageAtlasWithLostReceipt() {
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "processing", videoKey: "private/source.mp4" });
    vi.spyOn(frameProcessor, "prepareFittingOrbit").mockImplementationOnce(async (_clip, _calibration, store) => {
      await store("front", Buffer.from("front"));
      await store("0", Buffer.from("tile"));
      return { frameWidth: 32, frameHeight: 48, columns: 2, rows: 2, frameCount: 4, sheetCount: 1 };
    });
    db.fittingOrbit.updateMany.mockRejectedValueOnce(new Error("图集保存回执丢失"));
  }

  it("图集发布未提交时回收本次已写入的所有文件", async () => {
    stageAtlasWithLostReceipt();
    db.$queryRaw.mockResolvedValueOnce([{ manifest: null }]);
    await run()({ orbitId: orbit.id });
    expect(storage.put).toHaveBeenCalledTimes(2);
    expect(storage.delete.mock.calls).toEqual(storage.put.mock.calls.map(([key]) => [key]));
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", errorCode: "FRAME_PROCESSING_FAILED" }),
    }));
  });

  it("发布已提交但保存回执丢失时保留图集，不再尝试标记失败", async () => {
    stageAtlasWithLostReceipt();
    db.$queryRaw.mockImplementationOnce(async () => [{ manifest: db.fittingOrbit.updateMany.mock.calls[0]?.[0].data.manifest }]);
    await run()({ orbitId: orbit.id });
    expect(storage.delete).not.toHaveBeenCalled();
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      data: expect.objectContaining({ status: "ready" }),
    }));
  });

  it("发布和对账都丢失回执时保留可能已被引用的图集", async () => {
    stageAtlasWithLostReceipt();
    db.$queryRaw.mockRejectedValueOnce(new Error("数据库临时不可用"));
    await run()({ orbitId: orbit.id });
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("用原视频升级已发布的图集，制作失败时旧图集仍然可读", async () => {
    const old = { frameWidth: 32, frameHeight: 48, columns: 2, rows: 2, frameCount: 4, sheetCount: 1,
      foreground: "modnet-v1", atlasVersion: 2, atlasId: "985abbfe-4617-4a46-8e82-3e02221e34e5" } as const;
    const sheet = await sharp({ create: { width: 64, height: 96, channels: 3, background: "white" } }).webp().toBuffer();
    storage.get.mockResolvedValue(sheet).mockResolvedValueOnce(Buffer.from("original-video"));
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "ready", manifest: old, videoKey: "private/source.mp4" });
    const render = vi.spyOn(frameProcessor, "prepareFittingOrbit").mockImplementation(async (clip, calibration, store) => {
      expect(clip).toEqual(Buffer.from("original-video"));
      if (!("manifest" in calibration)) throw new Error("历史转台应沿用旧角度记录");
      expect(calibration.manifest).toEqual(old);
      expect(await calibration.publishedViews()).toHaveLength(4);
      await store("0", Buffer.from("tile"));
      throw new Error("模拟帧写入中断");
    });
    await expect(run()({ upgradeOrbitId: orbit.id })).rejects.toThrow("中断");
    expect(storage.get).toHaveBeenCalledWith(fittingOrbitFrameKey(orbit.id, "0", old.atlasId, old.atlasVersion));
    const stagedKey = storage.put.mock.calls[0]?.[0];
    expect(stagedKey).toEqual(expect.stringMatching(new RegExp(`/v${FITTING_ROOM_ATLAS_VERSION}/[\\da-f-]+/0\\.webp$`, "u")));
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(stagedKey);
    expect(db.fittingOrbit.updateMany).not.toHaveBeenCalled();
    render.mockResolvedValueOnce({ frameWidth: 786, frameHeight: 1178, columns: 2, rows: 2,
      frameCount: 4, sheetCount: 1, foreground: "modnet-v1" });
    await run()({ upgradeOrbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: orbit.id, status: "ready", updatedAt: orbit.updatedAt },
      data: expect.objectContaining({ manifest: expect.objectContaining({
        atlasVersion: FITTING_ROOM_ATLAS_VERSION, atlasId: expect.any(String), previousManifest: old,
        frameWidth: 786, frameHeight: 1178,
      }) }),
    }));
    expect(video.submit).not.toHaveBeenCalled();
    expect(video.retrieve).not.toHaveBeenCalled();
  });
});

describe("转台头部透明度", () => {
  const width = 256;
  const height = 320;
  const subject = { top: 30, bottom: 290 };
  const headPixel = (y: number, x: number) => y * width + x;

  function frame(damaged: boolean) {
    const rgba = Buffer.alloc(width * height * 4, 255);
    const alpha = Buffer.alloc(width * height);
    for (let y = 30; y < 80; y++) {
      for (let x = 111; x <= 145; x++) {
        const pixel = headPixel(y, x);
        rgba[pixel * 4] = x === 111 || x === 145 ? 120 : 218;
        alpha[pixel] = damaged && y >= 40 && x >= 121 && x <= 135 ? 28 : 255;
      }
    }
    for (let y = 80; y < 145; y++) {
      alpha.fill(255, headPixel(y, 100), headPixel(y, 157));
    }
    rgba[headPixel(54, 147) * 4] = 36;
    return { rgba, alpha };
  }

  it("从放大的人像抠图补回头部，保留原图透明度、软边和轮廓外的背景", async () => {
    const { rgba, alpha } = frame(true);
    const core = headPixel(54, 126);
    const sourceLimited = headPixel(55, 128);
    const softEdge = headPixel(54, 111);
    alpha[core] = 0;
    alpha[softEdge] = 0;
    rgba[sourceLimited * 4 + 3] = 170;
    const source = Buffer.from(rgba);
    const predict = vi.fn(async (crop: Buffer, w: number, h: number) => {
      const matte = Buffer.alloc(w * h);
      for (let i = 0; i < matte.length; i++) {
        const confidence = crop.readUInt8(i * 4);
        if (confidence === 120 || confidence === 218) matte[i] = confidence;
      }
      return matte;
    });

    await restoreFittingHead(rgba, alpha, width, height, subject, predict);

    expect(predict).toHaveBeenCalledOnce();
    expect(alpha[core]).toBe(255);
    expect(alpha[sourceLimited]).toBe(170);
    expect(alpha[softEdge]).toBe(120);
    expect(alpha[headPixel(54, 147)]).toBe(0);
    expect(rgba.equals(source)).toBe(true);
  });

  it("已完整的头部跳过再次抠图，局部抠图没有前景证据时保留原遮罩", async () => {
    const predict = vi.fn(async (_crop: Buffer, w: number, h: number) => Buffer.alloc(w * h));
    const intact = frame(false);
    await restoreFittingHead(intact.rgba, intact.alpha, width, height, subject, predict);
    expect(predict).not.toHaveBeenCalled();

    const damaged = frame(true);
    const previous = Buffer.from(damaged.alpha);
    await restoreFittingHead(damaged.rgba, damaged.alpha, width, height, subject, predict);
    expect(predict).toHaveBeenCalledTimes(2);
    expect(damaged.alpha.equals(previous)).toBe(true);
  });
});

describe("浅色鞋面透明度", () => {
  it("从浅色棚拍原像素恢复连着鞋面的缺口，保留鞋外地面和已有透明像素", async () => {
    const width = 128, height = 160;
    const rgba = Buffer.alloc(width * height * 4);
    const alpha = Buffer.alloc(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const leg = x >= 55 && x < 70 && y >= 10 && y < 140;
      const shoe = x >= 43 && x < 72 && y >= 139 && y < 152;
      rgba.set(leg ? [170, 163, 152, 255] : shoe ? [240, 235, 221, 255] : [247, 249, 246, 255], i * 4);
      alpha[i] = (leg || shoe) && !(x >= 49 && x < 61 && y >= 141 && y < 149) ? 255 : 0;
    }
    const hole = 145 * width + 54;
    rgba[(hole + 2) * 4 + 3] = 0;
    await restoreFittingFootwear(rgba, alpha, width, height);
    expect(alpha[hole]).toBe(255);
    expect(alpha[hole + 2]).toBe(0);
    expect(alpha[145 * width + 42]).toBe(0);
    expect(alpha[153 * width + 54]).toBe(0);
  });
});

describe("转台的正背面定位", () => {
  it("保留源视频像素，超出单帧上限时按原比例缩小", () => {
    expect(frameProcessor.fittingOrbitFrameSize(786, 1178)).toEqual({ frameWidth: 786, frameHeight: 1178 });
    expect(frameProcessor.fittingOrbitFrameSize(480, 720)).toEqual({ frameWidth: 480, frameHeight: 720 });
    expect(frameProcessor.fittingOrbitFrameSize(1440, 2160)).toEqual({ frameWidth: 1024, frameHeight: 1536 });
    expect(frameProcessor.fittingOrbitFrameSize(1920, 1080)).toEqual({ frameWidth: 1024, frameHeight: 576 });
  });
  it("以实际正面、两侧和背面为锚点，而不是假设视频匀速", () => {
    const anchors = frameProcessor.validateOrbitAnchors({ complete: true, frames: [3, 8, 14, 27, 35] }, 40);
    const progress = Array.from({ length: 40 }, (_, i) => i / 39);
    expect([0, 36, 72, 108].map(index => motionFrameIndex(progress, anchors, index, 144))).toEqual([3, 8, 14, 27]);
    expect(motionFrameIndex(progress, anchors, 143, 144)).toBeCloseTo(35);
  });

  it("完整侧面、背面和返程按实际转动取帧，中间的停顿不会占据一段角度", () => {
    const progress = Array.from({ length: 201 }, (_, i) => Math.max(0, Math.min(1, (i - 35) / 130)));
    const spans = progress.map(value => 8 + 20 * Math.abs(Math.cos(2 * Math.PI * value)));
    const anchors = silhouetteAnchors(progress, spans);
    expect(anchors?.map(i => Math.round((progress[i] ?? -1) * 4))).toEqual([0, 1, 2, 3, 4]);
    expect(silhouetteAnchors(progress, spans.map(() => 24))).toBeUndefined();
    const stationary = [0, 0, 0, 0, 0.25, 0.5, 0.75, 1];
    expect(motionFrameIndex(stationary, [0, 4, 5, 6, 7], 3, 16)).toBe(4);
  });

  it("提高已有转台分辨率时按衣物对齐原角度，棚景亮度变化不影响背面定位", async () => {
    const width = 64, height = 96;
    const colors = [[40, 90, 95], [65, 80, 104], [42, 96, 88], [67, 81, 85]];
    const anchors = [1, 6, 11, 16, 20];
    function view(color: number[], background: number) {
      const pixels = Buffer.alloc(width * height * 3, background);
      for (let y = 24; y < 62; y++) {
        for (let x = 23; x < 42; x++) pixels.set(color, (y * width + x) * 3);
      }
      return pixels;
    }
    const references = await Promise.all(colors.map(color => sharp(view(color, 255), {
      raw: { width, height, channels: 3 },
    }).png().toBuffer()));
    const frames = Array.from({ length: 21 }, (_, frame) => view(
      colors[anchors.indexOf(frame) % colors.length] ?? [155, 30, 190], 218,
    ));
    frames[18] = view([44, 92, 95], 255);
    expect(await matchPublishedViews(frames, references)).toEqual(anchors);
  });

  it("拒绝缺少背面或顺序错误的视频", () => {
    expect(() => frameProcessor.validateOrbitAnchors({ complete: false, frames: [] }, 40)).toThrow("完整");
    expect(() => frameProcessor.validateOrbitAnchors({ complete: true, frames: [3, 15, 10, 25, 37] }, 40)).toThrow("完整");
  });
});
