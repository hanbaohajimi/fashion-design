import { describe, expect, it } from "vitest";
import { creationReferenceNumbers, emptyCanvasCreationDraft, missingReferenceMark, numberCreationDraft, renumberDiscussion } from "@fashion/shared";
import { removeRejectedConnection } from "./creation-reference";

describe("按实际素材身份维护引用编号", () => {
  it("重排多位编号不会级联替换，未使用的编号和普通文字保持原文", () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(i));
    expect(renumberDiscussion("图12参考图2；图20", ids, ids.slice(1))).toBe("图11参考图1；图20");
  });
  it("旧草稿按原输入恢复绑定，图和文字分别编号，已移除引用必须显式补选", () => {
    const inputs = [{ id: "a", nodeId: "a", assetId: "aa" }, { id: "t", nodeId: "t" }, { id: "b", nodeId: "b", assetId: "bb" }];
    const labels = (items: typeof inputs) => creationReferenceNumbers(items, i => Boolean(i.assetId));
    const draft = { ...emptyCanvasCreationDraft(), prompt: "图2沿用素材2和图1", inputs };
    const next = numberCreationDraft({ ...draft, inputs: inputs.slice(1) }, labels(inputs.slice(1)), labels(inputs));
    expect(next.prompt).toBe(`图1沿用素材1和${missingReferenceMark}`);
    expect(next.promptReferences).toEqual({ 图1: "b", 素材1: "t" });
    expect(numberCreationDraft(next, labels(inputs.slice(1)))).toEqual(next);
  });
});

it("连线被服务端拒绝时只撤回该输入，保留后来文字并按身份修复其余引用", () => {
  const graph = { projectId: "project", revision: 1, layoutRevision: 1, nodes: [], edges: [] };
  const draft = {
    ...emptyCanvasCreationDraft(), prompt: "图2沿用图1的领口", basedOnInputId: "rejected",
    inputs: [{ id: "rejected", assetId: "coat", nodeId: "a" }, { id: "later", assetId: "wool", nodeId: "b" }],
  };
  const kept = removeRejectedConnection(draft, "rejected", graph, []);
  expect(kept).toMatchObject({
    inputs: [draft.inputs[1]], basedOnInputId: null, prompt: `图1沿用${missingReferenceMark}的领口`,
    promptReferences: { 图1: "later" },
  });
  expect(removeRejectedConnection(kept, "rejected", graph, [])).toBe(kept);
});
