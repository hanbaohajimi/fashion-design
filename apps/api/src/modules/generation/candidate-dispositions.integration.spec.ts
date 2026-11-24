import { prisma } from "@fashion/db";
import { afterAll, expect, it, vi } from "vitest";
import { GenerationService } from "./generation.service";

afterAll(async () => prisma.$disconnect());

it("preserves concurrent choices on separate candidates and replays an unchanged choice", async () => {
  const service = new GenerationService(prisma, { cancel: vi.fn(), enqueue: vi.fn() }, {} as never, {} as never);
  const user = await prisma.user.create({ data: { email: `dispositions-${crypto.randomUUID()}@example.com` } });
  try {
    const images = Array.from({ length: 8 }, (_, index) => ({ assetId: `asset-${index}` }));
    const task = await prisma.generationTask.create({
      data: { userId: user.id, taskType: "t2i", input: {}, status: "SUCCEEDED", output: { images, seed: 42 } },
    });
    await Promise.all(images.map((_, index) =>
      service.setCandidateDisposition(user.id, task.id, index, index % 2 === 0 ? "adopted" : "dismissed"),
    ));
    const stored = await prisma.generationTask.findUniqueOrThrow({ where: { id: task.id } });
    expect(stored.output).toEqual({
      images,
      seed: 42,
      candidateDispositions: Object.fromEntries(images.map((_, index) => [index, index % 2 === 0 ? "adopted" : "dismissed"])),
    });
    const replay = await service.setCandidateDisposition(user.id, task.id, 0, "adopted");
    expect(replay.updatedAt).toEqual(stored.updatedAt);
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});
