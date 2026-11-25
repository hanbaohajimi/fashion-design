// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AssistantReferencePicker } from "./AssistantReferencePicker";
import { AssistantReferenceViewer } from "./AssistantReferenceViewer";
import type { WorkflowGraph } from "./workflow-api";
import { indexAssistantReferences, referenceInspectionUrl } from "./assistant-reference-catalog";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
afterEach(cleanup);
const graph = {
  nodes: Array.from({ length: 18 }, (_, index) => ({
    id: `candidate-${index}`,
    type: "candidate",
    kind: "asset",
    title: index < 2 ? "同名风衣" : `方案 ${index}`,
    payload: {},
  })),
  edges: [],
} as unknown as WorkflowGraph;
function picker(ids: readonly string[] = []) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  const onAddMaterial = vi.fn();
  render(
    <AssistantReferencePicker
      graph={graph}
      selectedIds={ids}
      onApply={onApply}
      onClose={onClose}
      onAddMaterial={onAddMaterial}
    />,
  );
  return { onApply, onClose, onAddMaterial };
}

it("区分同名对象，搜索不会丢失已选引用，确认前不提交", () => {
  const { onApply } = picker();
  fireEvent.click(
    screen.getByRole("checkbox", { name: "同名风衣（2） 设计图" }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "搜索项目对象" }), {
    target: { value: "方案 3" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "方案 3 设计图" }));
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "使用所选引用" }));
  expect(onApply).toHaveBeenCalledWith(["candidate-1", "candidate-3"]);
});

it("16 项时说明上限，取消选择后允许添加", () => {
  const { onApply } = picker(graph.nodes.slice(0, 16).map((node) => node.id));
  const next = screen.getByRole("checkbox", {
    name: "方案 17 设计图",
  }) as HTMLInputElement;
  expect(next.disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain(
    "请先取消一项再添加",
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "方案 2 设计图" }));
  expect(next.disabled).toBe(false);
  fireEvent.click(next);
  fireEvent.click(screen.getByRole("button", { name: "使用所选引用" }));
  const ids = onApply.mock.calls[0]?.[0] as string[];
  expect(ids).toHaveLength(16);
  expect(ids).toContain("candidate-17");
  expect(ids).not.toContain("candidate-2");
});

it("取消不改变引用，去添加素材有明确回调", () => {
  const { onApply, onClose, onAddMaterial } = picker();
  fireEvent.click(screen.getByRole("checkbox", { name: "方案 2 设计图" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "去添加素材" }));
  expect(onAddMaterial).toHaveBeenCalledOnce();
});

it("过滤已删除对象，不将失效 id 发送给助手", () => {
  const { onApply } = picker(["deleted", "candidate-0"]);
  fireEvent.click(screen.getByRole("button", { name: "使用所选引用" }));
  expect(onApply).toHaveBeenCalledWith(["candidate-0"]);
});

it("不把视频和音频作为尚未支持的视觉输入提供给助手", () => {
  const mediaGraph = {
    ...graph,
    nodes: [...graph.nodes,
      { id: "video-result", kind: "asset", type: "media", title: "视频成片", payload: { mediaKind: "video" } },
      { id: "audio-result", kind: "asset", type: "media", title: "服装秀配乐", payload: { mediaKind: "audio" } },
    ],
  } as unknown as WorkflowGraph;
  const onApply = vi.fn();
  render(<AssistantReferencePicker graph={mediaGraph} selectedIds={[]} onApply={onApply} onClose={vi.fn()} onAddMaterial={vi.fn()} />);
  expect(screen.queryByRole("checkbox", { name: /视频成片/ })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /服装秀配乐/ })).toBeNull();
});

it("保留设计工具作为助手引用", () => {
  const toolGraph = {
    ...graph,
    nodes: [
      ...graph.nodes,
      {
        id: "tool-design",
        kind: "tool",
        type: "generate_design",
        title: "版型搭配建议",
        payload: {},
      },
    ],
  } as unknown as WorkflowGraph;
  const onApply = vi.fn();
  render(
    <AssistantReferencePicker
      graph={toolGraph}
      selectedIds={[]}
      onApply={onApply}
      onClose={vi.fn()}
      onAddMaterial={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText("设计工具（1）"));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "版型搭配建议 设计工具" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "使用所选引用" }));

  expect(onApply).toHaveBeenCalledWith(["tool-design"]);
});

