// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BoardProjectContext } from "../board-context";
import { ExportModal } from "./ExportModal";

vi.mock("../../auth/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: "designer" } } }) }));

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });
it("restores the server task and lets a queued export close immediately", async () => {
  const job = { id: "existing", status: "queued", format: "png", quality: "standard", createdAt: new Date().toISOString(), error: null };
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") throw new Error("Restoring an export must not create another task");
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 }
      : String(input).includes("exports?") ? { items: [job] } : job), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetcher);
  const close = vi.fn();
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={close} source={{ type: "asset", assetId: "asset", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  await screen.findByText("等待处理");
  fireEvent.click(screen.getByRole("button", { name: "关闭导出窗口" }));
  expect(close).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).includes("/api/exports/existing"))).toBe(true));
  expect(fetcher.mock.calls.every(([, init]) => !(init as RequestInit | undefined)?.method)).toBe(true);
});

it("reuses an uncertain creation key after the window is reopened", async () => {
  const keys: string[] = [];
  const settings: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
      settings.push(JSON.parse(String(init.body)));
      throw new Error("Response lost");
    }
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 } : { items: [] }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  const modal = <BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "uncertain", previewUrl: "/image" }} /></BoardProjectContext.Provider>;
  const first = render(modal);
  fireEvent.click(await screen.findByRole("button", { name: "WEBP" }));
  fireEvent.click(screen.getByRole("button", { name: "9:16" }));
  const submit = await screen.findByRole("button", { name: "开始导出" });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(submit);
  await screen.findByText("未收到导出提交回执，请重试确认。");
  first.unmount();
  render(modal);
  await waitFor(() => expect(screen.getByRole("button", { name: "WEBP" }).getAttribute("aria-pressed")).toBe("true"));
  expect(screen.getByRole("button", { name: "9:16" }).getAttribute("aria-pressed")).toBe("true");
  const retry = await screen.findByRole("button", { name: "确认原导出" });
  await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(retry);
  await screen.findByText("未收到导出提交回执，请重试确认。");
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe("");
  expect(keys[1]).toBe(keys[0]);
  expect(settings[0]).toMatchObject({ format: "webp", aspect: "portrait" });
  expect(settings[1]).toEqual(settings[0]);
});

it("已打开的交付文件到期后停止提供旧下载，保留原记录供重新导出", async () => {
  const expiresAt = new Date(Date.now() + 650).toISOString();
  const job = { id: "expiring", status: "succeeded", format: "pdf", quality: "standard", aspect: "original",
    expiresAt, createdAt: new Date().toISOString(), fileName: "色彩提案.pdf" };
  const fetcher = vi.fn(async (input: RequestInfo | URL) => Response.json(
    String(input).includes("capabilities") ? { downloadLinkHours: 24 } : String(input).includes("exports?") ? { items: [job] } : job));
  vi.stubGlobal("fetch", fetcher);
  const view = render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()}
    source={{ type: "collection", collectionId: "expiry", name: "系列", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  await screen.findByRole("button", { name: "导出当前系列" });
  const select = view.container.querySelector("select");
  if (!select) throw new Error("缺少历史文件选择器");
  fireEvent.change(select, { target: { value: "expiring" } });
  await screen.findByRole("button", { name: "下载 PDF" });
  await screen.findByRole("button", { name: "重新导出" });
  expect(screen.queryByRole("button", { name: "下载 PDF" })).toBeNull();
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/expiring"))).toHaveLength(1);
});

it("uses a fresh key for an explicit new export even after changing its format", async () => {
  sessionStorage.setItem("export-request:asset:changed:jpg:standard", "old-jpg-request");
  const job = { id: "previous", status: "succeeded", format: "png", quality: "standard", createdAt: new Date().toISOString(), downloadUrl: "/download", error: null };
  const keys: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 }
      : String(input).includes("exports?") ? { items: [job] } : job), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "changed", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "新建导出" }));
  fireEvent.click(screen.getByRole("button", { name: "JPG" }));
  fireEvent.click(screen.getByRole("button", { name: "开始导出" }));
  await waitFor(() => expect(keys).toHaveLength(1));
  expect(keys[0]).not.toBe("");
  expect(keys[0]).not.toBe("old-jpg-request");
});

