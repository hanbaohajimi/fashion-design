import { type PublishedTrendReport } from "@fashion/shared";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { TrendRepository, type TrendTransition } from "./trend-repository";
import { bundledReport, validateImport } from "./trend-validation";

const SEED_AUTHOR = "system:trends-2026";

@Injectable()
export class TrendsService {
  constructor(
    @Inject(TrendRepository) private readonly repository: TrendRepository,
  ) {}

  // Seed once. Never replace editorial drafts, re-publish an old snapshot on
  // restart or race another process that has already made a publication.
  async installBundled() {
    if (await this.repository.current(2026)) return;
    let target = await this.repository.get(2026, 1);
    if (!target) {
      const { content } = validateImport({ content: bundledReport() });
      target = (
        await this.repository.importDraft({
          year: content.year,
          content,
          authorId: SEED_AUTHOR,
          note: "团队 2026 年度报告首版",
        })
      ).version;
    }
    if (target.version !== 1 || target.authorId !== SEED_AUTHOR) return;
    try {
      await this.repository.publish({
        year: 2026,
        version: 1,
        expectedVersion: null,
        authorId: SEED_AUTHOR,
      });
    } catch (error) {
      if (
        !(error instanceof ConflictException) ||
        !(await this.repository.current(2026))
      )
        throw error;
    }
  }

  async read(year?: number): Promise<PublishedTrendReport> {
    const active = await this.repository.current(year);
    if (!active) throw new NotFoundException("暂时没有已发布的趋势报告。");
    return {
      year: active.year,
      version: active.version,
      sha256: active.sha256,
      // Every snapshot was validated before insertion and is immutable in PostgreSQL.
      content: active.content as PublishedTrendReport["content"],
    };
  }

  async importDraft(input: unknown, authorId: string) {
    const { content, note, checks } = validateImport(input);
    const { created, version } = await this.repository.importDraft({
      year: content.year,
      content,
      note,
      authorId,
    });
    return {
      created,
      year: version.year,
      version: version.version,
      sha256: version.sha256,
      published: version.published,
      checks,
    };
  }

  list(year: number) {
    return this.repository.list(year);
  }

  async preview(year: number, version: number) {
    const snapshot = await this.repository.get(year, version);
    if (!snapshot) throw new NotFoundException("未找到指定的报告版本。");
    return snapshot;
  }

  async change(action: "publish" | "rollback", input: TrendTransition) {
    const snapshot = await this.preview(input.year, input.version);
    validateImport({ content: snapshot.content });
    const active = await this.repository[action](input);
    return {
      year: active.year,
      version: active.version,
      sha256: active.sha256,
    };
  }
}
