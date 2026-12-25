// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmClient } from "./auth/confirm/ConfirmClient";
import LoginPage from "./login/page";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("../../modules/auth/AuthProvider", () => ({ announceSessionChange: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("登录时邮箱和密码均为空，只处理第一处错误，不提交请求", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  render(<LoginPage />);
  const email = screen.getByLabelText<HTMLInputElement>("邮箱地址");
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "登录" });
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  expect(document.activeElement).toBe(email);
  expect(email.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  expect(fireEvent.invalid(screen.getByLabelText("密码"))).toBe(false);
  fireEvent.change(email, { target: { value: "user@example.com" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(fireEvent.invalid(screen.getByLabelText("密码"))).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it("找回密码沿用邮箱，重发失败可重试，成功后重新聚焦回执", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ message: "发送失败" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  render(<LoginPage />);
  const email = screen.getByLabelText<HTMLInputElement>("邮箱地址");
  await waitFor(() => expect(email.disabled).toBe(false));
  fireEvent.change(email, { target: { value: "user@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "首次设密或忘记密码" }));
  expect(email.value).toBe("user@example.com");
  fireEvent.click(screen.getByRole("button", { name: "发送设密邮件" }));
  const status = await screen.findByRole("status");
  expect(status.textContent).toContain("user@example.com");
  const resend = screen.getByRole("button", { name: "重新发送" });
  fireEvent.click(resend);
  expect((await screen.findByRole("alert")).textContent).toContain("发送失败");
  expect(status.textContent).not.toContain("再次申请");
  resend.focus();
  fireEvent.click(resend);
  await waitFor(() => expect(status.textContent).toContain("再次申请"));
  expect(document.activeElement).toBe(status);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it("设密指向当前有误的字段，验证通过前不发送请求", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", request);
  window.history.replaceState(null, "", `/auth/confirm#type=recovery&token_hash=${"x".repeat(32)}`);
  render(<ConfirmClient />);
  const password = await screen.findByLabelText("新密码");
  const confirm = screen.getByLabelText("确认新密码");
  const submit = screen.getByRole("button", { name: "保存密码" });
  fireEvent.change(password, { target: { value: "short" } });
  fireEvent.change(confirm, { target: { value: "other" } });
  fireEvent.click(submit);
  expect(document.activeElement).toBe(password);
  expect(password.getAttribute("aria-invalid")).toBe("true");
  expect(password.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  fireEvent.change(password, { target: { value: "eight-chars" } });
  fireEvent.click(submit);
  expect(document.activeElement).toBe(confirm);
  expect(confirm.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  expect(password.hasAttribute("aria-invalid")).toBe(false);
  expect(request).not.toHaveBeenCalled();
  fireEvent.change(confirm, { target: { value: "eight-chars" } });
  fireEvent.click(submit);
  await screen.findByRole("heading", { name: "密码已设置" });
  expect(request).toHaveBeenCalledTimes(1);
});
