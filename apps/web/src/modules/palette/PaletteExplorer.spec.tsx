// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { PaletteExplorer } from "./PaletteExplorer";
import { DNACard } from "../board/generation/DNACard";
import { WorkflowMaterialEntry } from "../board/workflow/WorkflowMaterialDialogs";
import type { CollectionDna, PaletteColor } from "../board/generation/collection-types";
import { chooseValue } from "../../test/choose-value";

HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
afterEach(cleanup);
const colors = [
  { hex: "#40536D", name: "雾蓝" },
  { hex: "#E6D8C6", name: "暖象牙" },
] as const;
const open = () =>
  fireEvent.click(screen.getByRole("button", { name: "探索配色" }));

it("Esc 只取消当前配色预览，输入法组字和外部控件保留原有按键行为", () => {
  const apply = vi.fn();
  const outside = vi.fn();
  render(
    <div onKeyDown={outside}>
      <PaletteExplorer colors={colors} onApply={apply}>
        <button type="button">添加颜色</button>
      </PaletteExplorer>
    </div>,
  );
  open();
  const trigger = screen.getByRole("button", { name: "探索配色" });
  const name = screen.getByLabelText("建议色 1 名称");
  fireEvent.keyDown(name, { key: "Escape", isComposing: true });
  fireEvent.keyDown(screen.getByRole("button", { name: "添加颜色" }), { key: "Escape" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(outside).toHaveBeenCalledTimes(2);
  expect(fireEvent.keyDown(name, { key: "Escape" })).toBe(false);
  expect(outside).toHaveBeenCalledTimes(2);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  expect(apply).not.toHaveBeenCalled();
});

it("应用至 12 色上限后焦点落在上限说明，避免停留在已经禁用的探索按钮上", () => {
  function Editor() {
    const [palette, setPalette] = useState<PaletteColor[]>(Array.from({ length: 11 }, () => colors[0]));
    return <PaletteExplorer colors={palette} onApply={setPalette} />;
  }
  render(<Editor />);
  open();
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(screen.getByRole("button", { name: "探索配色" })).toHaveProperty("disabled", true);
  expect(document.activeElement).toBe(screen.getByText(/已达 12 色上限/));
});

it("预览与取消不更新宿主，应用只追加并保留原色名称与顺序", () => {
  const onApply = vi.fn();
  render(<PaletteExplorer colors={colors} onApply={onApply} />);
  open();
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消预览" }));
  expect(onApply).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "探索配色" }),
  );
  open();
  fireEvent.change(screen.getByLabelText("建议色 1 名称"), {
    target: { value: "  晨雾  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(onApply).toHaveBeenCalledTimes(1);
  const next = onApply.mock.calls[0]?.[0];
  expect(next).toHaveLength(5);
  expect(next.slice(0, 2)).toEqual(colors);
  expect(next[2].name).toBe("晨雾");
});

it("同一探索中按 HEX 保留命名与勾选，切换策略、数量、宿主改名和暂时锁定不丢草稿", () => {
  const apply = vi.fn();
  const view = render(<PaletteExplorer colors={colors} onApply={apply} />);
  open();
  const pick = (index: number) => screen.getByRole("checkbox", { name: new RegExp(`^追加建议色 ${index} `) }) as HTMLInputElement;
  const firstHex = pick(1).getAttribute("aria-label")?.split(" ").at(-1)?.toLowerCase();
  fireEvent.change(screen.getByLabelText("建议色 1 名称"), { target: { value: "  晨雾蓝  " } });
  fireEvent.click(pick(2));
  fireEvent.change(screen.getByLabelText("建议色 3 名称"), { target: { value: "" } });
  expect(screen.getByRole("button", { name: "应用配色" })).toHaveProperty("disabled", true);
  fireEvent.click(pick(3));
  chooseValue("追加数量", "1");
  chooseValue("追加数量", "3");
  chooseValue("配色策略", "analogous");
  chooseValue("配色策略", "tonal");
  const renamed = [colors[1], { ...colors[0], name: "雾蓝主色" }];
  view.rerender(<PaletteExplorer colors={renamed} disabled onApply={apply} />);
  expect(screen.queryByRole("region", { name: "配色探索" })).toBeNull();
  view.rerender(<PaletteExplorer colors={renamed} onApply={apply} />);
  expect(screen.getByRole("radio", { name: /雾蓝主色/ })).toHaveProperty("checked", true);
  expect(screen.getByLabelText("建议色 1 名称")).toHaveProperty("value", "  晨雾蓝  ");
  expect(pick(2).checked).toBe(false);
  expect(pick(3).checked).toBe(false);
  expect(within(screen.getByRole("list", { name: "应用后色板" })).getAllByRole("listitem")).toHaveLength(3);
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(apply).toHaveBeenCalledExactlyOnceWith([...renamed, { hex: firstHex, name: "晨雾蓝" }]);
});

it("同 HEX 基准只列一次，原色不合并；全部取消或宿主有无效色号时不能应用", () => {
  const apply = vi.fn();
  const duplicates = [...colors, { name: "雾蓝滚边", hex: colors[0].hex.toLowerCase() }];
  const view = render(<PaletteExplorer colors={duplicates} onApply={apply} />);
  open();
  expect(within(screen.getByRole("group", { name: "基准色" })).getAllByRole("radio")).toHaveLength(2);
  expect(screen.getByText("同色 2 项")).toBeTruthy();
  expect(screen.getByText("第 1 色与第 3 色均为 #40536D")).toBeTruthy();
  for (const input of screen.getAllByRole("checkbox", { name: /^追加建议色/ })) fireEvent.click(input);
  expect(within(screen.getByRole("list", { name: "应用后色板" })).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.getByRole("button", { name: "应用配色" })).toHaveProperty("disabled", true);
  expect(screen.getByText("至少勾选一个候选色才能应用配色。")).toBeTruthy();
  view.rerender(<PaletteExplorer colors={[colors[0], { name: "历史色样", hex: "red" }]} onApply={apply} />);
  expect(screen.getByText(/第 2 项包含无效色号/)).toBeTruthy();
  expect(screen.queryByRole("list", { name: "建议颜色" })).toBeNull();
  expect(screen.getByRole("button", { name: "应用配色" })).toHaveProperty("disabled", true);
  expect(apply).not.toHaveBeenCalled();
});

it("宿主改变会重算预览，使用最新颜色而非旧草稿", () => {
  const onApply = vi.fn();
  const { rerender } = render(
    <PaletteExplorer colors={colors} onApply={onApply} />,
  );
  open();
  const oldPreview = screen.getByRole("list", { name: "建议颜色" }).textContent;
  const next = [{ hex: "#991155", name: "莓红" }];
  rerender(<PaletteExplorer colors={next} onApply={onApply} />);
  expect(screen.getByRole("list", { name: "建议颜色" }).textContent).not.toBe(
    oldPreview,
  );
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(onApply.mock.calls[0]?.[0][0]).toEqual(next[0]);
  expect(onApply.mock.calls[0]?.[0]).toHaveLength(4);
});

it("空色板、满额、锁定禁止探索，预览中锁定也不能应用", () => {
  const onApply = vi.fn();
  const { rerender } = render(
    <PaletteExplorer colors={[]} onApply={onApply} />,
  );
  expect(
    (screen.getByRole("button", { name: "探索配色" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  rerender(
    <PaletteExplorer
      colors={Array.from({ length: 12 }, () => colors[0])}
      onApply={onApply}
    />,
  );
  expect(screen.getByText(/已达 12 色上限/)).toBeTruthy();
  rerender(<PaletteExplorer colors={colors} onApply={onApply} />);
  open();
  rerender(<PaletteExplorer colors={colors} disabled onApply={onApply} />);
  expect(screen.queryByRole("button", { name: "应用配色" })).toBeNull();
  expect(onApply).not.toHaveBeenCalled();
});

it("切换策略和数量更新候选，空白名称禁止应用，近似原色只提示", () => {
  render(
    <PaletteExplorer
      colors={[...colors, { hex: "#40536e", name: "近似蓝" }]}
      onApply={vi.fn()}
    />,
  );
  open();
  const oldPreview = screen.getByRole("list", { name: "建议颜色" }).textContent;
  chooseValue("配色策略", "complementary");
  expect(screen.getByRole("list", { name: "建议颜色" }).textContent).not.toBe(
    oldPreview,
  );
  chooseValue("追加数量", "1");
  expect(
    within(screen.getByRole("list", { name: "建议颜色" })).getAllByRole(
      "listitem",
    ),
  ).toHaveLength(1);
  expect(screen.getByText("相近颜色")).toBeTruthy();
  expect(screen.getByText("雾蓝 与 近似蓝")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("建议色 1 名称"), {
    target: { value: "   " },
  });
  const invalid = screen.getByLabelText("建议色 1 名称");
  expect(invalid.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(invalid.getAttribute("aria-describedby") ?? "")?.textContent).toContain("填写名称");
  expect(
    (screen.getByRole("button", { name: "应用配色" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("工作流应用配色不直接保存，保存失败保留追加结果并可重试", async () => {
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("保存失败，请重试"))
    .mockResolvedValue(undefined);
  render(
    <WorkflowMaterialEntry
      type="swatch"
      initialTitle="通勤色卡"
      initialPayload={{ colors }}
      busy={false}
      onClose={vi.fn()}
      onAdd={save}
    />,
  );
  open();
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "加入工作流" }));
  await screen.findByRole("alert");
  expect(
    (screen.getByLabelText("颜色名称 5") as HTMLInputElement).value,
  ).not.toBe("");
  fireEvent.click(screen.getByRole("button", { name: "加入工作流" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
  expect(save.mock.calls[1]?.[1].colors.slice(0, 2)).toEqual(colors);
  expect(save.mock.calls[1]?.[1].color).toBe(colors[0].hex);
});

it("DNA 仅在应用后修改色板，其他字段和锁定行为保持一致", () => {
  const dna: CollectionDna = {
    extractionStatus: "ready",
    fabrics: ["羊毛"],
    locks: {
      fabrics: false,
      palette: false,
      moodWords: false,
      silhouettes: false,
    },
    moodWords: ["克制"],
    palette: colors,
    referenceFileIds: [],
    signatureDetails: [],
    silhouettes: ["直筒"],
    updatedAt: "2026-10-25",
  };
  const onChange = vi.fn();
  const { rerender } = render(<DNACard dna={dna} onChange={onChange} />);
  open();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "应用配色" }));
  expect(onChange).toHaveBeenCalledWith({ ...dna, palette: expect.any(Array) });
  expect(onChange.mock.calls[0]?.[0].palette).toHaveLength(5);
  rerender(
    <DNACard
      dna={{ ...dna, locks: { ...dna.locks, palette: true } }}
      onChange={onChange}
    />,
  );
  expect(
    (screen.getByRole("button", { name: "探索配色" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});
