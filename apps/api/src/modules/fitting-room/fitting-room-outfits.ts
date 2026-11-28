import {
  DesignAssetOperation, Prisma, type DesignAsset, type PrismaClient,
  type WardrobeItem, type WardrobeRevision, type WardrobeOutfit,
  type WardrobeOutfitSnapshot, type WardrobeTryOn,
} from "@fashion/db";
import {
  FITTING_ROOM_ORBIT_VERSION, FITTING_ROOM_ORIGIN, fittingSelectionContent, outfitSaveSchema,
  type FittingCompletedTryOn, type FittingFrontCreate, type FittingFrontLookup, type FittingItemAdd,
  type FittingTryOnSelection, type OutfitView, type OutfitSnapshotView,
  type OutfitSnapshotItem, type WardrobeRevisionView, type WardrobeItemView, type WardrobeTryOnView,
} from "@fashion/shared";
import {
  BadRequestException, ConflictException, Inject, Injectable, NotFoundException,
  type OnModuleInit, type OnModuleDestroy,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { GenerationService } from "../generation/generation.service";
import { S3FileStorage } from "../files/storage.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { assertOutfitItems, outfitPrompt, cropWardrobeImage, readWardrobeImage } from "./fitting-room-outfit-rules";
import { FITTING_ROOM_DB, FittingRoomImages } from "./fitting-room-images";

const json = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const assetUrl = (id: string) => `/api/design-assets/${encodeURIComponent(id)}/content`;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new BadRequestException("试衣素材或修订信息不完整");
  return value;
}
type ItemRecord = WardrobeItem & { revisions: WardrobeRevision[] };
type OutfitRecord = WardrobeOutfit & { snapshots: WardrobeOutfitSnapshot[] };
type RevisionPayload = Pick<WardrobeRevisionView,
  "name" | "category" | "display" | "anchor" | "reviewed" | "sourceKind" | "generatedCompletion">;
type SnapshotPayload = { name: string; items: OutfitSnapshotItem[]; prompt: string; layeringConfirmed: boolean };

function tryOnSelection(modelId: string, snapshot: SnapshotPayload): FittingTryOnSelection {
  return {
    modelId,
    items: snapshot.items.map(({ id, layer, wearNote }) => ({ revisionId: id, layer, wearNote })),
    layeringConfirmed: snapshot.layeringConfirmed,
  };
}

@Injectable()
export class FittingRoomOutfits implements OnModuleInit, OnModuleDestroy {
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private recovering = false;

  constructor(
    @Inject(FITTING_ROOM_DB) private readonly db: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
    @Inject(FittingRoomImages) private readonly images: FittingRoomImages,
    @Inject(S3FileStorage) private readonly storage: S3FileStorage,
    @Inject(GenerationService) private readonly generation: GenerationService,
  ) {}

