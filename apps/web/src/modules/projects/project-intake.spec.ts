import { describe, expect, it } from "vitest";

import { clearProjectIntake, peekProjectIntake, writeProjectIntake, type ProjectIntakeStorage } from "./project-intake";

function storage(): ProjectIntakeStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

describe("project intake handoff", () => {
  it("hands off the full draft including newlines and whitespace", () => {
    const store = storage();
    const prompt = `  先确认廓形，再看面料。\n${"这是一段参考文字。".repeat(150)}  `;
    writeProjectIntake(store, "project-1", prompt);

    expect(peekProjectIntake(store, "project-1")).toBe(prompt);
  });

  it("can keep a prompt during a failed first load", () => {
    const store = storage();
    writeProjectIntake(store, "project-3", "先保留品牌色");

    expect(peekProjectIntake(store, "project-3")).toBe("先保留品牌色");
    expect(peekProjectIntake(store, "project-3")).toBe("先保留品牌色");
    clearProjectIntake(store, "project-3");
    expect(peekProjectIntake(store, "project-3")).toBeNull();
  });

  it("loads older pending text as the same plain prompt", () => {
    const store = storage();
    store.setItem("fashion:project-intake:project-old", JSON.stringify({ version: 1, brief: "请先问我想做什么。" }));
    expect(peekProjectIntake(store, "project-old")).toBe("请先问我想做什么。");
  });

  it("does not surface malformed intake records as drafts", () => {
    const store = storage();
    store.setItem("fashion:project-intake:project-2", "not-json");

    expect(peekProjectIntake(store, "project-2")).toBeNull();
  });
});
