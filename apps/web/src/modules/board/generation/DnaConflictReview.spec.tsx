// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DnaConflictReview } from "./DnaConflictReview";
import type { CollectionDna } from "./collection-types";

afterEach(cleanup);
const base: CollectionDna = { updatedAt: "2026-11-01", extractionStatus: "ready", palette: [{ hex: "#102030", name: "墨色" }],
  fabrics: ["棉"], moodWords: [], signatureDetails: [], silhouettes: [], referenceFileIds: [],
  locks: { palette: false, fabrics: false, silhouettes: false, moodWords: false } };
const local = { ...base, palette: [{ hex: "#213141", name: "海军蓝" }], fabrics: ["羊毛"], locks: { ...base.locks, palette: true } };
const server = { ...base, palette: [{ hex: "#324252", name: "雾灰" }], fabrics: ["亚麻"] };

it("逐项显示真正冲突的值、色号与锁；必须为每个字段独立选边才提交", () => {
  const save = vi.fn();
  const view = render(<DnaConflictReview base={base} local={local} server={server} onResolve={save} />);
  const colors = within(screen.getByRole("group", { name: "色板" }));
  expect(colors.getByText("海军蓝")).toBeTruthy();
  expect(colors.getByText("#213141")).toBeTruthy();
  expect(colors.getByText("已锁定")).toBeTruthy();
  expect(colors.getByText("未锁定")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "廓形" })).toBeNull();
  const submit = screen.getByRole("button", { name: "采用选择并保存" });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(colors.getByRole("radio", { name: "色板：本页修改" }));
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("radio", { name: "面料：服务器版本" }));
  expect(submit).toHaveProperty("disabled", false);
  const newer = { ...server, palette: [{ hex: "#435363", name: "松烟" }] };
  view.rerender(<DnaConflictReview base={base} local={local} server={newer} onResolve={save} />);
  expect(submit).toHaveProperty("disabled", true);
  expect(colors.getByRole("radio", { name: "色板：本页修改" })).toHaveProperty("checked", false);
  expect(screen.getByRole("radio", { name: "面料：服务器版本" })).toHaveProperty("checked", true);
  fireEvent.click(colors.getByRole("radio", { name: "色板：服务器版本" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(save).toHaveBeenCalledExactlyOnceWith({ palette: "server", fabrics: "server" });
});

it("核对期间本页编辑消除全部冲突后，有明确的继续入口且不会自动保存", () => {
  const save = vi.fn();
  const view = render(<DnaConflictReview base={base} local={local} server={server} onResolve={save} />);
  view.rerender(<DnaConflictReview base={base} local={server} server={server} onResolve={save} />);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存已核对的版本" }));
  expect(save).toHaveBeenCalledExactlyOnceWith({});
});
