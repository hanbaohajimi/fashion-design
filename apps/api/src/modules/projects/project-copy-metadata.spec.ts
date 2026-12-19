import type { Prisma } from "@fashion/db";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  emptyProjectDesignContext,
  projectDesignContextStateSchema,
} from "../design-context/design-context.schemas";
import { projectCopyContext, projectCopyName } from "./project-copy-metadata";
import { createProjectSchema } from "./projects.schemas";

describe("项目副本标题", () => {
  it.each([
    ["春季通勤", "春季通勤 副本"],
    ["   ", "未命名项目 副本"],
    ["衣".repeat(80), "衣".repeat(77) + " 副本"],
    ["衣".repeat(75) + "🧵外套", "衣".repeat(75) + "🧵 副本"],
    ["衣".repeat(76) + "🧵外套", "衣".repeat(76) + " 副本"],
  ])("为 %s 保留完整后缀和字符", (name, expected) => {
    const result = projectCopyName(name);
    expect(result).toBe(expected);
    expect(createProjectSchema.parse({ name: result }).name).toBe(result);
  });
});

describe("项目副本设计目标", () => {
  it.each(["explicit", "inferred"] as const)("保留 %s 来源，清除历史、引文和原项目偏好", (origin) => {
    const source = projectDesignContextStateSchema.parse({
      ...emptyProjectDesignContext(),
      initialObjective: "旧目标",
      currentObjective: "春季通勤外套",
      objectiveOrigin: origin,
      objectiveSourceMessageId: "message",
      objectiveSourceQuote: "原对话中的引文",
      requirements: [{ id: "color", kind: "requirement", text: "灰色" }],
      preferences: [{ id: "fabric", kind: "preference", text: "羊毛" }],
    });
    const original = structuredClone(source);
    const copy = projectCopyContext(source);
    expectTypeOf(copy).toMatchTypeOf<Prisma.InputJsonObject>();
    expect(copy).toStrictEqual({
      ...emptyProjectDesignContext(),
      initialObjective: "春季通勤外套",
      currentObjective: "春季通勤外套",
      objectiveOrigin: origin,
    });
    expect(source).toStrictEqual(original);
  });

  it("保留旧项目的独立目标，缺失或无效的来源不会成为明确指令", () => {
    for (const input of [{}, { objectiveOrigin: "unknown" }, { objectiveOrigin: null }]) {
      expect(projectCopyContext({ currentObjective: "冬季外套", ...input })).toStrictEqual({
        ...emptyProjectDesignContext(),
        initialObjective: "冬季外套",
        currentObjective: "冬季外套",
      });
    }
  });

  it("空白、损坏或源自画布节点的目标均重置为空白上下文", () => {
    const goal = { currentObjective: "旧的自动目标", objectiveOrigin: "explicit" };
    const invalid: Prisma.JsonValue[] = [
      null, [], "错误格式", {}, { initialObjective: "仅剩旧目标" },
      { ...goal, currentObjective: "  " },
      { ...goal, currentObjective: 1 },
      { ...goal, currentObjective: "衣".repeat(4_001) },
      { ...goal, objectiveSourceNodeIds: ["node"] },
      { ...goal, objectiveSourceNodeIds: "node" },
      { ...goal, version: "unknown" },
    ];
    for (const value of invalid) {
      expect(projectCopyContext(value)).toStrictEqual(emptyProjectDesignContext());
    }
  });
});
