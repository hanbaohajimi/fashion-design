import { describe, expect, it } from "vitest";
import { creationReferenceNumbers, emptyCanvasCreationDraft, missingReferenceMark, numberCreationDraft, renumberDiscussion } from "@fashion/shared";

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
