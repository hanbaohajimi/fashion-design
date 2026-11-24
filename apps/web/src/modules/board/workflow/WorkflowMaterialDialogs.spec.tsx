// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkflowFabricDialog } from "./WorkflowMaterialDialogs";

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("makes the 31st and 61st fabrics accessible", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://local");
    expect(url.pathname).toBe("/api/fabrics");
    const page = Number(url.searchParams.get("page"));
    return new Response(JSON.stringify({ total: 61, hasMore: page < 3, items: Array.from({ length: page === 3 ? 1 : 30 }, (_, i) => ({ id: String((page - 1) * 30 + i + 1), tags: [`面料 ${(page - 1) * 30 + i + 1}`] })) }));
  }));
  const add = vi.fn(async () => undefined);
  render(<WorkflowFabricDialog
    onAdd={add}
    onOpenLibrary={async () => undefined}
    onClose={() => undefined}
    returnFocusSelector="[data-material-trigger]"
  />);
  await screen.findByRole("button", { name: "面料 30" });
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  await screen.findByRole("button", { name: "面料 31" });
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  fireEvent.click(await screen.findByRole("button", { name: "面料 61" }));
  expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: "61" }));
});

it("打开完整面料库失败后保留选择面板并可重试", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [], total: 0 })));
  const open = vi.fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error("画布保存尚未完成"))
    .mockResolvedValueOnce(undefined);
  render(<WorkflowFabricDialog
    onAdd={async () => undefined}
    onOpenLibrary={open}
    onClose={() => undefined}
    returnFocusSelector='[data-guide="workspace-functions"]'
  />);
  const button = screen.getByRole("button", { name: "完整面料库" });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("画布保存尚未完成");
  expect(screen.getByRole("dialog", { name: "选择面料" }).hasAttribute("open")).toBe(true);
  expect(button.hasAttribute("disabled")).toBe(false);
  fireEvent.click(button);
  expect(open).toHaveBeenCalledTimes(2);
});