it("sends the selected aspect preset and keeps it in the idempotency fingerprint", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(String(input).includes("capabilities")
      ? { downloadLinkHours: 24 }
      : String(input).includes("exports?")
        ? { items: [] }
        : { id: "square-export", status: "queued", format: "png", quality: "standard", aspect: "square", createdAt: new Date().toISOString(), error: null }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "aspect", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "1:1" }));
  fireEvent.click(screen.getByRole("button", { name: "开始导出" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ aspect: "square", format: "png", sourceType: "asset" });
});

it("allows a single asset to be sent to the print PDF pipeline", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(String(input).includes("capabilities")
      ? { downloadLinkHours: 24 }
      : String(input).includes("exports?")
        ? { items: [] }
        : { id: "print-export", status: "queued", format: "pdf", quality: "standard", aspect: "original", createdAt: new Date().toISOString(), error: null }),
      { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "print", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
  fireEvent.click(screen.getByRole("button", { name: "开始导出" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ aspect: "original", format: "pdf", sourceType: "asset" });
});

it("creates one independent export task for each batch aspect", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return new Response(JSON.stringify({ id: `batch-${String(body.aspect)}`, status: "queued", ...body, createdAt: new Date().toISOString(), error: null }), { status: 202, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 } : { items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "batch", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "批量导出四种比例" }));
  await waitFor(() => expect(bodies).toHaveLength(4));
  expect(bodies.map((body) => body.aspect).sort()).toEqual(["landscape", "original", "portrait", "square"]);
  expect(screen.getByRole("status", { name: "批量导出进度" })).toBeTruthy();
});