  onModuleInit() {
    this.recoveryTimer = setInterval(() => { void this.recoverPending(); }, 15_000);
    this.recoveryTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.recoveryTimer);
  }

  private async recoverPending() {
    if (this.recovering || !process.env.ARK_API_KEY?.trim()) return;
    this.recovering = true;
    try {
      const runs = await this.db.wardrobeTryOn.findMany({
        where: { taskId: null, error: null, snapshot: { outfit: { origin: FITTING_ROOM_ORIGIN } },
          createdAt: { lt: new Date(Date.now() - 30_000) } },
        include: { snapshot: true },
        orderBy: { createdAt: "asc" }, take: 10,
      });
      for (const run of runs) {
        await this.submitTryOn(run, this.snapshotView(run.snapshot, run.projectId)).catch(() => undefined);
      }
    } catch {
      // Pending rows will be picked up when the database is reachable again.
    } finally {
      this.recovering = false;
    }
  }

  async fittingCatalog(userId: string, projectId: string) {
    const permission = await this.access.require(userId, projectId);
    const [items, outfits, recent, lastCompletedTryOn] = await Promise.all([
      this.db.wardrobeItem.findMany({
        where: { projectId, origin: FITTING_ROOM_ORIGIN, archived: false },
        include: { revisions: { orderBy: { version: "desc" } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.db.wardrobeOutfit.findMany({
        where: { projectId, origin: FITTING_ROOM_ORIGIN, isTrial: false },
        include: { snapshots: { orderBy: { version: "desc" } } },
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      }),
      this.db.wardrobeTryOn.findFirst({
        where: { projectId, userId, snapshot: { outfit: { projectId, origin: FITTING_ROOM_ORIGIN, fittingSignature: { not: null } } } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { modelAssetId: true, snapshot: { select: { payload: true } } },
      }),
      this.completedTryOn(userId, projectId),
    ]);
    const snapshot = recent?.snapshot.payload as SnapshotPayload | undefined;
    return {
      canEdit: permission.capabilities.edit && !permission.archived,
      items: items.map(item => this.itemView(item)),
      outfits: outfits.map(outfit => this.outfitView(outfit)),
      ...(recent && snapshot ? { lastTryOn: tryOnSelection(recent.modelAssetId, snapshot) } : {}),
      ...(lastCompletedTryOn ? { lastCompletedTryOn } : {}),
    };
  }

  async completedTryOn(userId: string, projectId: string, matching?: FittingFrontLookup): Promise<FittingCompletedTryOn | undefined> {
    const selection = matching ? Prisma.sql`
      AND trial.model_asset_id = ${matching.modelAssetId} AND outfit.fitting_signature = ${matching.selectionHash}
    ` : Prisma.empty;
    const [saved] = await this.db.$queryRaw<{
      tryOnId: string; orbitId: string; modelId: string; payload: SnapshotPayload;
    }[]>`
      SELECT trial.id AS "tryOnId", orbit.id AS "orbitId", trial.model_asset_id AS "modelId", snapshot.payload
      FROM fitting_orbits orbit
      JOIN wardrobe_tryons trial ON trial.id = orbit.try_on_id AND trial.project_id = orbit.project_id
      JOIN wardrobe_outfit_snapshots snapshot ON snapshot.id = trial.snapshot_id
      JOIN wardrobe_outfits outfit ON outfit.id = snapshot.outfit_id AND outfit.project_id = orbit.project_id
      JOIN generation_tasks task ON task.id = trial.task_id AND task.project_id = orbit.project_id AND task.status = 'SUCCEEDED'
      JOIN design_assets front ON front.id = orbit.front_asset_id AND front.project_id = orbit.project_id
        AND front.generation_task_id = task.id AND front.archived_at IS NULL
      JOIN design_assets model ON model.id = trial.model_asset_id AND model.project_id = orbit.project_id AND model.archived_at IS NULL
      WHERE orbit.project_id = ${projectId} AND trial.user_id = ${userId} AND trial.error IS NULL
        AND orbit.status = 'ready' AND orbit.version = ${FITTING_ROOM_ORBIT_VERSION} AND orbit.manifest IS NOT NULL
        AND outfit.origin = ${FITTING_ROOM_ORIGIN} AND outfit.fitting_signature IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(snapshot.payload -> 'items') AS entry(item)
          WHERE NOT EXISTS (
            SELECT 1 FROM wardrobe_revisions revision JOIN wardrobe_items garment ON garment.id = revision.item_id
            WHERE revision.id = entry.item ->> 'id' AND garment.project_id = ${projectId}
              AND garment.origin = ${FITTING_ROOM_ORIGIN} AND NOT garment.archived
          )
        )
        ${selection}
      ORDER BY orbit.created_at DESC, orbit.id DESC LIMIT 1
    `;
    return saved ? {
      tryOnId: saved.tryOnId, orbitId: saved.orbitId, selection: tryOnSelection(saved.modelId, saved.payload),
    } : undefined;
  }

  async addFittingItem(userId: string, projectId: string, sourceAssetId: string, input: FittingItemAdd) {
    await this.images.requireEdit(userId, projectId);
    const [source] = await this.assets(projectId, [sourceAssetId]);
    const draft = required(source);
    let assetId = sourceAssetId;
    if (input.region) {
      assetId = digest(["fitting-crop", projectId, sourceAssetId, input.region]);
      if (!(await this.db.designAsset.findUnique({ where: { id: assetId } }))) {
        const bytes = await cropWardrobeImage(await readWardrobeImage(this.storage, draft.url), input.region);
        await this.storeCrop(userId, projectId, assetId, draft, bytes, input.region);
      }
    }
    return this.mutate(userId, projectId, input.requestKey, { action: "fitting-add", input, sourceAssetId }, async tx => {
      await this.images.requireEdit(userId, projectId, tx);
      const payload: RevisionPayload = {
        name: input.name, category: input.category, display: "hanger",
        anchor: { x: 0.5, y: 0.08 }, reviewed: true, sourceKind: "isolated", generatedCompletion: false,
      };
      const item = await tx.wardrobeItem.create({
        data: {
          name: input.name, projectId, origin: FITTING_ROOM_ORIGIN,
          revisions: { create: { version: 1, sourceAssetId, assetId, payload: json(payload) } },
        },
        include: { revisions: true },
      });
      return this.itemView(item);
    });
  }

  saveFittingOutfit(userId: string, projectId: string, body: unknown) {
    return this.saveOutfitVersion(userId, projectId, body);
  }

  async createFittingFront(userId: string, projectId: string, input: FittingFrontCreate) {
    const signature = createHash("sha256").update(fittingSelectionContent(input.items)).digest("hex");
    const outfit = await this.saveOutfitVersion(userId, projectId, {
      requestKey: "fitting-snapshot-" + digest(input.requestKey),
      name: "试衣间搭配", items: input.items, layeringConfirmed: input.layeringConfirmed,
    }, signature);
    const snapshot = outfit.currentSnapshot;
    await this.assets(projectId, [input.modelAssetId]);
    const row = await this.mutate(userId, projectId, input.requestKey, { action: "fitting-front", input }, async tx => {
      await this.images.requireEdit(userId, projectId, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${"fitting-front:" + signature + ":" + input.modelAssetId}))`;
      const previous = await tx.wardrobeTryOn.findFirst({
        where: { projectId, modelAssetId: input.modelAssetId, snapshotId: snapshot.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      if (previous) {
        const state = await this.taskResult(projectId, previous.taskId, previous.error, tx);
        if (state.status === "queued" || state.status === "running" ||
            (state.status === "ready" ? !input.retryOf : input.retryOf !== previous.id)) return previous;
        if (input.retryOf !== previous.id) throw new ConflictException("试穿结果已有更新，请刷新后再试");
      } else if (input.retryOf) throw new NotFoundException("找不到所选的试穿记录");
      return tx.wardrobeTryOn.create({
        data: {
          projectId, userId, requestKey: input.requestKey, fingerprint: digest(input),
          snapshotId: snapshot.id, modelAssetId: input.modelAssetId,
        },
      });
    });
    // Idempotency receipts contain initial row state, so always re-read the current task link.
    const current = await this.db.wardrobeTryOn.findUniqueOrThrow({ where: { id: row.id } });
    await this.submitTryOn(current, snapshot);
    return { id: row.id, signature };
  }

  private async saveOutfitVersion(
    userId: string,
    projectId: string,
    body: unknown,
    signature?: string,
  ): Promise<OutfitView> {
    const origin = FITTING_ROOM_ORIGIN;
    await this.images.requireEdit(userId, projectId);
    const checked = outfitSaveSchema.safeParse(body);
    if (!checked.success) throw new BadRequestException(checked.error.issues.map(issue => issue.message).join("；"));
    const input = checked.data;
    return this.mutate(
      userId,
      projectId,
      input.requestKey,
      {
        action: signature ? "fitting-snapshot" : "fitting-set",
        input, signature,
      },
      async (tx) => {
        if (signature) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${"fitting-snapshot:" + signature}))`;
          const saved = await tx.wardrobeOutfit.findUnique({
            where: { projectId_fittingSignature: { projectId, fittingSignature: signature } },
            include: { snapshots: { orderBy: { version: "desc" } } },
          });
          if (saved) return this.outfitView(saved);
        }
        const previous = input.outfitId
          ? await tx.wardrobeOutfit.findFirst({
              where: { id: input.outfitId, projectId, isTrial: false, origin },
              include: { snapshots: { orderBy: { version: "desc" }, take: 1 } },
            })
          : null;
        const retained = new Set((previous?.snapshots[0]?.payload as unknown as SnapshotPayload | undefined)?.items.map(item => item.id));
        const revisions = await tx.wardrobeRevision.findMany({
          where: {
            id: { in: input.items.map((item) => item.revisionId) },
            item: { projectId, origin },
          },
          include: { item: true },
        });
        if (
          revisions.length !== input.items.length ||
          revisions.some(
            (revision) => revision.item.archived && !retained.has(revision.id),
          )
        )
          throw new BadRequestException(
            "不能向搭配新增已归档或非本项目的单品；原有归档单品可以保留",
          );
        const items: OutfitSnapshotItem[] = input.items
          .map((selection) => ({
            ...this.revisionView(
              required(
                revisions.find((item) => item.id === selection.revisionId),
              ),
            ),
            layer: selection.layer,
            wearNote: selection.wearNote,
          }))
          .sort((a, b) => a.layer - b.layer || a.id.localeCompare(b.id));
        assertOutfitItems(items, input.layeringConfirmed);
        const ids = [
          ...new Set(
            items.flatMap((item) => [item.assetId, item.sourceAssetId]),
          ),
        ];
        if (
          (await tx.designAsset.count({
            where: { id: { in: ids }, projectId, archivedAt: null },
          })) !== ids.length
        )
          throw new BadRequestException("搭配引用的图片已移除");
        let outfit: WardrobeOutfit;
        if (input.outfitId) {
          const result = await tx.wardrobeOutfit.updateMany({
            where: {
              id: input.outfitId,
              projectId,
              isTrial: false,
              origin,
              version: required(input.expectedVersion),
            },
            data: { version: { increment: 1 }, name: input.name },
          });
          if (!result.count)
            throw new ConflictException("搭配已被修改，请刷新后重试");
          outfit = await tx.wardrobeOutfit.findUniqueOrThrow({
            where: { id: input.outfitId },
          });
        } else
          outfit = await tx.wardrobeOutfit.create({
            data: {
              projectId,
              name: input.name,
              isTrial: Boolean(signature),
              origin,
              ...(signature ? { fittingSignature: signature } : {}),
            },
          });
        await tx.wardrobeOutfitSnapshot.create({
          data: {
            outfitId: outfit.id,
            version: outfit.version,
            payload: json({
              name: input.name,
              items,
              prompt: outfitPrompt(items),
              layeringConfirmed: input.layeringConfirmed,
            } satisfies SnapshotPayload),
          },
        });
        return this.outfitView(
          await tx.wardrobeOutfit.findUniqueOrThrow({
            where: { id: outfit.id },
            include: { snapshots: { orderBy: { version: "desc" } } },
          }),
        );
      },
    );
  }

  private async submitTryOn(run: WardrobeTryOn, snapshot: OutfitSnapshotView) {
    const { userId, projectId, modelAssetId } = run;
    if (!run.taskId && !run.error) {
      try {
        const task = await this.dispatch(
          userId,
          {
            projectId,
            sourceAssetIds: [
              modelAssetId,
              ...snapshot.items.map((item) => item.assetId),
            ],
            prompt: snapshot.prompt,
            snapshotId: snapshot.id,
          },
          `fitting-room-front:${run.id}`,
        );
        await this.db.wardrobeTryOn.update({
          where: { id: run.id },
          data: { taskId: task.taskId, error: null },
        });
      } catch (error) {
        await this.db.wardrobeTryOn.updateMany({
          where: { id: run.id, taskId: null },
          data: {
            error:
              error instanceof BadRequestException || error instanceof NotFoundException
                ? error.message
                : "未能启动试穿任务，请重试",
          },
        });
      }
      run = await this.db.wardrobeTryOn.findUniqueOrThrow({
        where: { id: run.id },
      });
    }
    return run;
  }

  private async dispatch(
    userId: string,
    input: Parameters<GenerationService["createFittingRoomFront"]>[1],
    key: string,
  ): Promise<{ taskId: string }> {
    try {
      return await this.generation.createFittingRoomFront(userId, input, key);
    } catch (error) {
      // Admission can commit before queue dispatch fails. Reconcile by the same durable task key.
      const permission = await this.access.require(
        userId,
        input.projectId,
      );
      const taskId = createHash("sha256")
        .update(
          `${permission.ownerId}\0${userId === permission.ownerId ? key : `${userId}:${key}`}`,
        )
        .digest("hex");
      if (
        await this.db.generationTask.findFirst({
          where: { id: taskId, projectId: input.projectId },
        })
      )
        return { taskId };
      throw error;
    }
  }
  private async assets(projectId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    const assets = await this.db.designAsset.findMany({
      where: { id: { in: unique }, projectId, archivedAt: null },
    });
    if (assets.length !== unique.length)
      throw new NotFoundException("素材已移除或不属于当前项目");
    return unique.map((id) =>
      required(assets.find((asset) => asset.id === id)),
    );
  }
  private async mutate<T>(
    userId: string,
    projectId: string,
    key: string,
    payload: unknown,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const fingerprint = digest(payload);
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${userId + key}))`;
        await this.images.requireEdit(userId, projectId, tx);
        const previous = await tx.wardrobeMutation.findUnique({
          where: {
            projectId_userId_requestKey: { projectId, userId, requestKey: key },
          },
        });
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            throw new ConflictException("请求标识已用于其他试衣间操作");
          return previous.result as T;
        }
        const result = await operation(tx);
        await tx.wardrobeMutation.create({
          data: {
            projectId,
            userId,
            requestKey: key,
            fingerprint,
            result: json(result),
          },
        });
        return result;
      },
      { timeout: 15_000 },
    );
  }
  private revisionView(row: WardrobeRevision): WardrobeRevisionView {
    return {
      ...(row.payload as unknown as RevisionPayload),
      id: row.id,
      itemId: row.itemId,
      version: row.version,
      sourceAssetId: row.sourceAssetId,
      assetId: row.assetId,
      url: assetUrl(row.assetId),
      createdAt: row.createdAt.toISOString(),
    };
  }
  private itemView(row: ItemRecord): WardrobeItemView {
    const revisions = row.revisions.map((revision) =>
      this.revisionView(revision),
    );
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      archived: row.archived,
      version: row.version,
      currentRevision: required(revisions[0]),
      revisions,
    };
  }
  private snapshotView(
    row: WardrobeOutfitSnapshot,
    projectId: string,
  ): OutfitSnapshotView {
    return {
      ...(row.payload as unknown as SnapshotPayload),
      id: row.id,
      outfitId: row.outfitId,
      projectId,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      ...(row.referenceAssetId
        ? {
            referenceAssetId: row.referenceAssetId,
            referenceUrl: assetUrl(row.referenceAssetId),
          }
        : {}),
    };
  }
  private outfitView(row: OutfitRecord): OutfitView {
    const snapshots = row.snapshots.map((snapshot) =>
      this.snapshotView(snapshot, row.projectId),
    );
    return {
      id: row.id,
      projectId: row.projectId,
      name: row.name,
      version: row.version,
      currentSnapshot: required(snapshots[0]),
      snapshots,
    };
  }
  private async taskResult(
    projectId: string,
    taskId: string | null,
    error: string | null,
    db: Pick<PrismaClient, "generationTask" | "designAsset"> = this.db,
  ): Promise<{
    status: WardrobeTryOnView["status"];
    error: string | null;
    results: { assetId: string; url: string }[];
  }> {
    if (error) return { status: "failed", error, results: [] };
    if (!taskId) return { status: "queued", error: null, results: [] };
    const task = await db.generationTask.findFirst({
      where: { id: taskId, projectId },
    });
    if (!task)
      return { status: "failed", error: "生成任务记录不存在", results: [] };
    const results = (
      await db.designAsset.findMany({
        where: { generationTaskId: taskId, projectId, archivedAt: null },
        orderBy: { createdAt: "asc" },
      })
    ).map((asset) => ({ assetId: asset.id, url: assetUrl(asset.id) }));
    const status =
      task.status === "CANCELED"
        ? "canceled"
        : task.status === "FAILED" || task.status === "MODERATION_FAILED"
          ? "failed"
          : task.status === "SUCCEEDED"
            ? results.length
              ? "ready"
              : "failed"
            : task.status === "QUEUED"
              ? "queued"
              : "running";
    return {
      status,
      error:
        status === "failed" ? "正面试穿未成功，请重新试穿" : null,
      results,
    };
  }
  async tryOnView(row: WardrobeTryOn): Promise<WardrobeTryOnView> {
    return {
      id: row.id,
      snapshotId: row.snapshotId,
      modelAssetId: row.modelAssetId,
      taskId: row.taskId,
      ...(await this.taskResult(row.projectId, row.taskId, row.error)),
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async storeCrop(
    userId: string, projectId: string, id: string, source: DesignAsset, bytes: Buffer,
    region: NonNullable<FittingItemAdd["region"]>,
  ) {
    const key = `fitting-room/projects/${projectId}/${id}.png`;
    const metadata = await sharp(bytes).metadata();
    await this.storage.uploadBuffer(key, bytes, "image/png", createHash("sha256").update(bytes).digest("base64"));
    await this.db.$transaction(async tx => {
      await this.images.requireEdit(userId, projectId, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${id}))`;
      await tx.designAsset.upsert({
        where: { id }, update: {}, create: {
          id, projectId, parentAssetId: source.id, rootAssetId: source.rootAssetId, operation: DesignAssetOperation.IMPORTED,
          url: `s3://${key}`, thumbnailUrl: `s3://${key}`, width: metadata.width, height: metadata.height,
          designStep: { create: {
            projectId, actor: "fitting-room", tool: "fitting-room-crop", intent: "试衣单品框选",
            inputSnapshot: json({ version: 1, sources: [{ assetId: source.id, role: "garment_ref" }], parameters: { region } }),
          } },
        },
      });
    });
  }
}
