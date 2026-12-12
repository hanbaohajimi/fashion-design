// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ArchiveNavigation } from "./WorkspaceDirectory";

afterEach(cleanup);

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