it("retries only the failed batch ratio with a new stable request key", async () => {
  const requests: { body: Record<string, unknown>; key: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      requests.push({ body, key });
      const failed = body.aspect === "square" && requests.filter(item => item.body.aspect === "square").length <= 2;
      return new Response(JSON.stringify({ id: `retry-${requests.length}`, status: failed ? "failed" : "queued", ...body, createdAt: new Date().toISOString(), error: failed ? { message: "模拟失败" } : null }), { status: 202, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 } : { items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "batch-retry", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "批量导出四种比例" }));
  await waitFor(() => expect(requests).toHaveLength(4));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(requests).toHaveLength(5));
  expect(requests.at(-1)?.body.aspect).toBe("square");
  expect(requests.at(-1)?.key).toBeTruthy();
  expect(requests.at(-1)?.key).not.toBe(requests.find(item => item.body.aspect === "square")?.key);
  await waitFor(() => expect((screen.getByRole("button", { name: "重试" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(requests).toHaveLength(6));
  const squareKeys = requests.filter(item => item.body.aspect === "square").map(item => item.key);
  expect(new Set(squareKeys).size).toBe(3);
});

it("starts current exports without requesting or attaching a retired brand profile", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fetchExport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return new Response(JSON.stringify({ id: "plain-export", status: "queued", ...body, createdAt: new Date().toISOString(), error: null }), { status: 202, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(String(input).includes("capabilities") ? { downloadLinkHours: 24 } : { items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchExport);
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "plain-export", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  expect(screen.queryByLabelText("导出品牌资料")).toBeNull();
  const submit = await screen.findByRole<HTMLButtonElement>("button", { name: "开始导出" });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({ format: "png", quality: "standard", aspect: "original" });
  expect(bodies[0]).not.toHaveProperty("brandRevisionId");
  expect(fetchExport.mock.calls.some(([url]) => String(url).includes("/studio"))).toBe(false);
});

it("批量导出重开后按比例恢复，丢回执沿用原编号，显式新一批使用新编号", async () => {
  const requests: { key: string; aspect: string }[] = [];
  let loseSquare = true;
  let failPortraitRead = true;
  const completed = (id: string, aspect: string) => ({
    id, aspect, status: "succeeded", format: "png", quality: "standard", createdAt: new Date().toISOString(),
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      const { aspect } = JSON.parse(String(init.body)) as { aspect: string };
      const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
      requests.push({ key, aspect });
      if (aspect === "square" && loseSquare) { loseSquare = false; throw new TypeError("连接中断"); }
      return Response.json(completed(`job-${aspect}`, aspect));
    }
    if (url.includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (url.includes("exports?")) return Response.json({ items: [] });
    if (url.endsWith("job-portrait") && failPortraitRead) return Response.json({ message: "稍后再试" }, { status: 503 });
    const id = url.split("/").at(-1) ?? "";
    return Response.json(completed(id, id.replace("job-", "")));
  }));
  const modal = <BoardProjectContext.Provider value="series">
    <ExportModal onClose={vi.fn()} source={{ type: "asset", assetId: "bundle", previewUrl: "/image" }} />
  </BoardProjectContext.Provider>;
  const first = render(modal);
  fireEvent.click(await screen.findByRole("button", { name: "批量导出四种比例" }));
  await screen.findByText("提交待确认");
  first.unmount();
  render(modal);
  const batch = await screen.findByRole("status", { name: "批量导出进度" });
  const row = (label: string) => {
    const match = within(batch).getByText(label, { exact: true }).closest("li");
    if (!match) throw new Error("未找到比例行");
    return within(match);
  };
  await row("原图比例").findByRole("button", { name: "下载 PNG" });
  await row("9:16").findByRole("button", { name: "刷新进度" });
  expect(requests).toHaveLength(4);
  failPortraitRead = false;
  fireEvent.click(row("9:16").getByRole("button", { name: "刷新进度" }));
  await row("9:16").findByRole("button", { name: "下载 PNG" });
  fireEvent.click(row("1:1").getByRole("button", { name: "重试" }));
  await row("1:1").findByRole("button", { name: "下载 PNG" });
  expect(requests[4]).toEqual(requests[1]);
  fireEvent.click(screen.getByRole("button", { name: "新建导出" }));
  fireEvent.click(screen.getByRole("button", { name: "批量导出四种比例" }));
  await waitFor(() => expect(requests).toHaveLength(9));
  expect(new Set(requests.map(item => item.key)).size).toBe(8);
});

it("历史选择的迟到详情不能切回先前选中的文件", async () => {
  const job = (id: string) => ({ id, aspect: "original", status: "succeeded", format: "pdf",
    quality: "standard", fileName: id + ".pdf", createdAt: new Date().toISOString() });
  let release!: (value: Response) => void;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (url.includes("exports?")) return Response.json({ items: ["latest", "slow", "older"].map(job) });
    if (url.endsWith("/slow")) return new Promise<Response>(resolve => { release = resolve; });
    return Response.json(job(url.split("/").at(-1) ?? ""));
  }));
  const view = render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()}
    source={{ type: "collection", collectionId: "styles", name: "系列", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  await screen.findByRole("button", { name: "导出当前系列" });
  expect(screen.queryByRole("button", { name: "下载 PDF" })).toBeNull();
  const select = view.container.querySelector("select");
  if (!select) throw new Error("历史选择器缺失");
  fireEvent.change(select, { target: { value: "slow" } });
  await screen.findByText("正在读取导出记录…");
  fireEvent.change(select, { target: { value: "older" } });
  await screen.findByText("older.pdf");
  await act(async () => release(Response.json(job("slow"))));
  expect(screen.queryByText("slow.pdf")).toBeNull();
  expect(screen.getByText("older.pdf")).toBeTruthy();
});

it("受理和轮询展示同一份样册的名称与款数，当前系列继续改名只更新封面标注", async () => {
  const queued = { id: "frozen", status: "queued", format: "pdf", quality: "standard", aspect: "original",
    createdAt: "2026-11-25T01:02:03.000Z", lookbookVersion: { collectionName: "牧原交付稿", lookCount: 3 } };
  let complete!: (value: Response) => void;
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (String(url).includes("exports?")) return Response.json({ items: [] });
    if (init?.method === "POST") return Response.json(queued);
    if (String(url).endsWith("/frozen")) {
      reads++;
      return new Promise<Response>(done => { complete = done; });
    }
    throw new Error("样册版本展示无需读取私有源图");
  }));
  const modal = (name: string) => <BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()}
    source={{ type: "collection", collectionId: "series", name, previewUrl: "/current-cover" }} /></BoardProjectContext.Provider>;
  const view = render(modal("牧原交付稿"));
  const create = await screen.findByRole("button", { name: "开始导出" });
  await waitFor(() => expect(create).toHaveProperty("disabled", false));
  fireEvent.click(create);
  const version = within(await screen.findByRole("region", { name: "样册版本" }));
  expect(version.getByText("牧原交付稿 · 3 款")).toBeTruthy();
  expect(version.getByText("受理版本")).toBeTruthy();
  expect(view.container.querySelector('time')?.dateTime).toBe(queued.createdAt);
  view.rerender(modal("牧原下一季"));
  await waitFor(() => expect(reads).toBe(1));
  // Older API instances can return a status without its optional version summary.
  await act(async () => complete(Response.json({ ...queued, lookbookVersion: null, status: "succeeded", fileName: "牧原样册.pdf" })));
  await screen.findByRole("button", { name: "下载 PDF" });
  expect(version.getByText("牧原交付稿 · 3 款")).toBeTruthy();
  expect(screen.getByText("当前系列 · 牧原下一季")).toBeTruthy();
});

