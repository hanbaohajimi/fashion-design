// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantStarters } from "./AssistantStarters";

afterEach(cleanup);

describe("AssistantStarters", () => {
  it("prepares an editable collection prompt", () => {
    const onChoose = vi.fn();
    render(<AssistantStarters disabled={false} hasDraft={false} hasReferences={false} onChoose={onChoose} />);
    expect(screen.queryByRole("button", { name: "审阅当前方案" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "规划一个小系列" }));
    expect(onChoose).toHaveBeenCalledWith(expect.stringContaining("规划一个"));
  });

  it("起步预览整行可点击，已有正文时仍能上传且不会覆盖草稿", () => {
    const onChoose = vi.fn();
    const onUpload = vi.fn();
    const props = { disabled: false, hasReferences: false, onChoose, onUpload };
    const { rerender } = render(<AssistantStarters {...props} hasDraft={false} />);
    const garment = screen.getByRole("button", { name: "设计一件服装", description: /藏蓝色立领风衣/ });
    fireEvent.click(screen.getByText(/藏蓝色立领风衣/));
    expect(onChoose).toHaveBeenCalledWith(expect.stringContaining("秋冬通勤风衣"));

    rerender(<AssistantStarters {...props} hasDraft />);
    expect(garment.hasAttribute("disabled")).toBe(true);
    fireEvent.click(garment);
    fireEvent.click(screen.getByRole("button", { name: "上传参考图片" }));
    expect(onUpload).toHaveBeenCalledOnce();
    expect(onChoose).toHaveBeenCalledOnce();
  });

  it("引用后可选择分析，恢复草稿期间起步选项不可用", () => {
    const onChoose = vi.fn();
    const props = { hasDraft: false, hasReferences: true, onChoose, onUpload: vi.fn() };
    const { rerender } = render(<AssistantStarters {...props} disabled />);
    expect(screen.queryByRole("button", { name: "上传参考图片" })).toBeNull();
    const analyze = screen.getByRole("button", { name: "分析参考素材" });
    fireEvent.click(analyze);
    expect(onChoose).not.toHaveBeenCalled();
    rerender(<AssistantStarters {...props} disabled={false} />);
    fireEvent.click(analyze);
    expect(onChoose).toHaveBeenCalledWith(expect.stringContaining("暂不生成图片"));
  });
});
