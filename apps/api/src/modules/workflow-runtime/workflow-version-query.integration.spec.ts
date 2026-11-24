import { ensureWorkflowNodeVersions, prisma } from "@fashion/db";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";

it("binds a new baseline to the latest version of each source, including long histories", async () => {
  const user = await prisma.user.create({ data: { email: `versions-${randomUUID()}@example.com`, ownedWorkspaces: { create: { name: "Version query", projects: { create: { name: "History" } } } } },
    include: { ownedWorkspaces: { include: { projects: true } } } });
  const projectId = user.ownedWorkspaces[0]?.projects[0]?.id;
  if (!projectId) throw new Error("Missing test project");
  const nodeId = randomUUID(), otherId = randomUUID(), targetId = randomUUID();
  try {
    await prisma.workflowGraph.create({ data: { projectId, nodes: { create: [
      ...[nodeId, otherId].map(id => ({ id, kind: "asset", type: "reference_text", title: "Current", payload: { text: "Current design" }, x: 0, y: 0 })),
      { id: targetId, kind: "tool", type: "generate_text", title: "Read sources", payload: {}, x: 0, y: 0 },
    ] } } });
    await prisma.workflowEdge.createMany({ data: [nodeId, otherId].map(sourceNodeId => ({
      id: randomUUID(), projectId, sourceNodeId, targetNodeId: targetId, sourcePort: "out", targetPort: "reference",
    })) });
    for (let batch = 0; batch < 20; batch++) await prisma.workflowNodeVersion.createMany({ data: Array.from({ length: 500 }, (_, index) => ({
      projectId, nodeId, version: batch * 500 + index + 1, graphRevision: batch * 500 + index, kind: "asset", type: "reference_text", title: "History", payload: { text: "Historical design" }, inputBindings: [], origin: "user",
    })) });
    await prisma.workflowNodeVersion.createMany({ data: [1, 2].map(version => ({
      projectId, nodeId: otherId, version, graphRevision: version, kind: "asset", type: "reference_text",
      title: "Other", payload: {}, inputBindings: [], origin: "user",
    })) });
    const versions = await prisma.$transaction((tx) => ensureWorkflowNodeVersions(tx, projectId, 10000));
    expect(versions.size).toBe(3);
    expect(versions.get(nodeId)?.version).toBe(10000);
    expect(versions.get(otherId)?.version).toBe(2);
    expect(versions.get(targetId)).toMatchObject({
      version: 1, baseline: true,
      inputBindings: expect.arrayContaining([nodeId, otherId].map(id =>
        expect.objectContaining({ sourceNodeId: id, sourceNodeVersionId: versions.get(id)?.id }))),
    });
    expect(await prisma.workflowNodeVersion.count({ where: { projectId } })).toBe(10003);
  } finally { await prisma.user.delete({ where: { id: user.id } }); }
});