it("历史选择器列出版本或旧文件名，异常详情不会开放其他记录的下载", async () => {
  const historical = { id: "historical", createdAt: "2026-11-24T12:00:00Z", format: "pdf",
    quality: "standard", aspect: "original", status: "succeeded", fileName: "旧样册.pdf" };
  const saved = { ...historical, id: "saved", fileName: "冬日样册.pdf",
    lookbookVersion: { collectionName: "冬日通勤", lookCount: 2 } };
  const foreign = { ...saved, id: "unexpected", fileName: "另一份.pdf" };
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (String(url).includes("exports?")) return Response.json({ items: [saved, historical] });
    if (String(url).endsWith("/historical")) return Response.json(historical);
    if (String(url).endsWith("/saved")) return Response.json(foreign);
    throw new Error("选择历史记录不应创建新导出");
  }));
  const view = render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()}
    source={{ type: "collection", collectionId: "series", name: "当前系列名称", previewUrl: "/current-cover" }} /></BoardProjectContext.Provider>);
  await screen.findByRole("button", { name: "导出当前系列" });
  const select = view.container.querySelector("select");
  if (!select) throw new Error("缺少历史版本选择器");
  expect([...select.options].find(option => option.value === saved.id)?.text).toContain("冬日通勤 · 2 款");
  expect([...select.options].find(option => option.value === historical.id)?.text).toContain("旧样册.pdf");
  fireEvent.change(select, { target: { value: historical.id } });
  const summary = within(await screen.findByRole("region", { name: "样册版本" }));
  expect(summary.getByText("这条导出记录未提供版本摘要。")).toBeTruthy();
  expect(summary.queryByText("受理版本")).toBeNull();
  await screen.findByRole("button", { name: "下载 PDF" });
  fireEvent.change(select, { target: { value: saved.id } });
  await screen.findByText("未能确认所选的导出记录，请重新读取。");
  expect(screen.queryByRole("button", { name: "下载 PDF" })).toBeNull();
  expect(screen.queryByRole("region", { name: "样册版本" })).toBeNull();
  expect(screen.queryByText("另一份.pdf")).toBeNull();
});

