// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CollectionDna } from "./collection-types";
import { DNACard } from "./DNACard";
import { validateCollectionDnaTerms } from "./collection-dna-validation";

afterEach(cleanup);
const initial: CollectionDna = { updatedAt: "2026-11-01", extractionStatus: "ready",
  locks: { fabrics: false, moodWords: false, palette: false, silhouettes: false },
  fabrics: [], moodWords: [], palette: [], referenceFileIds: [], signatureDetails: [], silhouettes: [] };
function Editor({ report }: { report: (value: CollectionDna) => void }) {
  const [draft, setDraft] = useState(initial);
  return <DNACard dna={draft} onChange={next => { setDraft(next); report(next); }} />;
}

it("键盘增删颜色后可继续命名，移除最后一色时焦点回到添加按钮", () => {
  const report = vi.fn<(value: CollectionDna) => void>();
  render(<Editor report={report} />);
  const add = screen.getByRole("button", { name: "添加颜色" });
  fireEvent.click(add, { detail: 0 });
  const field = screen.getByRole("textbox", { name: "颜色 1 名称" });
  expect(document.activeElement).toBe(field);
  expect(field).toHaveProperty("selectionStart", 0);
  expect(field).toHaveProperty("selectionEnd", "新系列色".length);
  fireEvent.change(field, { target: { value: "砂岩" } });
  fireEvent.click(add, { detail: 0 });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "颜色 2 名称" }));
  expect(screen.getByText("2 / 12")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /移除颜色 砂岩/ }), { detail: 0 });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "颜色 1 名称" }));
  expect(document.activeElement).toHaveProperty("value", "新系列色");
  fireEvent.click(screen.getByRole("button", { name: /移除颜色 新系列色/ }), { detail: 0 });
  expect(document.activeElement).toBe(add);
  expect(report.mock.lastCall?.[0].palette).toEqual([]);
  expect(screen.getByText("0 / 12")).toBeTruthy();
});

it("相同文案的锁定控件分别说明所控制的设计要点", () => {
  render(<DNACard dna={initial} onChange={vi.fn()} />);
  const controls = screen.getAllByRole("button", { name: "锁定" });
  const fields = controls.map(control => document.getElementById(control.getAttribute("aria-describedby") ?? "")?.textContent);
  expect(fields).toEqual(["色板", "廓形", "面料", "情绪词"]);
});

it("第十三项与输入时的分隔符保留到修正为止，错误关联到对应文本框", () => {
  const report = vi.fn<(value: CollectionDna) => void>();
  render(<Editor report={report} />);
  const input = screen.getByRole("textbox", { name: "面料关键词，以逗号或换行分隔" });
  const terms = Array.from({ length: 13 }, (_, i) => `面料${i + 1}`);
  const raw = " " + terms.slice(0, 11).join(", ") + "\n" + terms.slice(11).join("，") + "，";
  fireEvent.change(input, { target: { value: raw } });
  expect(report.mock.lastCall?.[0].fabrics).toEqual(terms);
  expect(input).toHaveProperty("value", raw);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toContain("当前 13 项");
  fireEvent.change(screen.getByRole("textbox", { name: /廓形关键词/ }), { target: { value: "直筒" } });
  expect(input).toHaveProperty("value", raw);
  fireEvent.change(input, { target: { value: terms.slice(0, 12).join("，") } });
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(validateCollectionDnaTerms(report.mock.lastCall?.[0] ?? initial)).toEqual({});
});

it("合法的长粘贴保留空白和分隔符，中文输入法组合结束前不发布中间拼音", () => {
  const report = vi.fn<(value: CollectionDna) => void>();
  render(<Editor report={report} />);
  const input = screen.getByRole("textbox", { name: /标志性细节|需要跨品类保留的细节/ });
  const terms = Array.from({ length: 12 }, () => "花".repeat(64));
  const raw = terms.join(" ， \n ");
  expect(raw.length).toBeGreaterThan(780);
  expect(input.hasAttribute("maxlength")).toBe(false);
  fireEvent.change(input, { target: { value: raw } });
  expect(report.mock.lastCall?.[0].signatureDetails).toEqual(terms);
  expect(input).toHaveProperty("value", raw);
  expect(screen.queryByRole("alert")).toBeNull();
  report.mockClear();
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: "明线，gunbian" } });
  expect(input).toHaveProperty("value", "明线，gunbian");
  fireEvent.change(input, { target: { value: "明线，滚边" } });
  expect(report).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report.mock.lastCall?.[0].signatureDetails).toEqual(["明线", "滚边"]);
});
