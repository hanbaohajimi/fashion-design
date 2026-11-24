import type { AmuxClaudeJsonClient } from "@fashion/ai";
import type { PrismaClient } from "@fashion/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFittingRoomProcessor } from "./fitting-room.processor";
import * as frameProcessor from "./fitting-room-frames";
import { motionFrameIndex, silhouetteAnchors } from "./fitting-orbit-motion";
import { restoreFittingFootwear } from "../../../../packages/ai/src/fitting-footwear";

describe("试衣间转台队列", () => {
  const orbit = {
    id: "test-orbit", status: "queued", prompt: "完整环绕一周", frontAssetId: "front-1", frontObjectKey: "private/front.png",
    providerTaskId: null, submittedAt: null, pollAfter: null, updatedAt: new Date(),
  };
  const db = { fittingOrbit: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) } };
  const storage = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
  const video = { submit: vi.fn(), retrieve: vi.fn(), download: vi.fn() };
  const queue = { add: vi.fn() };
  const run = () => createFittingRoomProcessor(
    db as unknown as PrismaClient, storage, video, {} as AmuxClaudeJsonClient, queue,
  );

  beforeEach(() => {
    vi.clearAllMocks();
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

  it("提交回执不明时保持待核对，队列回放不重新生成", async () => {
    video.submit.mockRejectedValue(new Error("timeout"));
    await run()({ orbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "needs_attention", errorCode: "SUBMISSION_UNKNOWN" }),
    }));
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "needs_attention" });
    await run()({ orbitId: orbit.id });
    expect(video.submit).toHaveBeenCalledOnce();
  });

  it("恢复数据库里可续跑的记录并用稳定队列编号去重", async () => {
    db.fittingOrbit.findMany.mockResolvedValue([{ id: "queued-one" }, { id: "processing-one" }]);
    await run()({ recover: true });
    expect(queue.add).toHaveBeenCalledWith("orbit", { orbitId: "queued-one" },
      expect.objectContaining({ jobId: "orbit-queued-one" }));
    expect(queue.add).toHaveBeenCalledWith("orbit", { orbitId: "processing-one" },
      expect.objectContaining({ jobId: "orbit-processing-one" }));
  });

  it("用原视频升级已发布的图集，制作失败时旧图集仍然可读", async () => {
    const old = { frameWidth: 32, frameHeight: 48, columns: 2, rows: 2, frameCount: 4, sheetCount: 1, foreground: "modnet-v1" } as const;
    db.fittingOrbit.findFirst.mockResolvedValue({ ...orbit, status: "ready", manifest: old, videoKey: "private/source.mp4" });
    const render = vi.spyOn(frameProcessor, "prepareFittingOrbit").mockImplementation(async (_clip, calibration, store) => {
      expect(calibration).toMatchObject({ manifest: old });
      await store("0", Buffer.from("tile"));
      throw new Error("模拟帧写入中断");
    });
    await expect(run()({ upgradeOrbitId: orbit.id })).rejects.toThrow("中断");
    expect(storage.delete).toHaveBeenCalledWith(expect.stringMatching(/\/v2\/[\da-f-]+\/0\.webp$/u));
    expect(db.fittingOrbit.updateMany).not.toHaveBeenCalled();
    render.mockResolvedValueOnce(old);
    await run()({ upgradeOrbitId: orbit.id });
    expect(db.fittingOrbit.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: orbit.id, status: "ready", updatedAt: orbit.updatedAt },
      data: expect.objectContaining({ manifest: expect.objectContaining({ atlasVersion: 2, atlasId: expect.any(String), previousAtlas: "cutout" }) }),
    }));
    expect(video.submit).not.toHaveBeenCalled();
    expect(video.retrieve).not.toHaveBeenCalled();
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

  it("拒绝缺少背面或顺序错误的视频", () => {
    expect(() => frameProcessor.validateOrbitAnchors({ complete: false, frames: [] }, 40)).toThrow("完整");
    expect(() => frameProcessor.validateOrbitAnchors({ complete: true, frames: [3, 15, 10, 25, 37] }, 40)).toThrow("完整");
  });
});
