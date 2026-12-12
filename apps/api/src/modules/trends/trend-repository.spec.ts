import { ConflictException, NotFoundException } from "@nestjs/common";
import { beforeEach, expect, it, vi } from "vitest";
import { TrendRepository } from "./trend-repository";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  trendReportVersion: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  trendReportChange: { findFirst: vi.fn(), create: vi.fn() },
}));
vi.mock("@fashion/db", () => ({
  prisma: { $transaction: (write: (db: typeof tx) => unknown) => write(tx) },
}));

const repo = new TrendRepository();
const author = { year: 2026, authorId: "editor" };
const input = { ...author, version: 2, expectedVersion: 1 };

beforeEach(() => {
  vi.resetAllMocks();
  tx.trendReportChange.findFirst.mockResolvedValue({ toVersion: 1 });
});

it("对象键重排仍得到同一摘要，数组顺序有意义，备注不参与内容去重", async () => {
  tx.trendReportVersion.create.mockImplementation(({ data }) => data);
  const digest = async (
    header: Record<string, number>,
    items: number[],
    note: string,
  ) => {
    const { version } = await repo.importDraft({
      ...author,
      content: { header, items },
      note,
    });
    return version.sha256;
  };
  const original = await digest({ z: 1, a: 2 }, [1, 2], "初稿");
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  expect(await digest({ a: 2, z: 1 }, [1, 2], "重复导入")).toBe(original);
  expect(await digest({ z: 1, a: 2 }, [2, 1], "初稿")).not.toBe(original);
});

it("过期的预期版本、正在展示的版本和未知版本均不写发布历史", async () => {
  await expect(
    repo.publish({ ...input, expectedVersion: null }),
  ).rejects.toBeInstanceOf(ConflictException);
  await expect(repo.rollback({ ...input, version: 1 })).rejects.toBeInstanceOf(
    ConflictException,
  );
  await expect(repo.publish(input)).rejects.toBeInstanceOf(NotFoundException);
  expect(tx.trendReportChange.create).not.toHaveBeenCalled();
});

it("不能回退到草稿或把历史版本作为新稿再次发布", async () => {
  tx.trendReportVersion.findUnique
    .mockResolvedValueOnce({ _count: { activations: 0 } })
    .mockResolvedValueOnce({ _count: { activations: 1 } });
  await expect(repo.rollback(input)).rejects.toBeInstanceOf(ConflictException);
  await expect(repo.publish(input)).rejects.toBeInstanceOf(ConflictException);
  expect(tx.trendReportChange.create).not.toHaveBeenCalled();
});
