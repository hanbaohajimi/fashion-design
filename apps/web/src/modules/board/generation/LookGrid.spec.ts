/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveGarmentType } from "./LookGrid";
import { LookGrid } from "./LookGrid";
import type { CollectionLook } from "./collection-types";
import { shouldCreateGenerationPlaceholder } from "./generation-types";

const mocks = vi.hoisted(() => ({
  createCollectionLook: vi.fn(),
  fetchGenerationTask: vi.fn(),
}));

vi.mock("./collection-api", () => ({
  createCollectionLook: mocks.createCollectionLook,
}));

vi.mock("./generation-api", () => ({ fetchGenerationTask: mocks.fetchGenerationTask }));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ session: { user: { id: "designer" } } }),
}));

vi.mock("../../../observability/analytics", () => ({
  captureAnalytics: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
});
afterEach(cleanup);

describe("resolveGarmentType", () => {
  it("返回用户选择的标准服装类型", () => {
    expect(resolveGarmentType("dress", "")).toEqual({
      code: "dress",
      label: "连衣裙",
    });
  });

  it("仅接受填写了名称的自定义服装类型", () => {
    expect(resolveGarmentType("custom", "  披肩  ")).toEqual({
      code: "custom",
      label: "披肩",
    });
    expect(resolveGarmentType("custom", "   ")).toBeNull();
  });
});

describe("shouldCreateGenerationPlaceholder", () => {
  it.each(["queued", "running"] as const)(
    "%s 任务尚无画布形状时创建占位图",
    (status) => {
      expect(shouldCreateGenerationPlaceholder(status, false)).toBe(true);
    },
  );

  it.each(["failed", "moderation_failed", "canceled", "succeeded"] as const)(
    "用户删除 %s 任务的占位图后不再重新创建",
    (status) => {
      expect(shouldCreateGenerationPlaceholder(status, false)).toBe(false);
    },
  );

  it("终态任务的占位图仍存在时继续同步状态", () => {
    expect(shouldCreateGenerationPlaceholder("failed", true)).toBe(true);
  });
});

describe("LookGrid", () => {
  it("按分析状态展示最近的有效分数，等待、重算和失败的款图仍然可用", () => {
    const { props, rerender } = mountLook();
    const base: CollectionLook = {
      analysisStatus: "ready", assetId: "look", garmentType: { code: "dress", label: "连衣裙" },
      isHero: false, ordinal: 2, similarityScore: -0.25, slotKey: null, thumbnailUrl: null,
      url: "/look.png", variationAxis: "garmentType", warningIgnored: false,
    };
    const show = (changes: Partial<CollectionLook>) => rerender(createElement(LookGrid, {
      ...props, consistency: { ...props.consistency, looks: [{ ...base, ...changes }] },
    }));
    show({});
    expect(screen.getByText("最低参考相似度 −0.25")).toBeTruthy();
    show({ similarityScore: 0 });
    expect(screen.getByText("最低参考相似度 0.00")).toBeTruthy();
    for (const [analysisStatus, label] of [
      ["pending", "参考相似度待分析"], ["running", "正在计算参考相似度"], ["failed", "参考相似度分析失败，款图已保留"],
    ] as const) {
      show({ analysisStatus });
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.getByText("上次最低参考相似度 −0.25")).toBeTruthy();
      expect(screen.queryByText("最低参考相似度 −0.25")).toBeNull();
      expect(screen.getByRole("img", { name: "连衣裙" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "生成" })).toHaveProperty("disabled", false);
    }
    show({ similarityScore: null });
    expect(screen.getByText("暂无可比较的参考相似度")).toBeTruthy();
  });

  it("只跟踪本次扩展款任务，生成完成后刷新款式", async () => {
    mocks.createCollectionLook.mockResolvedValue("task-look-1");
    mocks.fetchGenerationTask.mockResolvedValue({
      error: null,
      id: "task-look-1",
      status: "succeeded",
    });
    const beforeGenerate = vi.fn().mockResolvedValue(undefined);
    const onRefresh = vi.fn().mockResolvedValue({
      looks: [
        {
          analysisStatus: "ready",
          assetId: "asset-hero",
          garmentType: { code: "jacket", label: "夹克" },
          isHero: true,
          ordinal: 1,
          similarityScore: null,
          slotKey: null,
          thumbnailUrl: "https://assets.example/hero.png",
          url: "https://assets.example/hero.png",
          variationAxis: null,
          warningIgnored: false,
        },
        {
          analysisStatus: "ready",
          assetId: "asset-look-1",
          garmentType: { code: "dress", label: "连衣裙" },
          isHero: false,
          ordinal: 2,
          similarityScore: 0.8,
          get slotKey() { return mocks.createCollectionLook.mock.lastCall?.[4]; },
          thumbnailUrl: "https://assets.example/look-1.png",
          url: "https://assets.example/look-1.png",
          variationAxis: "garmentType",
          warningIgnored: false,
        },
      ],
      referenceLabel: "参考相似度",
    });

    render(
      createElement(LookGrid, {
        beforeGenerate,
        collectionId: "collection-1",
        consistency: {
          looks: [
            {
              analysisStatus: "ready",
              assetId: "asset-hero",
              garmentType: { code: "jacket", label: "夹克" },
              isHero: true,
              ordinal: 1,
              similarityScore: null,
              slotKey: null,
              thumbnailUrl: "https://assets.example/hero.png",
              url: "https://assets.example/hero.png",
              variationAxis: null,
              warningIgnored: false,
            },
          ],
          referenceLabel: "参考相似度",
        },
        onRefresh,
        sourceGarmentType: { code: "jacket", label: "夹克" },
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "服装类型" }));
    fireEvent.click(screen.getByRole("option", { name: "连衣裙" }));
    fireEvent.click(screen.getByRole("button", { name: "生成" }));

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledOnce();
    });
    expect(beforeGenerate).toHaveBeenCalledOnce();
    expect(mocks.createCollectionLook).toHaveBeenCalledWith(
      "collection-1",
      "garmentType",
      undefined,
      { code: "dress", label: "连衣裙" },
      expect.stringMatching(/^manual-/u),
      expect.any(String),
      expect.any(AbortSignal),
    );
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(mocks.fetchGenerationTask).toHaveBeenCalledWith("task-look-1", expect.any(AbortSignal));
    expect(mocks.fetchGenerationTask.mock.invocationCallOrder[0]).toBeLessThan(
      onRefresh.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  function mountLook() {
    const props = {
      beforeGenerate: vi.fn().mockResolvedValue(undefined),
      collectionId: "collection-retry",
      consistency: { looks: [], referenceLabel: "参考相似度" as const },
      onRefresh: vi.fn().mockImplementation(async () => ({ looks: [{ slotKey: mocks.createCollectionLook.mock.lastCall?.[4] }], referenceLabel: "参考相似度" })),
      onSubmitted: vi.fn().mockResolvedValue(undefined),
      sourceGarmentType: null,
    };
    return { ...render(createElement(LookGrid, props)), props };
  }

  it("重开工作台后重试丢回执的提交，复用原任务槽位与幂等键", async () => {
    mocks.createCollectionLook.mockRejectedValueOnce(new Error("连接中断")).mockResolvedValue("receipt");
    mocks.fetchGenerationTask.mockResolvedValue({ id: "receipt", status: "succeeded" });
    const first = mountLook();
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    await screen.findByRole("button", { name: "重试提交" });
    const submission = mocks.createCollectionLook.mock.calls[0];
    first.unmount();
    mountLook();
    const retry = await screen.findByRole("button", { name: "重试提交" });
    expect(mocks.createCollectionLook).toHaveBeenCalledOnce();
    expect(mocks.fetchGenerationTask).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "生成" });
    expect(mocks.createCollectionLook.mock.calls[1]?.slice(0, 6)).toEqual(submission?.slice(0, 6));
    expect(submission?.[4]).toBe(`manual-${submission?.[5]}`);
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    await waitFor(() => expect(mocks.createCollectionLook).toHaveBeenCalledTimes(3));
    expect(mocks.createCollectionLook.mock.calls[2]?.[5]).not.toBe(submission?.[5]);
  });

  it("已受理后读取进度中断，重开自动读取原任务，明确失败后才可重新生成", async () => {
    mocks.createCollectionLook.mockResolvedValue("existing");
    mocks.fetchGenerationTask.mockRejectedValueOnce(new Error("断线")).mockResolvedValue({
      id: "existing", status: "failed", error: { message: "生成失败，请重试" },
    });
    const first = mountLook();
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    await screen.findByRole("button", { name: "刷新生成结果" });
    expect(mocks.fetchGenerationTask).toHaveBeenCalledWith("existing", expect.any(AbortSignal));
    expect(first.props.onSubmitted).toHaveBeenCalledOnce();
    first.unmount();
    const second = mountLook();
    await screen.findByText("生成失败，请重试");
    expect(mocks.createCollectionLook).toHaveBeenCalledOnce();
    expect(second.props.onSubmitted).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "生成" })).toBeTruthy();
  });

  it("已有任务只在扩展页可见时恢复，离开时忽略迟到的完成回执", async () => {
    let reply!: (task: object) => void;
    mocks.createCollectionLook.mockResolvedValue("watch");
    mocks.fetchGenerationTask.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
      .mockResolvedValue({ id: "watch", status: "succeeded" });
    const panel = mountLook();
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    await waitFor(() => expect(mocks.fetchGenerationTask).toHaveBeenCalledOnce());
    const signal = mocks.fetchGenerationTask.mock.calls[0]?.[1] as AbortSignal;
    panel.rerender(createElement(LookGrid, { ...panel.props, active: false }));
    expect(signal.aborted).toBe(true);
    await act(() => reply({ id: "watch", status: "succeeded" }));
    expect(panel.props.onRefresh).not.toHaveBeenCalled();
    panel.rerender(createElement(LookGrid, { ...panel.props, active: true }));
    await waitFor(() => expect(panel.props.onRefresh).toHaveBeenCalledOnce());
    expect(mocks.fetchGenerationTask).toHaveBeenCalledTimes(2);
  });

  it("既有会话里非默认款式的回执自动恢复，款式未同步时保留原任务", async () => {
    const key = JSON.stringify(["collection-look", "designer", "collection-retry", "dress", "连衣裙"]);
    sessionStorage.setItem(key, JSON.stringify({ requestId: "original", taskId: "look-old" }));
    mocks.fetchGenerationTask.mockResolvedValue({ id: "look-old", status: "succeeded" });
    const panel = mountLook();
    panel.props.onRefresh.mockResolvedValueOnce({ looks: [], referenceLabel: "参考相似度" })
      .mockResolvedValueOnce({ looks: [{ slotKey: "manual-original" }], referenceLabel: "参考相似度" });
    await screen.findByText("扩展款已生成，系列列表尚未同步。请刷新生成结果。");
    expect(screen.getByRole("button", { name: "服装类型" }).textContent).toContain("连衣裙");
    expect(sessionStorage.getItem(key)).toContain("look-old");
    fireEvent.click(screen.getByRole("button", { name: "刷新生成结果" }));
    await screen.findByRole("button", { name: /^生成$/u });
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(panel.props.onRefresh).toHaveBeenCalledTimes(2);
    expect(mocks.fetchGenerationTask).toHaveBeenCalledOnce();
    expect(mocks.createCollectionLook).not.toHaveBeenCalled();
  });
});
