import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { AgentConversationsService } from "./agent-conversations.service";

const now = new Date("2026-11-21T00:00:00Z");
const conversation = {
  id: "conversation-a",
  projectId: "project-a",
  createdById: "user-a",
  title: "夹克设计",
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
  project: { deletedAt: null },
};

function setup() {
  const database = {
    agentConversation: {
      create: vi.fn().mockResolvedValue(conversation),
      findMany: vi.fn().mockResolvedValue([conversation]),
      findFirst: vi.fn().mockResolvedValue(conversation),
      findUnique: vi.fn().mockResolvedValue(conversation),
    },
  };
  const access = { require: vi.fn().mockResolvedValue({}) };
  const assistant = { messages: vi.fn(), recoverStream: vi.fn() };
  const service = new AgentConversationsService(database as never, assistant as never, access as never);
  return { database, access, assistant, service };
}

describe("current assistant conversations", () => {
  it("creates a current conversation even when the caller omits mode", async () => {
    const { database, access, service } = setup();
    await expect(service.create("user-a", "project-a", { title: conversation.title }))
      .resolves.toMatchObject({ id: conversation.id, mode: "workflow" });
    expect(access.require).toHaveBeenCalledWith("user-a", "project-a");
    expect(database.agentConversation.create).toHaveBeenCalledWith({
      data: { createdById: "user-a", projectId: "project-a", title: conversation.title },
    });
  });

  it("paginates only the account's active conversations in the current project", async () => {
    const { database, service } = setup();
    const page = await service.list("user-a", "project-a", { limit: 1, cursor: "conversation-previous" });
    expect(database.agentConversation.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { archivedAt: null, createdById: "user-a", projectId: "project-a" },
      cursor: { id: "conversation-previous" },
      skip: 1,
    }));
    expect(page.items.map(item => item.id)).toEqual([conversation.id]);
  });

  it("returns unavailable when the conversation ID is no longer present", async () => {
    const { database, service } = setup();
    database.agentConversation.findFirst.mockResolvedValueOnce(null);
    await expect(service.get("user-a", "project-a", "removed")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("reads current messages and recovers streams for the conversation owner", async () => {
    const { assistant, service } = setup();
    const messages = { items: [], nextCursor: null };
    assistant.messages.mockResolvedValueOnce(messages);
    await expect(service.messages("user-a", conversation.id, { limit: 50 })).resolves.toBe(messages);
    expect(assistant.messages).toHaveBeenCalledWith("user-a", conversation.id, { limit: 50 });
    await service.recoverStream("user-a", conversation.id, "request-1");
    expect(assistant.recoverStream).toHaveBeenCalledWith("user-a", conversation.id, "request-1");
  });

  it("blocks a different account before message reads or stream recovery", async () => {
    const { assistant, service } = setup();
    await expect(service.messages("other-account", conversation.id, { limit: 50 })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.recoverStream("other-account", conversation.id, "request-1")).rejects.toBeInstanceOf(ForbiddenException);
    expect(assistant.messages).not.toHaveBeenCalled();
    expect(assistant.recoverStream).not.toHaveBeenCalled();
  });
});
