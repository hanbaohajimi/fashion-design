import { describe, expect, it, vi } from "vitest";
import { readCreationResource, snapshotCreationResource } from "./canvas-creation-resources";

function collectionStore(taskIds: string[], canceledIds: string[] = []) {
  const hero = { id: "hero", width: 768, height: 1024, generationTaskId: null };
  const store = {
    collection: { findFirst: async () => ({
      name: "披肩系列", heroAssetId: hero.id, looks: [{ designAssetId: hero.id }],
      generationTasks: taskIds.map(id => ({ id })),
    }) },
    designAsset: { findMany: async () => [hero] },
    generationTask: { findMany: vi.fn(async () => canceledIds.map(id => ({
      id, status: "CANCELED", errorMessage: null, updatedAt: new Date(),
    }))) },
  };
  return store as unknown as Parameters<typeof readCreationResource>[0];
}

describe("系列创作记录", () => {
  it("只有核心款时已完成系列绑定，不把空任务列表判为已取消", async () => {
    const db = collectionStore([]);
    const snapshot = await snapshotCreationResource(db, "project", { kind: "collection", id: "collection" });
    const record = await readCreationResource(db, "project", snapshot);
    expect(record.status).toBe("completed");
    expect(record.assets.map(asset => asset.id)).toEqual(["hero"]);
    expect(record.updatedAt).toBeNull();
    expect(db.generationTask.findMany).not.toHaveBeenCalled();
  });

  it.each([
    { canceled: [], expected: "queued" },
    { canceled: ["task"], expected: "canceled" },
  ])("记录了任务时区分未读到任务和真正取消：$expected", async ({ canceled, expected }) => {
    const db = collectionStore(["task"], canceled);
    const snapshot = await snapshotCreationResource(db, "project", { kind: "collection", id: "collection" });
    expect((await readCreationResource(db, "project", snapshot)).status).toBe(expected);
  });
});
