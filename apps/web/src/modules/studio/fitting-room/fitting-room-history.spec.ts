import { describe, expect, it } from "vitest";
import { fittingHistory, initialHistory } from "./fitting-room-history";
import {
  emptyFittingDraft,
  fittingDraftFrom,
  storedFittingDraft,
} from "./fitting-room-state";

const item = { revisionId: "first-shirt", layer: 0, wearNote: "" };
describe("试衣间场景历史", () => {
  it("读取旧草稿时补齐自然光和全身，保留衣物和模特", () => {
    const draft = fittingDraftFrom({
      items: [item],
      modelId: "person-a",
      name: "套装",
      layeringConfirmed: false,
      outfit: null,
    });
    if (!draft) throw new Error("旧草稿未能读取");
    expect(storedFittingDraft(emptyFittingDraft)).toEqual({
      items: [],
      modelId: "",
      name: "我的搭配",
      layeringConfirmed: false,
      outfit: null,
    });
    expect(draft).toMatchObject({
      items: [item],
      modelId: "person-a",
      grade: "daylight",
      framing: "full",
    });
    expect(
      fittingHistory(initialHistory, { kind: "restore", draft }).past,
    ).toHaveLength(0);
  });
  it("区分主动清空的搭配和没有本机草稿", () => {
    const cleared = storedFittingDraft(emptyFittingDraft, true);
    expect(cleared).not.toEqual(storedFittingDraft(emptyFittingDraft));
    expect(fittingDraftFrom(cleared)).toEqual(emptyFittingDraft);
    expect(fittingDraftFrom({ items: null })).toBeUndefined();
  });
  it("连续撤销、重做与分支编辑保留搭配顺序", () => {
    const picked = fittingHistory(initialHistory, {
      kind: "edit",
      update: (prior) => ({ ...prior, modelId: "person-a", items: [item] }),
    });
    const graded = fittingHistory(picked, {
      kind: "edit",
      update: (prior) => ({ ...prior, grade: "mono" }),
    });
    const back = fittingHistory(graded, { kind: "undo" });
    expect(back.present).toEqual(picked.present);
    expect(fittingHistory(back, { kind: "redo" }).present).toEqual(
      graded.present,
    );
    const changed = fittingHistory(back, {
      kind: "edit",
      update: (prior) => ({ ...prior, framing: "mid" }),
    });
    expect(changed.future).toHaveLength(0);
    expect(changed.present.items).toEqual([item]);
    expect(
      fittingHistory(changed, {
        kind: "edit",
        update: (prior) => ({ ...prior }),
      }),
    ).toBe(changed);
  });
  it("保存新版本后撤销取景不会恢复过期的套装版本", () => {
    const previous = {
      ...emptyFittingDraft,
      outfit: { id: "set", version: 1 },
    };
    const edited = fittingHistory(
      { ...initialHistory, present: previous },
      { kind: "edit", update: (prior) => ({ ...prior, grade: "blue" }) },
    );
    const saved = fittingHistory(edited, {
      kind: "saved",
      outfit: { id: "set", version: 2 },
      name: "已保存",
    });
    expect(
      fittingHistory(saved, { kind: "undo" }).present.outfit?.version,
    ).toBe(2);
  });
});
