// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { FabricCard } from "./FabricCard";
import { FabricDetailsEditor, createFabricDetailsDraft, parseFabricDetailsDraft } from "./FabricDetailsEditor";
import { FabricStructuredFilters } from "./FabricStructuredFilters";
import { FabricComparison } from "./FabricComparison";
import { fetchFabric, updateFabric } from "./fabric-api";
import type { FabricSpecs } from "./fabric-filters";
import type { Fabric } from "./fabric-types";

vi.mock("./fabric-api", async (importOriginal) => ({
  ...await importOriginal<typeof import("./fabric-api")>(),
  updateFabric: vi.fn(),
  fetchFabric: vi.fn(),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

const fabric: Fabric = { canManage: true, id: "fabric-17", mainFileId: "file-17", mainImageUrl: "/fabric.png", scope: "user", tags: ["棉麻", "春夏"], createdAt: "2026-10-21T00:00:00Z", updatedAt: "2026-10-21T00:00:00Z", details: { name: "棉麻 A17", weightGsm: 125, provenance: { weightGsm: { source: "measured", note: "裁片称重" } } } };

describe("面料档案编辑", () => {
  it("保留已有数据来源，拒绝无来源物性及非100%成分", () => {
    const draft = createFabricDetailsDraft(fabric.details);
    expect(parseFabricDetailsDraft(draft)).toEqual({ success: true, details: fabric.details });
    expect(parseFabricDetailsDraft({ ...draft, values: { ...draft.values, composition: "棉:70,麻:20" }, sources: { ...draft.sources, composition: { source: "supplier" } } })).toMatchObject({ success: false, error: expect.stringContaining("100%") });
    expect(parseFabricDetailsDraft({ ...draft, sources: {} })).toMatchObject({ success: false, error: expect.stringContaining("资料来源") });
    expect(parseFabricDetailsDraft(createFabricDetailsDraft())).toEqual({ success: true, details: null });
  });

  it("填写规格后才能选择资料来源，AI来源仅出现在外观说明", () => {
    function Editor() { const [draft, setDraft] = useState(createFabricDetailsDraft()); return <FabricDetailsEditor value={draft} onChange={setDraft} />; }
    render(<Editor />);
    fireEvent.change(screen.getByLabelText("克重（g/m²）"), { target: { value: "180" } });
    const weightSource = screen.getByRole("radiogroup", { name: "克重（g/m²）资料来源" });
    expect(weightSource.textContent).not.toContain("AI 外观建议");
    fireEvent.click(within(weightSource).getByRole("radio", { name: "供应商资料" }));
    expect(screen.getByLabelText("克重（g/m²）来源备注")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("外观说明"), { target: { value: "表面可见细密纹理" } });
    expect(screen.getByRole("radiogroup", { name: "外观说明资料来源" }).textContent).toContain("AI 外观建议");
  });

  it("保存失败保留用户输入，重试成功后立即展示新档案", async () => {
    const changed = vi.fn();
    vi.mocked(updateFabric).mockRejectedValueOnce(new Error("面料保存暂时失败"));
    vi.mocked(updateFabric).mockResolvedValueOnce({ ...fabric, details: { ...fabric.details, name: "棉麻 A18" } });
    render(<FabricCard fabric={fabric} onChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "查看面料规格：棉麻 A17" }));
    fireEvent.click(screen.getByRole("button", { name: "完整档案：棉麻 A17" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    fireEvent.change(screen.getByLabelText("面料名称"), { target: { value: "棉麻 A18" } });
    fireEvent.click(screen.getByRole("button", { name: "保存档案" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("面料保存暂时失败"));
    expect((screen.getByLabelText("面料名称") as HTMLInputElement).value).toBe("棉麻 A18");
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存档案" }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(updateFabric).toHaveBeenLastCalledWith("fabric-17", { tags: ["棉麻", "春夏"], details: { ...fabric.details, name: "棉麻 A18" } });
    expect(screen.getByRole("button", { name: "返回面料图片：棉麻 A18" }).textContent).toContain("棉麻 A18");
    expect(screen.queryByRole("button", { name: "保存档案" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "编辑档案" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    fireEvent.change(screen.getByLabelText("面料名称"), { target: { value: "临时草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "编辑档案" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    expect(screen.getByLabelText<HTMLInputElement>("面料名称").value).toBe("棉麻 A18");
  });

  it("只读面料可查看来源但没有修改或删除入口", () => {
    render(<FabricCard fabric={{ ...fabric, canManage: false, scope: "preset" }} />);
    fireEvent.click(screen.getByRole("button", { name: "查看面料规格：棉麻 A17" }));
    fireEvent.click(screen.getByRole("button", { name: "完整档案：棉麻 A17" }));
    expect(screen.getByText("实测 裁片称重")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑档案" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });
});

describe("面料规格筛选", () => {
  it("拒绝倒置范围且保留条件，提交和重置时才应用筛选", () => {
    const apply = vi.fn();
    render(<FabricStructuredFilters activeQuery={{}} onApply={apply} />);
    fireEvent.change(screen.getByLabelText("成分"), { target: { value: " 棉 " } });
    fireEvent.change(screen.getByLabelText("最低克重（g/m²）"), { target: { value: "200" } });
    fireEvent.change(screen.getByLabelText("最高克重（g/m²）"), { target: { value: "150" } });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "应用筛选" }));
    const warning = screen.getByRole("alert");
    const maximum = screen.getByLabelText("最高克重（g/m²）");
    expect(warning.textContent).toContain("最低克重不能大于最高克重");
    expect(document.activeElement).toBe(maximum);
    expect(maximum.getAttribute("aria-invalid")).toBe("true");
    expect(maximum.getAttribute("aria-describedby")).toBe(warning.id);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.change(maximum, { target: { value: "250" } });
    expect(maximum.hasAttribute("aria-invalid")).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "应用筛选" }));
    expect(apply).toHaveBeenLastCalledWith({ fiber: "棉", minWeightGsm: 200, maxWeightGsm: 250 });
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    expect(apply).toHaveBeenLastCalledWith({});
    expect((screen.getByLabelText("成分") as HTMLInputElement).value).toBe("");
  });

  it("中文输入中不拦截 Escape，取消筛选后恢复原值，删除条件后保留焦点", () => {
    function Filters() {
      const [query, setQuery] = useState<FabricSpecs>({ fiber: "棉", supplier: "工坊" });
      return <FabricStructuredFilters activeQuery={query} onApply={setQuery} />;
    }
    render(<Filters />);
    const trigger = screen.getByText(/规格筛选 2 项已启用/);
    fireEvent.click(trigger);
    const fiber = screen.getByLabelText<HTMLInputElement>("成分");
    fireEvent.change(fiber, { target: { value: "麻" } });
    fireEvent.keyDown(fiber, { key: "Escape", isComposing: true });
    expect(trigger.closest("details")?.open).toBe(true);
    expect(fiber.value).toBe("麻");
    fireEvent.keyDown(fiber, { key: "Escape" });
    expect(trigger.closest("details")?.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(fiber.value).toBe("棉");
    fireEvent.click(screen.getByRole("button", { name: "移除成分筛选" }));
    const next = screen.getByRole("button", { name: "移除供应商筛选" });
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    expect(document.activeElement).toBe(trigger);
  });
});

it("面料对比保留零报价、币种和来源，区分未填写与零值", async () => {
  const priced: Fabric = { ...fabric, details: { ...fabric.details, name: "样布 A", price: 0, unit: "米", currency: "CNY",
    provenance: { price: { source: "supplier", note: "赠样" } } } };
  const unpriced: Fabric = { ...fabric, id: "unpriced", details: { name: "样布 B" } };
  vi.mocked(fetchFabric).mockImplementation(async id => id === priced.id ? priced : unpriced);
  const remove = vi.fn();
  const view = render(<FabricComparison fabrics={[priced]} onRemove={remove} />);
  expect((screen.getByRole("button", { name: "查看对比" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<FabricComparison fabrics={[priced, unpriced]} onRemove={remove} />);
  fireEvent.click(screen.getByRole("button", { name: "移出对比：样布 B" }));
  expect(remove).toHaveBeenCalledWith(unpriced.id);
  fireEvent.click(screen.getByRole("button", { name: "查看对比" }));
  const table = within(screen.getByRole("table", { name: "面料规格对比" }));
  expect(await table.findByRole("row", { name: /报价 0 CNY \/ 米.*供应商资料 赠样 未填写/ })).toBeTruthy();
  expect(table.getByRole("row", { name: /币种 CNY 未填写/ })).toBeTruthy();
  expect(table.queryByRole("rowheader", { name: "面料名称" })).toBeNull();
  expect(table.queryByRole("rowheader", { name: "当前项目" })).toBeNull();
});

it("关闭对比取消未完成的读取，迟到的旧报价不能覆盖下次核实的档案", async () => {
  const saved = { ...fabric, details: { ...fabric.details, price: 10, currency: "CNY", unit: "米" } };
  const updated = { ...saved, details: { ...saved.details, price: 25 } };
  const second = { ...fabric, id: "second", details: { name: "雾蓝亚麻" } };
  let finish!: (value: Fabric) => void;
  const hold = new Promise<Fabric>(resolve => { finish = resolve; });
  const read = vi.mocked(fetchFabric);
  read.mockImplementationOnce(() => hold).mockImplementation(async id => id === updated.id ? updated : second);
  render(<FabricComparison fabrics={[saved, second]} onRemove={vi.fn()} />);
  const open = screen.getByRole("button", { name: "查看对比" });
  fireEvent.click(open);
  expect(screen.queryByText("10 CNY / 米")).toBeNull();
  const signal = read.mock.calls[0]?.[1];
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(signal?.aborted).toBe(true);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "面料对比" })).toBeNull());
  fireEvent.click(open);
  await screen.findByText("25 CNY / 米");
  await act(async () => { finish(saved); });
  expect(screen.getByText("25 CNY / 米")).toBeTruthy();
  expect(screen.queryByText("10 CNY / 米")).toBeNull();
});

it("核实全部档案后可只看差异，保留数值相同但来源不同及有缺项的规格", async () => {
  const first = { ...fabric, details: { ...fabric.details, category: "梭织", widthCm: 148 } };
  const second: Fabric = {
    ...fabric, id: "second", details: { name: "雾蓝亚麻", category: "梭织", weightGsm: 125,
      provenance: { weightGsm: { source: "supplier" } } },
  };
  vi.mocked(fetchFabric)
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("读取失败"))
    .mockImplementation(async id => id === first.id ? first : second);
  render(<FabricComparison fabrics={[first, second]} onRemove={vi.fn()} />);
  const open = screen.getByRole("button", { name: "查看对比" });
  fireEvent.click(open);
  const retry = await screen.findByRole("button", { name: "重新读取：雾蓝亚麻" });
  expect(screen.queryByRole("switch", { name: "仅看差异" })).toBeNull();
  fireEvent.click(retry);
  const toggle = await screen.findByRole("switch", { name: "仅看差异" });
  expect(screen.getByRole("rowheader", { name: "面料分类" })).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByRole("rowheader", { name: "面料分类" })).toBeNull();
  expect(screen.getByRole("row", { name: /克重.*125.*实测.*125.*供应商资料/ })).toBeTruthy();
  expect(screen.getByRole("row", { name: /门幅.*148.*未填写/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(open);
  expect((await screen.findByRole("switch", { name: "仅看差异" })).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("rowheader", { name: "面料分类" })).toBeTruthy();
});

it("所有已填规格及来源一致时提示无差异，并保留样布图片", async () => {
  const copy = { ...fabric, id: "second", details: { ...fabric.details, name: "棉麻 A18" } };
  vi.mocked(fetchFabric).mockImplementation(async id => id === fabric.id ? fabric : copy);
  render(<FabricComparison fabrics={[fabric, copy]} onRemove={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "查看对比" }));
  fireEvent.click(await screen.findByRole("switch", { name: "仅看差异" }));
  expect(screen.getByText("已填写的规格和来源相同。")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /^放大查看：/ })).toHaveLength(2);
});
