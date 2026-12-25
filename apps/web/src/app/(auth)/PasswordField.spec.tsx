// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AuthPageLayout } from "./AuthPageLayout";
import { PasswordField } from "./PasswordField";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("认证页面使用完整的原彩色标志，点击字标或图形都回到首页", () => {
  render(<AuthPageLayout title="登录"><form /></AuthPageLayout>);
  const home = screen.getByRole("link", { name: "Atelier 首页" });
  expect(home.getAttribute("href")).toBe("/");
  expect(home.textContent).toBe("Atelier");
  expect(home.querySelector("img")?.getAttribute("src")).toBe("/branding/logo-original-transparent-1024.webp");
  expect(screen.getByRole("complementary").querySelectorAll("img")).toHaveLength(1);
});

it("密码默认隐藏，切换不提交也不改变输入，移出整组或提交后恢复隐藏", () => {
  const submit = vi.fn((event) => event.preventDefault());
  render(
    <form onSubmit={submit}>
      <PasswordField id="password" name="password" label="密码" autoComplete="current-password" />
      <button type="submit">登录</button>
    </form>,
  );
  const field = screen.getByLabelText<HTMLInputElement>("密码");
  const toggle = screen.getByRole("button", { name: "显示密码" });
  expect(field.type).toBe("password");
  fireEvent.change(field, { target: { value: "example" } });
  fireEvent.click(toggle);
  expect(field.type).toBe("text");
  expect(field.value).toBe("example");
  expect(field.autocomplete).toBe("current-password");
  expect(toggle.getAttribute("aria-label")).toBe("隐藏密码");
  expect(submit).not.toHaveBeenCalled();
  fireEvent.blur(toggle, { relatedTarget: field });
  expect(field.type).toBe("text");
  fireEvent.blur(field, { relatedTarget: screen.getByText("登录") });
  expect(field.type).toBe("password");
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("登录"));
  expect(submit).toHaveBeenCalledOnce();
  expect(field.type).toBe("password");
});

it("两个设密字段可以独立切换，Escape 和窗口失焦会隐藏，禁用时不可查看", () => {
  render(
    <form>
      <PasswordField id="first" label="新密码" autoComplete="new-password" />
      <PasswordField id="second" label="确认新密码" autoComplete="new-password" disabled />
    </form>,
  );
  const first = screen.getByLabelText<HTMLInputElement>("新密码");
  const second = screen.getByLabelText<HTMLInputElement>("确认新密码");
  const toggle = screen.getByRole("button", { name: "显示新密码" });
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("button", { name: "显示确认新密码" }));
  expect(first.type).toBe("text");
  expect(second.type).toBe("password");
  fireEvent.keyDown(first, { key: "Escape" });
  expect(first.type).toBe("password");
  fireEvent.click(toggle);
  fireEvent.blur(window);
  expect(first.type).toBe("password");
  fireEvent.click(toggle);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(first.type).toBe("password");
});
