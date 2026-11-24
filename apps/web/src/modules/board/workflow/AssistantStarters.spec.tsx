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
});
