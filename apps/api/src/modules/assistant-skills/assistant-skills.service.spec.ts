import { createHash } from "node:crypto";
import { assistantSkillInputSchema } from "@fashion/shared";
import { describe, expect, it, vi } from "vitest";

import { AssistantSkillsService } from "./assistant-skills.service";

const record = (overrides: Record<string, unknown> = {}) => ({
  id: "skill-1",
  ownerId: "user-1",
  requestKey: "request-1",
  fingerprint: "fingerprint",
  name: "审阅当前方案",
  description: "检查当前设计",
  prompt: "请审阅当前方案",
  createdAt: new Date("2026-11-11T00:00:00.000Z"),
  updatedAt: new Date("2026-11-11T00:00:00.000Z"),
  ...overrides,
});

function harness() {
  const database = {
    assistantSkill: {
      count: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
  } as never;
  const access = { require: vi.fn() } as never;
  const service = new AssistantSkillsService(database, access);
  return { access, database, service } as unknown as {
    access: { require: ReturnType<typeof vi.fn> };
    database: {
      assistantSkill: {
        count: ReturnType<typeof vi.fn>;
        create: ReturnType<typeof vi.fn>;
        delete: ReturnType<typeof vi.fn>;
        findMany: ReturnType<typeof vi.fn>;
        findUnique: ReturnType<typeof vi.fn>;
      };
    };
    service: AssistantSkillsService;
  };
}

describe("assistant skills service", () => {
  it("lists the current owner's personal skills", async () => {
    const { access, database, service } = harness();
    access.require.mockResolvedValue({ workspaceId: "workspace-1" });
    database.assistantSkill.findMany.mockResolvedValue([record()]);

    const result = await service.list("user-1", "project-1");

    expect(database.assistantSkill.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: "user-1" },
      }),
    );
    expect(result.map((item) => item.id)).toEqual(["skill-1"]);
  });

  it("accepts personal skills and rejects the old shared request", () => {
    const input = { name: "审阅", prompt: "请检查袖口" };
    expect(assistantSkillInputSchema.parse(input)).toMatchObject({ scope: "PERSONAL" });
    expect(assistantSkillInputSchema.safeParse({ ...input, scope: "WORKSPACE" }).success).toBe(false);
  });

  it("replays an existing personal skill with its original fingerprint", async () => {
    const { database, service } = harness();
    const input = assistantSkillInputSchema.parse({ name: "审阅当前方案", description: "检查当前设计", prompt: "请审阅当前方案", scope: "PERSONAL" });
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    database.assistantSkill.findUnique.mockResolvedValue(record({ fingerprint }));
    await expect(service.create("user-1", "project-1", input, "request-1")).resolves.toMatchObject({ id: "skill-1", scope: "PERSONAL" });
    expect(database.assistantSkill.create).not.toHaveBeenCalled();
  });

  it("allows removing only the account's own skill", async () => {
    const { database, service } = harness();
    database.assistantSkill.findUnique.mockResolvedValueOnce(record({ ownerId: "others" })).mockResolvedValueOnce(record());
    await expect(service.remove("user-1", "project-1", "skill-1")).rejects.toMatchObject({ status: 403 });
    expect(database.assistantSkill.delete).not.toHaveBeenCalled();
    await expect(service.remove("user-1", "project-1", "skill-1")).resolves.toEqual({ ok: true });
    expect(database.assistantSkill.delete).toHaveBeenCalledWith({ where: { id: "skill-1" } });
  });
});
