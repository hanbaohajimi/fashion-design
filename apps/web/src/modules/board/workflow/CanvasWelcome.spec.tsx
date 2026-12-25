// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantWindowContext, type AssistantWindowControls } from "../../../components/AssistantWindow";
import { CanvasWelcome } from "./CanvasWelcome";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function actions() {
  return { onStart: vi.fn(), onUpload: vi.fn(), onSketch: vi.fn() };
}

describe("CanvasWelcome", () => {
  it("labels desktop actions and keeps keyboard activation and the read-only state intact", () => {
    const callbacks = actions();
    const { rerender } = render(<CanvasWelcome {...callbacks} canEdit assistantOpen={false} />);
    for (const name of ["描述设计想法", "上传参考图", "绘制草图"]) {
      const button = screen.getByRole("button", { name });
      expect(button.textContent).toContain(name);
      fireEvent.click(button, { detail: 0 });
    }
    expect(callbacks.onStart).toHaveBeenCalledWith(true);
    expect(callbacks.onUpload).toHaveBeenCalledOnce();
    expect(callbacks.onSketch).toHaveBeenCalledOnce();

    rerender(<CanvasWelcome {...callbacks} canEdit={false} assistantOpen={false} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("heading").textContent).toBe("白板中还没有素材");
  });

  it("keeps actions clear of the floating assistant and stops observing when the empty state ends", async () => {
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      observe = vi.fn();
      disconnect = disconnect;
    });
    const controls: AssistantWindowControls = {
      mode: "floating",
      floatingSurface: null,
      canDock: true,
      setPresentation: vi.fn(),
      close: vi.fn(),
      reset: vi.fn(),
      dragProps: {},
    };
    const callbacks = actions();
    const welcome = (value: AssistantWindowControls) => (
      <AssistantWindowContext.Provider value={value}>
        <CanvasWelcome {...callbacks} canEdit assistantOpen />
      </AssistantWindowContext.Provider>
    );
    const { rerender, unmount } = render(welcome(controls));
    expect(screen.queryByRole("button", { name: "描述设计想法" })).toBeNull();
    const frame = screen.getByRole("region", { name: "开始创作" });
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 92, 976, 500));
    const dialog = document.createElement("dialog");
    dialog.open = true;
    const measure = vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(new DOMRect(580, 16, 400, 440));
    rerender(welcome({ ...controls, floatingSurface: { current: dialog } }));
    const content = screen.getByRole("heading").parentElement;
    if (!content) throw new Error("未找到画布起步区");
    expect(frame.style.paddingInline).toBe("210px");
    expect(content.style.transform).toBe("translateX(-210px)");

    measure.mockClear().mockReturnValue(new DOMRect(20, 16, 400, 440));
    dialog.setAttribute("data-adjusting", "");
    dialog.style.left = "20px";
    await Promise.resolve();
    expect(measure).not.toHaveBeenCalled();
    dialog.removeAttribute("data-adjusting");
    await waitFor(() => expect(content.style.transform).toBe("translateX(210px)"));
    expect(frame.style.paddingInline).toBe("210px");

    dialog.open = false;
    await waitFor(() => expect(content.style.transform).toBe(""));
    expect(frame.style.paddingInline).toBe("");
    dialog.open = true;
    await waitFor(() => expect(content.style.transform).toBe("translateX(210px)"));

    rerender(welcome(controls));
    expect(frame.style.paddingInline).toBe("");
    expect(content.style.transform).toBe("");
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    measure.mockClear();
    dialog.style.left = "30px";
    await Promise.resolve();
    expect(measure).not.toHaveBeenCalled();
  });
});
