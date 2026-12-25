// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FittingRoomSummary, WardrobeCategory, WardrobeItemView, WardrobeRevisionView } from "@fashion/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FittingRoomWorkspace } from "./FittingRoomWorkspace";
import { fittingRoomApi } from "./fitting-room-api";

vi.mock("./fitting-room-api", () => ({
  fittingRoomApi: {
    summary: vi.fn(), models: vi.fn(), front: vi.fn(), tryOn: vi.fn(), boundModel: vi.fn(), bindModel: vi.fn(),
  },
}));
vi.mock("./fitting-room-state", async importOriginal => ({
  ...await importOriginal<typeof import("./fitting-room-state")>(),
  fittingSelectionHash: async () => "selection",
}));

const defaultModel = { id: "default", name: "默认模特", url: "/model", thumbnailUrl: "/thumbnail" };
function piece(name: string, category: WardrobeCategory): WardrobeItemView {
  const revision: WardrobeRevisionView = {
    id: category + "-revision", itemId: category, version: 1, createdAt: "2026-01-01T00:00:00Z",
    name, category, sourceAssetId: category, assetId: category, display: "hanger", anchor: { x: .5, y: .1 },
    reviewed: true, sourceKind: "isolated", generatedCompletion: false, url: "/" + category,
  };
  return { id: category, name, projectId: "project", archived: false, version: 1, currentRevision: revision, revisions: [revision] };
}

function openRoom(accountId: string, changes: Partial<FittingRoomSummary> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  vi.mocked(fittingRoomApi.summary).mockResolvedValue({
    projectId: "project", canEdit: true, capabilities: { front: true, orbit: true },
    items: [piece("衬衫", "top"), piece("羊毛外套", "outerwear"), piece("长裙", "onepiece"), piece("手提包", "bag")],
    defaultModel, outfits: [], presetModels: [], ...changes,
  });
  vi.mocked(fittingRoomApi.front).mockResolvedValue(null);
  vi.mocked(fittingRoomApi.models).mockResolvedValue({ items: [], nextCursor: null });
  render(
    <QueryClientProvider client={client}>
      <FittingRoomWorkspace accountId={accountId} projectId="project" canEdit initialUsage="garment" onCloseSource={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("直接选搭前三件单品，打开完整衣橱后数量跟随品类，操作不自动试穿", async () => {
  openRoom("quick-pick");
  const choices = await screen.findByRole("group", { name: "从项目衣橱快速搭配" });
  expect(within(choices).getAllByRole("button")).toHaveLength(3);
  expect(within(choices).queryByText("手提包")).toBeNull();
  fireEvent.click(within(choices).getByText("羊毛外套"));
  expect(screen.getByText("已选 1 件单品")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "当前搭配" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "试穿这套" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "打开项目衣橱" }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "项目衣橱" }));
  expect(screen.getByText("4 件单品")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "配饰" }));
  expect(screen.getByText("1 件单品")).toBeTruthy();
  expect(screen.getByText("手提包")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "当前搭配" }));
  fireEvent.click(screen.getByRole("button", { name: /试衣模特.*更换/ }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "模特" }));
  expect(fittingRoomApi.bindModel).not.toHaveBeenCalled();
  expect(fittingRoomApi.tryOn).not.toHaveBeenCalled();
});

it("只读项目仍可重读原模特，不允许更换、添加或发起试穿", async () => {
  const model = { ...defaultModel, id: "chosen", name: "原模特" };
  vi.mocked(fittingRoomApi.boundModel).mockRejectedValueOnce(new Error("读取失败")).mockResolvedValue(model);
  openRoom("read-only", { canEdit: false, lastTryOn: { modelId: model.id, items: [], layeringConfirmed: false } });
  await screen.findByRole("alert");
  expect(screen.queryByText("使用默认模特")).toBeNull();
  expect(screen.getByRole("button", { name: "衬衫" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await screen.findByAltText("原模特参考图");
  expect(screen.getByRole("button", { name: "从项目中添加单品" })).toHaveProperty("disabled", true);
  expect(fittingRoomApi.bindModel).not.toHaveBeenCalled();
  expect(fittingRoomApi.tryOn).not.toHaveBeenCalled();
});
