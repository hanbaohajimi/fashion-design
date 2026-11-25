// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyCanvasCreationDraft, type CreationInputBinding } from "@fashion/shared";
import { CreationComposer } from "./CreationComposer";
import type { CanvasUploadAttempt } from "./use-canvas-upload-batch";
import type { WorkflowGraph } from "./workflow-api";

vi.mock("../../../components/ui", async (original) => ({
  ...await original<typeof import("../../../components/ui")>(),
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../components/VoicePill", () => ({ VoicePill: () => null }));
vi.mock("../../../components/drafts/use-persistent-draft", () => ({ useDraftScope: () => null, usePersistentDraft: () => ({ ready: true, conflict: null, acknowledge: vi.fn() }) }));
afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function uploadField(container: HTMLElement) { const field = container.querySelector('input[type="file"]'); if (!field) throw new Error("缺少上传入口"); return field; }
const graph: WorkflowGraph = { projectId: "project", revision: 0, layoutRevision: 0, nodes: [], edges: [] };
function Harness({ onUpload, inputs = [] }: { onUpload: (attempt: CanvasUploadAttempt) => Promise<CreationInputBinding>; inputs?: CreationInputBinding[] }) {
  const [value, onChange] = useState(() => ({ ...emptyCanvasCreationDraft(), inputs }));
  return <CreationComposer creation={undefined} source={undefined} value={value} graph={graph} canEdit pending={false} submitting={false} pendingSave={false} onRetrySave={async () => {}} style={{}} onChange={onChange} onSave={async () => {}} onGenerate={async () => {}} onUpload={onUpload} />;
}

describe("上传参考期间的草稿", () => {
  it.each([15, 16])("已有 %i 项引用时只上传剩余名额内的文件，超额项可跳过", async count => {
    const inputs = Array.from({ length: count }, (_, i) => ({ id: `input-${i}`, nodeId: `node-${i}` }));
    const onUpload = vi.fn(async ({ row }: CanvasUploadAttempt) => ({ id: row.id, nodeId: row.name }));
    const view = render(<Harness onUpload={onUpload} inputs={inputs} />);
    const names = count === 15 ? ["最后一个名额.png", "多选的参考.png"] : ["多选的参考.png"];
    fireEvent.change(uploadField(view.container), { target: { files: names.map(name => new File(["sample"], name, { type: "image/png" })) } });
    await screen.findByText("当前已有16项引用，请移除一项后继续，或跳过这个文件。");
    expect(onUpload.mock.calls.map(([attempt]) => attempt.row.name)).toEqual(count === 15 ? ["最后一个名额.png"] : []);
    fireEvent.click(screen.getByRole("button", { name: "跳过 多选的参考.png" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "本次文件导入" })).toBeNull());
    expect(view.container.querySelectorAll("[data-creation-reference]")).toHaveLength(16);
    expect(onUpload).toHaveBeenCalledTimes(16 - count);
  });
  it("上传完成只追加实际引用，保留之后输入的文字和参数", async () => {
    const upload = deferred<CreationInputBinding>();
    const onUpload = vi.fn(() => upload.promise);
    const view = render(<Harness onUpload={onUpload} />);
    fireEvent.change(uploadField(view.container), { target: { files: [new File(["picture"], "ref.png", { type: "image/png" })] } });
    fireEvent.change(screen.getByRole("textbox", { name: "本次创作要求" }), { target: { value: "上传时输入的新要求" } });
    fireEvent.click(screen.getByRole("button", { name: "生成参数" }));
    fireEvent.click(screen.getByRole("radio", { name: "3张" }));
    await act(async () => upload.resolve({ id: "uploaded", nodeId: "source-2", assetId: "asset-2" }));
    await waitFor(() => expect(view.container.querySelector('[data-creation-reference="uploaded"]')).not.toBeNull());
    expect((screen.getByRole("textbox", { name: "本次创作要求" }) as HTMLTextAreaElement).value).toBe("上传时输入的新要求");
    expect(screen.getByRole("radio", { name: "3张" }).getAttribute("aria-checked")).toBe("true");
    expect(onUpload).toHaveBeenCalledTimes(1);
  });

  it("上传失败不清除同期编辑，离开后的迟到结果不作用于其他目标", async () => {
    const upload = deferred<CreationInputBinding>();
    const view = render(<Harness onUpload={() => upload.promise} />);
    fireEvent.change(uploadField(view.container), { target: { files: [new File(["picture"], "ref.png")] } });
    fireEvent.change(screen.getByRole("textbox", { name: "本次创作要求" }), { target: { value: "仍然保留" } });
    await act(async () => upload.reject(new Error("上传中断")));
    expect(screen.getByRole("alert").textContent).toBe("上传中断");
    expect((screen.getByRole("textbox", { name: "本次创作要求" }) as HTMLTextAreaElement).value).toBe("仍然保留");
    const late = deferred<CreationInputBinding>();
    view.unmount();
    const previous = render(<Harness onUpload={() => late.promise} />);
    fireEvent.change(uploadField(previous.container), { target: { files: [new File(["picture"], "late.png")] } });
    previous.unmount();
    const next = render(<Harness onUpload={vi.fn()} />);
    await act(async () => late.resolve({ id: "late", nodeId: "old-source" }));
    expect(next.container.querySelector("[data-creation-reference]")).toBeNull();
  });

  it("中间素材丢回执时保留已加入的引用，继续原项后补齐余下文件", async () => {
    const requests: { name: string; id: string }[] = [];
    const submit = async ({ row, save }: CanvasUploadAttempt) => {
      requests.push({ name: row.name, id: row.id });
      if (row.name === "细节.png" && !row.command) {
        save({ command: { type: "import_reference_image", mutationId: row.id, placement: "canvas", fileId: "detail" } });
        throw new Error("回执中断");
      }
      return { id: row.name, nodeId: row.name };
    };
    const view = render(<Harness onUpload={submit} />);
    fireEvent.change(uploadField(view.container), { target: { files: ["正面.png", "细节.png", "背面.png"].map(name => new File(["pattern"], name)) } });
    await screen.findByText("回执中断");
    expect(view.container.querySelectorAll("[data-creation-reference]")).toHaveLength(1);
    expect(requests.map(request => request.name)).toEqual(["正面.png", "细节.png"]);
    const retry = screen.getByRole("button", { name: "继续导入剩余文件" });
    fireEvent.click(retry); fireEvent.click(retry);
    await waitFor(() => expect(view.container.querySelectorAll("[data-creation-reference]")).toHaveLength(3));
    expect(requests.map(request => request.name)).toEqual(["正面.png", "细节.png", "细节.png", "背面.png"]);
    expect(requests[1]?.id).toBe(requests[2]?.id);
  });
});
