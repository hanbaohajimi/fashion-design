import { describe, expect, it } from "vitest";
import { guideSurfaceForPath } from "./guide-model";

describe("功能指引页面识别", () => {
  it.each([
    ["/", "home"],
    ["/projects", "projects"],
    ["/assets", "assets"],
    ["/fabrics", "fabrics"],
    ["/project-a", "workspace"],
    ["/project-a/", "workspace"],
    ["/project-a/studio", "studio"],
    ["/project-b/studio/", "studio"],
  ] as const)("将 %s 解析为 %s，共用项目内的页面导览", (path, surface) => {
    expect(guideSurfaceForPath(path)).toBe(surface);
  });

  it.each([
    "/login",
    "/trends",
    "/login/studio",
    "/auth",
    "/auth/confirm",
    "/share",
    "/share/public-token",
    "/prototypes",
    "/prototypes/desktop-agent-ui",
    "/project-a/studio/export",
    "/tldraw-translations/zh-cn",
    "/api/projects/project-a",
    "",
  ])("不在未支持的路由 %s 启动导览", (path) => {
    expect(guideSurfaceForPath(path)).toBeNull();
  });
});
