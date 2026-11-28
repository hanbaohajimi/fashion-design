// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DraftScopeProvider } from "../../../components/drafts/use-persistent-draft";
import { draftRepository } from "../../../components/drafts/draft-repository";
import { previousBrushDraft, useImageMarkup } from "./use-image-markup";

afterEach(cleanup);
const size = { width: 600, height: 800 };
const mask = { ...size, brushRatio: .08, strokes: [{ lineWidth: 18, points: [{ x: 150, y: 200 }, { x: 300, y: 600 }] }] };
async function oldDraft(mode: string) {
  const scope = { accountId: crypto.randomUUID(), projectId: "project", editor: "board" };
  const key = (name: string) => JSON.stringify([scope.accountId, scope.projectId, scope.editor, `${name}:coat`]);
  await draftRepository.write({ key: key("image"), accountId: scope.accountId, baseline: "{}", value: { mode } }, 0);
  await draftRepository.write({ key: key("image-mask"), accountId: scope.accountId, baseline: "null", value: mask }, 0);
  return { scope, key };
}

it("按原图坐标将旧局部修改笔迹恢复为开放线条，成功保存后消费旧草稿", async () => {
  const { scope, key } = await oldDraft("inpaint");
  const hook = renderHook(() => useImageMarkup("coat", size), {
    wrapper: ({ children }) => <DraftScopeProvider scope={scope}>{children}</DraftScopeProvider>,
  });
  await waitFor(() => expect(hook.result.current.marks).toHaveLength(1));
  expect(hook.result.current.marks[0]).toMatchObject({ kind: "pen", points: [{ x: .25, y: .25 }, { x: .5, y: .75 }] });
  expect((await draftRepository.read(key("image-markup")))?.value).toEqual(hook.result.current.marks);
  expect(await draftRepository.read(key("image-mask"))).toBeUndefined();
  expect(await previousBrushDraft(scope, "coat", size, false)).toBeUndefined();
});

it("橡皮保留原蒙版，尺寸变化的旧选区也不会被套用在当前原图上", async () => {
  const eraser = await oldDraft("erase");
  const original = await oldDraft("inpaint");
  const otherSize = { width: 300, height: 400 };
  expect(await previousBrushDraft(eraser.scope, "coat", size, true)).toBeUndefined();
  expect((await previousBrushDraft(eraser.scope, "coat", size, false))?.value).toEqual(mask);
  expect(await previousBrushDraft(original.scope, "coat", otherSize, true)).toBeUndefined();
  expect((await previousBrushDraft(original.scope, "coat", otherSize, false))?.value).toEqual(mask);
  expect((await draftRepository.read(original.key("image-mask")))?.value).toEqual(mask);
});