it("长项目分批呈现，完整目录仍可按同名编号、来源文件和正文交叉检索", () => {
  const unit = graph.nodes[0];
  if (!unit) throw new Error("缺少测试对象");
  const nodes = Array.from({ length: 150 }, (_, index) => ({ ...unit, id: String(index), title: `草案 ${index}` }));
  const items = [...nodes, { ...unit, id: "later-a", title: "秋装样片", createdAt: "2026-11-01",
    payload: { sourceName: "面料规格-A17.png" } }, { ...unit, id: "later-b", title: "秋装样片", createdAt: "2026-11-02",
    payload: { sourceName: "外套背面-B23.png" } }, { ...unit, id: "note", type: "reference_text" as const,
    title: "打样核对", payload: { text: "复核海军蓝滚边辅料" } }, { ...unit, id: "tool", type: "generate_design" as const,
    kind: "tool" as const, title: "秋装搭配", payload: {} }];
  const apply = vi.fn();
  render(<AssistantReferencePicker graph={{ ...graph, nodes: items }} selectedIds={[]} onApply={apply} onAddMaterial={vi.fn()} onClose={vi.fn()} />);
  const search = screen.getByRole("textbox", { name: "搜索项目对象" });
  expect(screen.getAllByRole("checkbox")).toHaveLength(40);
  fireEvent.click(screen.getByRole("button", { name: "显示更多素材" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(80);
  const find = (value: string) => fireEvent.change(search, { target: { value } });
  find("秋装样片(2)");
  fireEvent.click(screen.getByRole("checkbox", { name: "秋装样片（2） 设计图" }));
  find("A17 设计图");
  fireEvent.click(screen.getByRole("checkbox", { name: "秋装样片（1） 设计图" }));
  find("滚边 文字素材");
  fireEvent.click(screen.getByRole("checkbox", { name: "打样核对 文字素材" }));
  find("搭配 设计工具");
  expect(screen.getByRole("checkbox", { name: "秋装搭配 设计工具" })).toBeTruthy();
  expect(screen.queryByText("没有匹配的项目对象。")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "已选引用 3" }));
  expect(screen.getAllByRole("checkbox").map(input => input.getAttribute("data-reference-choice"))).toEqual(["later-b", "later-a", "note"]);
  fireEvent.click(screen.getByRole("button", { name: "查看打样核对" }));
  expect(within(screen.getByRole("dialog", { name: "查看打样核对" })).getByText("复核海军蓝滚边辅料")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "使用所选引用" }));
  expect(apply).toHaveBeenCalledWith(["later-b", "later-a", "note"]);
});

it("同一节点已有原图端点时核对原文件，未知历史地址和 HEIC 的可读预览保留", () => {
  const node = graph.nodes[0];
  if (!node) throw new Error("缺少测试对象");
  expect(referenceInspectionUrl({ ...node, payload: { assetId: "look/old" } })).toBe("/api/design-assets/look%2Fold/content");
  expect(referenceInspectionUrl({ ...node, payload: { fileAssetId: "file-b", imageUrl: "/api/files/file-b/thumbnail/1024" } })).toBe("/api/files/file-b/content");
  expect(referenceInspectionUrl({ ...node, payload: { fileAssetId: "file-b", sourceName: "sample.heic" } })).toBe("/api/files/file-b/thumbnail/1024");
  expect(referenceInspectionUrl({ ...node, payload: { assetId: "new", imageUrl: "/archive/original.webp" } })).toBe("/archive/original.webp");
  const palette = indexAssistantReferences([{ ...node, type: "swatch", payload: { colors: [{ hex: "#516650", name: "苔绿" }] } }]);
  expect(palette[0]?.detail).toBe("苔绿 #516650");
});

it("已加入的原图读取失败时仅显示同一文件的预览图，能明确重试原图", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const sample = graph.nodes[0];
  if (!sample) throw new Error("缺少测试对象");
  const node = { ...sample, title: "藏蓝长外套", type: "reference_image" as const,
    payload: { fileAssetId: "look", sourceName: "A17.png", imageUrl: "/api/files/look/thumbnail/1024" } };
  render(<AssistantReferenceViewer node={node} projectId="project" onClose={vi.fn()} />);
  const img = () => screen.getByRole("img", { name: "藏蓝长外套" });
  expect(img().getAttribute("src")).toBe("/api/files/look/content");
  fireEvent.error(img());
  expect(img().getAttribute("src")).toBe("/api/files/look/thumbnail/1024");
  expect(screen.getByText("原图暂未载入，当前使用预览图")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "原始大小" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试原图" }));
  expect(img().getAttribute("src")).toBe("/api/files/look/content");
});
