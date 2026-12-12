import { createHash } from "node:crypto";
import { prisma, type Prisma } from "@fashion/db";
import { ConflictException, NotFoundException } from "@nestjs/common";

export type TrendVersion = Prisma.TrendReportVersionGetPayload<true> & {
  /** A historical publication remains eligible for rollback. */
  published: boolean;
};
export type TrendVersionMeta = Omit<TrendVersion, "content">;
export type TrendChange = Omit<Prisma.TrendReportChangeGetPayload<true>, "id">;

export interface TrendDraft {
  year: number;
  content: Prisma.InputJsonObject;
  authorId: string;
  note?: string | null;
}

export interface TrendTransition {
  year: number;
  version: number;
  expectedVersion: number | null;
  authorId: string;
}

// Object order does not survive JSONB storage. Keep array order (e.g. seasons
// and rankings) but canonicalize all object keys before hashing an import.
function canonicalJson(content: Prisma.InputJsonObject) {
  return JSON.stringify(content, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

// A year has no row to lock on first import or publication. The advisory lock
// serializes version allocation and compare-and-switch even for an empty year.
function writeYear<T>(
  year: number,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('trend-report'), ${year}::integer)`;
      return work(tx);
    },
    { isolationLevel: "ReadCommitted" },
  );
}

async function readVersion(
  db: Prisma.TransactionClient,
  where: Prisma.TrendReportVersionWhereUniqueInput,
): Promise<TrendVersion | null> {
  const row = await db.trendReportVersion.findUnique({
    where,
    include: { _count: { select: { activations: true } } },
  });
  if (!row) return null;
  const { _count, ...version } = row;
  return { ...version, published: _count.activations > 0 };
}

export class TrendRepository {
  async importDraft({ year, content, authorId, note }: TrendDraft): Promise<{
    version: TrendVersion;
    created: boolean;
  }> {
    const canonical = canonicalJson(content);
    const sha256 = createHash("sha256").update(canonical).digest("hex");
    return writeYear(year, async (tx) => {
      const existing = await readVersion(tx, { year_sha256: { year, sha256 } });
      if (existing) return { version: existing, created: false };
      const latest = await tx.trendReportVersion.findFirst({
        where: { year },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const snapshot = await tx.trendReportVersion.create({
        data: {
          year,
          version: (latest?.version ?? 0) + 1,
          content: JSON.parse(canonical) as Prisma.InputJsonObject,
          sha256,
          authorId,
          note: note ?? null,
        },
      });
      return { version: { ...snapshot, published: false }, created: true };
    });
  }

  async list(year: number): Promise<{
    currentVersion: number | null;
    versions: TrendVersionMeta[];
    history: TrendChange[];
  }> {
    const [versions, history] = await prisma.$transaction(
      [
        prisma.trendReportVersion.findMany({
          where: { year },
          orderBy: { version: "desc" },
          omit: { content: true },
        }),
        prisma.trendReportChange.findMany({
          where: { year },
          orderBy: { id: "desc" },
          omit: { id: true },
        }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const published = new Set(history.map((event) => event.toVersion));
    return {
      currentVersion: history[0]?.toVersion ?? null,
      versions: versions.map((v) => ({
        ...v,
        published: published.has(v.version),
      })),
      history,
    };
  }

  get(year: number, version: number) {
    return readVersion(prisma, { year_version: { year, version } });
  }

  async current(year?: number): Promise<TrendVersion | null> {
    const active = await prisma.trendReportChange.findFirst({
      where: year === undefined ? {} : { year },
      orderBy: [{ year: "desc" }, { id: "desc" }],
      select: { target: true },
    });
    return active ? { ...active.target, published: true } : null;
  }

  publish(input: TrendTransition) {
    return this.activate("publish", input);
  }

  rollback(input: TrendTransition) {
    return this.activate("rollback", input);
  }

  private activate(
    action: TrendChange["action"],
    { year, version, expectedVersion, authorId }: TrendTransition,
  ): Promise<TrendVersion> {
    return writeYear(year, async (tx) => {
      const active = await tx.trendReportChange.findFirst({
        where: { year },
        orderBy: { id: "desc" },
        select: { toVersion: true },
      });
      const fromVersion = active?.toVersion ?? null;
      if (fromVersion !== expectedVersion)
        throw new ConflictException("当前报告版本已变化，请刷新后重试。");
      if (fromVersion === version)
        throw new ConflictException("该版本已是当前报告。");
      const target = await readVersion(tx, { year_version: { year, version } });
      if (!target) throw new NotFoundException("未找到指定的报告版本。");
      if (action === "rollback" && !target.published)
        throw new ConflictException("无法回退至尚未发布的草稿。");
      if (action === "publish" && target.published)
        throw new ConflictException("该版本曾经发布，请使用回退操作。");

      // This insert is both the active pointer and its audit entry.
      await tx.trendReportChange.create({
        data: { year, fromVersion, toVersion: version, action, authorId },
      });
      return { ...target, published: true };
    });
  }
}
