import { expect, it } from "vitest";
import { runwayMediaFixture, runwayRunFixture } from "./runway-test-fixtures";
import { runwayShotReview } from "./runway-shot-review";

const first = runwayMediaFixture("try-a", "tryon");
const second = runwayMediaFixture("try-b", "tryon");
const base = runwayRunFixture();
const review = runwayRunFixture({ stage: "tryon", state: {
  mediaByStage: { tryon: [first.id, second.id] },
  pairings: [{ modelMediaId: "model-b", clothMediaId: "cloth-a" }, { modelMediaId: "model-a", clothMediaId: "cloth-b" }],
}, media: [...base.media, first, second], pendingInput: {
  kind: "confirm", interruptId: "review-1", stage: "tryon", message: "", mediaIds: [first.id, second.id],
} });

it("试衣使用该出场已确认的模特和服装 ID，空缺不改变其余出场编号", () => {
  const current = runwayShotReview(review, "tryon");
  expect(current.complete).toBe(true);
  expect(current.sources(1).map(item => item.media?.id)).toEqual(["model-a", "cloth-b"]);
  const partial = runwayShotReview({ ...review, state: { ...review.state, mediaByStage: { tryon: [null, second.id] } } }, "tryon");
  expect(partial.complete).toBe(false);
  expect(partial.rows.map(row => [row.slot, row.media.id])).toEqual([[1, second.id]]);
});

it("无槽位的旧记录仅展示审核清单中的原图，不能按序猜配对来源", () => {
  const legacy = runwayShotReview({ ...review, state: { pairings: review.state.pairings } }, "tryon");
  expect(legacy.complete).toBe(true);
  expect(legacy.sources(0)).toEqual([]);
  const missing = runwayShotReview({ ...review, state: {}, pendingInput: {
    kind: "confirm", interruptId: "empty", stage: "tryon", message: "",
  } }, "tryon");
  expect(missing.complete).toBe(false);
});

it("分镜对照对应槽位的试衣与背景，不以历史同类文件推测缺失项", () => {
  const board = runwayMediaFixture("story-b", "storyboard");
  const run = runwayRunFixture({ stage: "storyboard", state: { mediaByStage: {
    storyboard: [null, board.id], tryon: [first.id, second.id], background: ["absent"],
  } }, media: [first, second, board, runwayMediaFixture("old-bg", "background")],
  pendingInput: { stage: "storyboard", kind: "confirm", interruptId: "story-review", message: "", mediaIds: [board.id] } });
  expect(runwayShotReview(run, "storyboard").sources(1).map(item => item.media?.id)).toEqual([second.id, undefined]);
});