it("已有历史 PDF 时等待当前系列保存，回执超时后使用原键确认，重复点击只提交一次", async () => {
  const historical = { id: "delivered", format: "pdf", aspect: "original", quality: "standard",
    status: "succeeded", createdAt: "2026-11-24T12:00:00.000Z", fileName: "旧色板.pdf" };
  const keys: string[] = [];
  let allowSave!: () => void;
  const save = vi.fn(() => new Promise<void>(resolve => { allowSave = resolve; }));
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      keys.push(new Headers(init.headers).get("Idempotency-Key") ?? "");
      expect(JSON.parse(String(init.body))).toEqual({ sourceType: "collection", collectionId: "series", format: "pdf", quality: "standard" });
      if (keys.length === 1) return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
      return Response.json({ ...historical, id: "new-file", fileName: "新色板.pdf" });
    }
    if (String(input).includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (String(input).includes("exports?")) return Response.json({ items: [historical] });
    throw new Error("打开当前系列不应默认读取旧文件");
  });
  vi.stubGlobal("fetch", fetcher);
  const modal = <BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()} beforeCreate={save}
    source={{ type: "collection", collectionId: "series", name: "新色板", previewUrl: "/image" }} /></BoardProjectContext.Provider>;
  const first = render(modal);
  const create = await screen.findByRole("button", { name: "导出当前系列" });
  expect(screen.queryByRole("button", { name: "下载 PDF" })).toBeNull();
  fireEvent.click(create); fireEvent.click(create);
  expect(save).toHaveBeenCalledOnce();
  expect(keys).toHaveLength(0);
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  try {
    await act(async () => allowSave());
    expect(timeout).toHaveBeenCalledWith(20_000);
    await act(async () => deadline.abort(new DOMException("请求超时", "TimeoutError")));
  } finally { timeout.mockRestore(); }
  await screen.findByRole("button", { name: "确认原导出" });
  expect(keys).toHaveLength(1);
  first.unmount();
  render(modal);
  fireEvent.click(await screen.findByRole("button", { name: "确认原导出" }));
  await screen.findByText("新色板.pdf");
  expect(save).toHaveBeenCalledOnce();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
});

it("系列历史读取失败先重查，恢复到仍在处理的记录并等待它完成", async () => {
  const item = { id: "finished", format: "pdf", aspect: "original", quality: "standard", status: "succeeded",
    createdAt: "2026-11-24T12:00:00.000Z", fileName: "旧文件.pdf" };
  const active = { ...item, id: "rendering", status: "running", fileName: null };
  let reads = 0, statusReads = 0;
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") throw new Error("恢复不应提交任务");
    if (String(url).includes("capabilities")) return Response.json({ downloadLinkHours: 24 });
    if (String(url).includes("exports?")) return ++reads === 1 ? Response.json({ message: "暂时不可读" }, { status: 503 })
      : Response.json({ items: [item, active] });
    if (String(url).endsWith("/rendering")) return Response.json(++statusReads === 1 ? active : { ...item, id: active.id, fileName: "后台完成.pdf" });
    throw new Error("恢复必须选择在途任务");
  });
  vi.stubGlobal("fetch", fetcher);
  render(<BoardProjectContext.Provider value="project"><ExportModal onClose={vi.fn()}
    source={{ type: "collection", collectionId: "resume", name: "系列", previewUrl: "/image" }} /></BoardProjectContext.Provider>);
  const retry = await screen.findByRole("button", { name: "重试读取导出历史" });
  expect(screen.getByText(/已有导出任务可能仍在后台处理/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "仍导出当前系列" })).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByText("后台完成.pdf");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
});

it("批次提交中关闭再打开，迟到的任务编号补回原比例，不重新 POST", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let posts = 0;
  const job = (aspect: string) => ({ id: "ready-" + aspect, format: "png", quality: "standard",
    aspect, status: "succeeded", createdAt: new Date().toISOString() });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts++;
      const { aspect } = JSON.parse(String(init.body)) as { aspect: string };
      await gate;
      return Response.json(job(aspect));
    }
    const url = String(input);
    return Response.json(url.includes("capabilities") ? { downloadLinkHours: 24 }
      : url.includes("exports?") ? { items: [] } : job(url.split("ready-").at(-1) ?? ""));
  }));
  const modal = <BoardProjectContext.Provider value="p"><ExportModal onClose={vi.fn()}
    source={{ type: "asset", assetId: "late-receipt", previewUrl: "/look.jpg" }} /></BoardProjectContext.Provider>;
  const first = render(modal);
  fireEvent.click(await screen.findByRole("button", { name: "批量导出四种比例" }));
  await waitFor(() => expect(posts).toBe(4));
  first.unmount();
  render(modal);
  await screen.findByRole("status", { name: "批量导出进度" });
  await act(async () => release());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "下载 PNG" })).toHaveLength(4));
  expect(posts).toBe(4);
});
