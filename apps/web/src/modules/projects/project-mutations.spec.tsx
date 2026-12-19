// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectGrid } from "./ProjectGrid";
import { projectKeys } from "./project-cache";
import type { Project } from "./project-types";
import { useDeleteProject, useDuplicateProject, useProjects, useUpdateProject } from "./use-projects";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ session: { user: { id: "owner" } } }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const project: Project = {
  id: "winter", name: "冬日通勤", archived: false, assetCount: 0,
  coverAssetId: null, coverUrl: null, createdAt: "2026-12-01", updatedAt: "2026-12-01",
};

function FilteredGrid() {
  const list = useProjects("冬日", "active");
  const rename = useUpdateProject();
  const remove = useDeleteProject();
  return (
    <ProjectGrid
      resultKey="冬日"
      projects={list.data?.pages[0]?.items ?? []}
      duplicatingProjectIds={new Set()}
      onRename={async (source, name) => {
        await rename.mutateAsync({ id: source.id, input: { name }, source });
      }}
      onDelete={source => remove.mutateAsync(source.id)}
      onArchive={vi.fn()}
      onDuplicate={vi.fn()}
      onRestore={vi.fn()}
    />
  );
}

async function start(action: "重命名" | "删除") {
  const first = Promise.withResolvers<Response>();
  let items = [project];
  const write = vi.fn().mockReturnValueOnce(first.promise).mockImplementation(() => {
    items = [];
    return Promise.resolve(action === "删除"
      ? new Response(null, { status: 204 })
      : Response.json({ ...project, name: "春季新品" }));
  });
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
    init.method ? write() : Promise.resolve(Response.json({ items, total: items.length, hasMore: false })));
  render(<QueryClientProvider client={new QueryClient()}><FilteredGrid /></QueryClientProvider>);
  fireEvent.click(await screen.findByLabelText("冬日通勤 项目操作"));
  fireEvent.click(screen.getByRole("button", { name: action }));
  return async () => {
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    first.resolve(Response.json({ message: "暂时无法保存，请重试" }, { status: 503 }));
    expect((await screen.findByRole("alert")).textContent).toContain("暂时无法保存");
  };
}

it("搜索中改名离开筛选范围，失败保留输入，重试成功才移除卡片", async () => {
  const fail = await start("重命名");
  const input = screen.getByRole<HTMLInputElement>("textbox", { name: "项目名称" });
  fireEvent.change(input, { target: { value: "春季新品" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await fail();
  expect(input.isConnected).toBe(true);
  expect(input.value).toBe("春季新品");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
});

it("删除失败仍显示确认面板和错误，重试成功才移除卡片", async () => {
  const fail = await start("删除");
  const confirm = screen.getByRole("button", { name: "确认删除" });
  fireEvent.click(confirm);
  await fail();
  expect(confirm.isConnected).toBe(true);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
});

it("创建副本不把旧搜索中的源项目写回较新的列表", async () => {
  const client = new QueryClient();
  const key = projectKeys.list("", "active", "owner");
  const page = (items: Project[]) => ({ pages: [{ items, total: items.length }], pageParams: [1] });
  client.setQueryData(projectKeys.list("冬日", "active", "owner"), page([project]));
  const latest = page([{ ...project, name: "冬日通勤修订版" }]);
  client.setQueryData(key, latest);
  vi.stubGlobal("fetch", async () => Response.json({ ...project, id: "copy" }));
  const { result } = renderHook(useDuplicateProject, {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await act(async () => {
    await result.current.mutateAsync({ idempotencyKey: "once", projectId: project.id });
  });
  expect(client.getQueryData(key)).toEqual(latest);
});
