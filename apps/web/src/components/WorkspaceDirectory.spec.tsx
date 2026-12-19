// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceChrome } from "./WorkspaceChrome";
import { ArchiveNavigation, WorkspaceDirectoryToggle } from "./WorkspaceDirectory";
import { readNavigationPreference, saveNavigationPreference } from "./workspace-navigation-preferences";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("键盘展开目录后，收起按钮显示提示时按一次 Escape 即可收起并返回焦点", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(),
  }));
  saveNavigationPreference("designer", "document", false);
  render(<WorkspaceChrome accountId="designer" kind="document" routeKey="/" announceConnection={false}>
    <ArchiveNavigation current="home" />
    <WorkspaceDirectoryToggle />
  </WorkspaceChrome>);
  const reopen = screen.getByRole("button", { name: "展开工作区目录" });
  fireEvent.click(reopen, { detail: 0 });
  const close = screen.getByRole("button", { name: "收起工作区目录" });
  // jsdom does not carry keyboard focus visibility through the deferred focus().
  const matches = close.matches.bind(close);
  vi.spyOn(close, "matches").mockImplementation(selector => selector === ":focus-visible" || matches(selector));
  await waitFor(() => expect(document.activeElement).toBe(close));
  await waitFor(() => expect(close.getAttribute("aria-describedby")).toBeTruthy());
  fireEvent.keyDown(close, { key: "Escape" });
  expect(readNavigationPreference("designer", "document")).toBe(false);
  expect(screen.queryByRole("complementary", { name: "工作区目录" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(reopen));
});

it("首页的「发现」是直达时尚趋势报告的一级链接", () => {
  render(<ArchiveNavigation current="home" />);
  const navigation = within(
    screen.getByRole("navigation", { name: "工作区导航" }),
  );
  const trends = navigation.getByRole("link", { name: "发现" });
  expect(trends.getAttribute("href")).toBe("/trends");
  expect(navigation.queryByRole("button", { name: "发现" })).toBeNull();
  expect(navigation.queryByRole("link", { name: "趋势洞察" })).toBeNull();
  expect(navigation.getByRole("link", { current: "page" }).textContent).toBe(
    "首页",
  );
});

it("趋势报告页仅高亮「发现」", () => {
  render(<ArchiveNavigation current="trends" />);
  expect(screen.getByRole("link", { current: "page" }).textContent).toBe("发现");
});
