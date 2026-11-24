/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { DesignPathView } from "@fashion/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesignPathPanel } from "./DesignPathPanel";

const mocks = vi.hoisted(() => ({
  fetchDesignPath: vi.fn(),
}));
vi.mock("./generation-api", () => mocks);
const path: DesignPathView = {
  assetId: "current",
  incomplete: false,
  steps: [
    {
      id: "step-root",
      version: 1,
      actor: "manual",
      tool: "t2i",
      intent: "原始设计",
      sources: [],
      constraints: {
        palette: [],
        notes: ["原始设计条件"],
        avoidLabels: [],
        fabricTerms: [],
      },
      parameters: {},
      createdAt: "2026-10-10T01:00:00Z",
      status: "succeeded",
      snapshotAvailable: true,
      conversationId: null,
      outputs: [
        {
          id: "root",
          url: "/root.png",
          thumbnailUrl: null,
          parentAssetId: null,
        },
      ],
    },
    {
      id: "step-current",
      version: 1,
      actor: "agent",
      tool: "i2i",
      intent: "调整袖口",
      sources: [
        {
          elementId: "root",
          assetId: "root",
          role: "edit_source",
          title: "原方案",
        },
      ],
      constraints: {
        palette: ["#112233"],
        notes: ["保留宽松袖型"],
        avoidLabels: [],
        fabricTerms: [],
      },
      parameters: { prompt: "revised cuffs" },
      createdAt: "2026-10-10T02:00:00Z",
      status: "succeeded",
      snapshotAvailable: true,
      conversationId: "conversation-a",
      outputs: [
        {
          id: "current",
          url: "/current.png",
          thumbnailUrl: null,
          parentAssetId: "root",
        },
      ],
    },
  ],
};

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <DesignPathPanel assetId="current" />
    </QueryClientProvider>,
  );
}
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchDesignPath.mockResolvedValue(path);
});

describe("DesignPathPanel", () => {
  it("可切换原图来源和当时记录的设计条件", async () => {
    renderPanel();
    await screen.findByText("保留宽松袖型");
    expect(screen.getByText("#112233")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "设计师决策" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "原方案" }));
    expect(
      within(screen.getByRole("region", { name: "步骤详情" })).getByText(
        "原始设计条件",
      ),
    ).toBeTruthy();
  });

  it("读取失败后可以重试来源", async () => {
    mocks.fetchDesignPath.mockRejectedValueOnce(new Error("读取失败"));
    renderPanel();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await screen.findByText("保留宽松袖型");
  });
});
