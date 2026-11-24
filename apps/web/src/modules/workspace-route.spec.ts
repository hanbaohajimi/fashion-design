import { describe, expect, it } from "vitest";
import { workspaceRoute } from "./workspace-route";
import { guideSurfaceForPath } from "../components/feature-guide/guide-model";
import {
  projectDestinationHref,
  WORKSPACE_TOOL_GROUPS,
  canvasShortcut,
  homeShortcutHref,
} from "./projects/workspace-tools";
import { isStudioTab, STUDIO_TABS } from "./studio/studio-navigation";

describe("工作区路由与功能入口", () => {
  it.each([null, "", "tech", "realtime", "删除项目", "javascript:alert(1)", "../studio"])("忽略无效的首页快捷功能 %s", value => {
    expect(canvasShortcut(value)).toBeNull();
  });
  it("首页服装生成交给画布打开，试衣间直接使用独立页", () => {
    expect(homeShortcutHref("project-a", "image")).toBe("/project-a?openTool=image");
    expect(canvasShortcut("image")).toMatchObject({ canvasEntry: "image" });
    expect(homeShortcutHref("project-a", "fitting-room")).toBe("/fitting-room?projectId=project-a");
    expect(projectDestinationHref("project-a", "fitting-room")).toBe("/fitting-room?projectId=project-a");
    expect(canvasShortcut("fitting-room")).toBeNull();
    expect(canvasShortcut("experiments")).toBeNull();
    expect(canvasShortcut("patterns")).toBeNull();
    expect(canvasShortcut("presentation")).toBeNull();
  });
  it("历史服装秀快捷链接仍打开画布内的服装秀", () => {
    expect(canvasShortcut("runway")).toMatchObject({ canvasEntry: "project-runway" });
  });
  it.each([
    "/",
    "/projects",
    "/assets",
    "/fitting-room",
    "/fabrics",
    "/trends",
    "/review/token",
    "/auth/confirm",
    "/prototypes/demo",
  ])("%s 不建立项目草稿范围", (path) => {
    expect(workspaceRoute(path).projectId).toBeNull();
    expect(workspaceRoute(path).canvas).toBe(false);
  });
  it("仅项目画布启用独立外框，工作室保持文档布局", () => {
    expect(workspaceRoute("/project-1")).toMatchObject({
      projectId: "project-1",
      canvas: true,
      document: false,
    });
    expect(workspaceRoute("/project-1/studio")).toMatchObject({
      projectId: "project-1",
      canvas: false,
      studio: true,
      document: true,
    });
    expect(guideSurfaceForPath("/assets")).toBe("assets");
    expect(guideSurfaceForPath("/review/token")).toBeNull();
  });
  it("导航仅提供当前工作台，退役的摄像头试穿不再是工作台标签", () => {
    const destinations = WORKSPACE_TOOL_GROUPS.flatMap((group) =>
      group.items.map((item) => item.value),
    );
    expect(destinations).toEqual(["canvas", "planning", "fitting-room", "runway"]);
    expect(projectDestinationHref("project-a", "fitting-room")).toBe(
      "/fitting-room?projectId=project-a",
    );
    expect(STUDIO_TABS.map(({ value }) => value)).toEqual(["planning", "runway"]);
    expect(isStudioTab("realtime")).toBe(false);
  });
});
