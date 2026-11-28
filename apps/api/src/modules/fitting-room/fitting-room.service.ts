import { arkConfigured, fittingFigure, matteFittingSheet, verifyFittingOrbitInput } from "@fashion/ai";
import type { FittingOrbit, PrismaClient, WardrobeTryOn } from "@fashion/db";
import {
  FITTING_ROOM_ORBIT_ACTIVE, fittingOrbitFrameKey,
  FITTING_ROOM_ATLAS_VERSION,
  FITTING_ROOM_FIGURE_VERSION,
  FITTING_ROOM_ORBIT_VERSION,
  FITTING_ROOM_ORIGIN,
  fittingHotspotsSchema,
  fittingOrbitManifestSchema,
  type FittingFrontCreate,
  type FittingFrontLookup,
  type FittingFrontView,
  type FittingItemAdd,
  type FittingOrbitCreate,
  type FittingOrbitManifest,
  type FittingOrbitPlayerData,
  type FittingOrbitView,
  type FittingProjectImage,
  type FittingRoomSummary,
  type OutfitSnapshotItem,
} from "@fashion/shared";
import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { FittingRoomOutfits } from "./fitting-room-outfits";
import { FITTING_ROOM_DB, FittingRoomImages, fittingFigureUrl, fittingStorageKey } from "./fitting-room-images";
import { FittingRoomQueue } from "./fitting-room-queue";

const latest = [{ createdAt: "desc" }, { id: "desc" }] as const;
const frontEnabled = arkConfigured;
const orbitEnabled = arkConfigured;
const isActive = (state: string) => FITTING_ROOM_ORBIT_ACTIVE.some(active => active === state);
const atlasName = (manifest: Pick<FittingOrbitManifest, "atlasId" | "foreground">) =>
  manifest.atlasId ?? (manifest.foreground ? "cutout" : "white");
const orbitView = (orbit: FittingOrbit): FittingOrbitView => ({
  id: orbit.id, frontAssetId: orbit.frontAssetId,
  status: orbit.status as FittingOrbitView["status"], error: orbit.error,
  ...(orbit.status === "needs_attention" && orbit.providerTaskId ? { canRefresh: true } : {}),
});

function orbitPrompt(items: OutfitSnapshotItem[]) {
  const names = items.map(item => JSON.stringify(item.name)).join("、");
  return [
    "单镜头白色无缝棚的服装摄影水平360°转台。相机以固定高度、固定半径匀速绕站定的模特沿同一方向完整一周。模特姿态和双脚固定，头顶至鞋底全程在画面内。",
    "两个输入画面是同一张正面图。开头正面、约2.5秒第一侧面、5秒完整背面、7.5秒另一侧面、10秒回到相同正面。各个角度连续经过。光线、地面、接触影、比例和透视稳定。",
    "严格保留参考中的人物身份、肤色、脸、身体比例、发型、衣服、材质、图案和款式。以下仅为已穿单品名称：" + names,
    "背面的可见外观和已给的正面结构一致。模特不得走动或转身表演。无跳切、推拉、俯仰、变脸、文字、道具、底座、界面与音乐。",
  ].join("\n");
}

@Injectable()
export class FittingRoomService {
  constructor(
    @Inject(FITTING_ROOM_DB) private readonly db: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
    @Inject(FittingRoomImages) private readonly images: FittingRoomImages,
    @Inject(FittingRoomOutfits) private readonly outfits: FittingRoomOutfits,
    @Inject(FittingRoomQueue) private readonly queue: FittingRoomQueue,
  ) {}

  async summary(userId: string, projectId: string): Promise<FittingRoomSummary> {
    return {
      projectId, ...await this.outfits.fittingCatalog(userId, projectId),
      capabilities: { front: frontEnabled(), orbit: orbitEnabled() },
      defaultModel: this.images.defaultModel(projectId),
      presetModels: this.images.presetModels(),
    };
  }

  async addItem(userId: string, projectId: string, input: FittingItemAdd) {
    const assetId = await this.images.garmentAsset(userId, projectId, input.source);
    return this.outfits.addFittingItem(userId, projectId, assetId, input);
  }

  saveSet(userId: string, projectId: string, body: unknown) {
    return this.outfits.saveFittingOutfit(userId, projectId, body);
  }

  image(userId: string, projectId: string, source: FittingProjectImage) {
    return this.images.projectImage(userId, projectId, source);
  }

  async createFront(userId: string, projectId: string, input: FittingFrontCreate) {
    await this.images.requireEdit(userId, projectId);
    if (!frontEnabled()) throw new ServiceUnavailableException("模特试穿服务尚未配置");
    if (input.modelAssetId === this.images.defaultModel(projectId).id) {
      await this.images.bind(userId, projectId, { kind: "default" });
    } else {
      await this.images.boundModel(userId, projectId, input.modelAssetId);
    }
    const { id, signature } = await this.outfits.createFittingFront(userId, projectId, input);
    const run = await this.db.wardrobeTryOn.findUniqueOrThrow({ where: { id } });
    return this.frontView(run, signature);
  }

  async front(userId: string, projectId: string, input: FittingFrontLookup) {
    await this.access.require(userId, projectId);
    const run = await this.db.wardrobeTryOn.findFirst({
      where: { projectId, modelAssetId: input.modelAssetId, ...(input.tryOnId ? { id: input.tryOnId } : {}), snapshot: { outfit: {
        projectId, origin: FITTING_ROOM_ORIGIN, fittingSignature: input.selectionHash,
      } } },
      orderBy: [...latest],
    });
    if (!run) return null;
    const view = await this.frontView(run, input.selectionHash);
    if (input.tryOnId || view.orbit?.status === "ready") return view;
    const completedTryOn = await this.outfits.completedTryOn(userId, projectId, input);
    return completedTryOn ? { ...view, completedTryOn } : view;
  }

  private async frontView(run: WardrobeTryOn, selectionHash: string): Promise<FittingFrontView> {
    const view = await this.outfits.tryOnView(run);
    const asset = view.status === "ready" ? view.results[0] : undefined;
    const raw = run.fittingHotspots as { assetId?: string; pins?: unknown } | null;
    const pins = fittingHotspotsSchema.safeParse(raw?.pins);
    const hotspots = asset && raw?.assetId === asset.assetId && pins.success ? pins.data : null;
    if (asset && !hotspots) void this.queue.analyzeFront(run.id).catch(() => undefined);
    const orbit = asset ? await this.db.fittingOrbit.findFirst({
      where: { projectId: run.projectId, frontAssetId: asset.assetId, version: FITTING_ROOM_ORBIT_VERSION },
      orderBy: [...latest],
    }) : null;
    const previousResult = asset ? undefined : await this.previousFront(run);
    const stageResult = ({ assetId }: { assetId: string }) => ({ assetId, url: fittingFigureUrl(run.projectId, assetId) });
    return { ...view, results: view.results.map(stageResult), hotspots, selectionHash, orbit: orbit ? orbitView(orbit) : null,
      ...(previousResult ? { previousResult: stageResult(previousResult) } : {}) };
  }

  private async previousFront(run: WardrobeTryOn) {
    const [previous] = await this.db.$queryRaw<{ id: string }[]>`
      SELECT history.id FROM wardrobe_tryons history
      JOIN generation_tasks task ON task.id = history.task_id
      WHERE history.project_id = ${run.projectId} AND history.model_asset_id = ${run.modelAssetId}
        AND history.snapshot_id = ${run.snapshotId} AND history.created_at <= ${run.createdAt}
        AND history.id <> ${run.id} AND task.status = 'SUCCEEDED'
      ORDER BY history.created_at DESC, history.id DESC LIMIT 1
    `;
    if (!previous) return undefined;
    const row = await this.db.wardrobeTryOn.findUnique({ where: { id: previous.id } });
    return row ? (await this.outfits.tryOnView(row)).results[0] : undefined;
  }

  async createOrbit(userId: string, projectId: string, input: FittingOrbitCreate) {
    await this.images.requireEdit(userId, projectId);
    const run = await this.db.wardrobeTryOn.findFirst({
      where: { id: input.tryOnId, projectId, snapshot: { outfit: { origin: FITTING_ROOM_ORIGIN } } },
      include: { snapshot: true },
    });
    if (!run?.taskId) throw new NotFoundException("找不到这次试穿");
    const front = await this.db.designAsset.findFirst({
      where: { id: input.frontAssetId, projectId, archivedAt: null, generationTaskId: run.taskId,
        generationTask: { is: { status: "SUCCEEDED" } } },
      select: { url: true },
    });
    const frontObjectKey = front && fittingStorageKey(front.url);
    if (!frontObjectKey) throw new NotFoundException("这次正面试穿图尚不可用");
    const payload = run.snapshot.payload as unknown as { items: OutfitSnapshotItem[] };
    const version = FITTING_ROOM_ORBIT_VERSION;
    const orbit = await this.db.$transaction(async tx => {
      await this.images.requireEdit(userId, projectId, tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${projectId}), hashtext(${"fitting-orbit:" + input.frontAssetId + ":" + version}))`;
      const replay = await tx.fittingOrbit.findUnique({
        where: { projectId_userId_requestKey: { projectId, userId, requestKey: input.requestKey } },
      });
      if (replay) {
        if (replay.frontAssetId !== input.frontAssetId || replay.tryOnId !== input.tryOnId || replay.retryOf !== (input.retryOf ?? null)) {
          throw new ConflictException("这个请求已用于另一份转台结果");
        }
        return replay;
      }
      const previous = await tx.fittingOrbit.findFirst({
        where: { projectId, frontAssetId: input.frontAssetId, version }, orderBy: [...latest],
      });
      if (previous?.status === "needs_attention" && previous.providerTaskId && previous.id === input.retryOf) {
        return tx.fittingOrbit.update({
          where: { id: previous.id }, data: { status: "polling", pollAfter: new Date(), error: null, errorCode: null },
        });
      }
      if (previous && (isActive(previous.status) || previous.status === "ready" ||
          previous.status === "needs_attention" || previous.id !== input.retryOf)) return previous;
      if (input.retryOf && !previous) throw new NotFoundException("找不到需要重试的转台记录");
      if (!orbitEnabled()) throw new ServiceUnavailableException("360° 视频服务尚未配置");
      const retryVideo = previous?.errorCode === "FRAME_PROCESSING_FAILED" ? previous.videoKey : null;
      return tx.fittingOrbit.create({
        data: {
          projectId, userId, tryOnId: run.id, frontAssetId: input.frontAssetId,
          frontObjectKey, requestKey: input.requestKey, version, retryOf: input.retryOf ?? null,
          prompt: orbitPrompt(payload.items),
          ...(retryVideo ? { videoKey: retryVideo, status: "processing" } : {}),
        },
      });
    });
    if (isActive(orbit.status)) await this.queue.orbit(orbit.id).catch(() => undefined);
    return orbitView(orbit);
  }

  private async readyOrbit(userId: string, projectId: string, id: string) {
    await this.access.require(userId, projectId);
    const row = await this.db.fittingOrbit.findFirst({ where: { id, projectId, status: "ready" } });
    const manifest = fittingOrbitManifestSchema.safeParse(row?.manifest);
    if (!row || !manifest.success) throw new NotFoundException("转台画面尚未就绪");
    return { row, manifest: manifest.data };
  }

  async player(userId: string, projectId: string, id: string): Promise<FittingOrbitPlayerData> {
    const { row, manifest } = await this.readyOrbit(userId, projectId, id);
    const upgrading = manifest.atlasVersion !== FITTING_ROOM_ATLAS_VERSION && row.videoKey &&
      await this.queue.upgradeOrbit(id).catch(() => false);
    const base = `/api/projects/${projectId}/fitting-room/orbits/${id}/frames`;
    const atlas = atlasName(manifest);
    const frameUrl = (name: string | number) => `${base}/${name}?scene=${FITTING_ROOM_FIGURE_VERSION}&atlas=${atlas}`;
    return { ...manifest, ...(upgrading ? { upgrading: true } : {}), poster: frameUrl("front"), back: frameUrl("back"),
      sheets: Array.from({ length: manifest.sheetCount }, (_, index) => frameUrl(index)) };
  }

  async playerImage(userId: string, projectId: string, id: string, frame: string, requestedAtlas?: string) {
    const { manifest } = await this.readyOrbit(userId, projectId, id);
    const versions: FittingOrbitManifest[] = [];
    for (let entry: FittingOrbitManifest | undefined = manifest; entry; entry = entry.previousManifest) versions.push(entry);
    const legacy = versions.find(entry => !entry.atlasId || entry.previousAtlas);
    const unversioned = legacy && (legacy.previousAtlas ?? atlasName(legacy));
    const atlas = requestedAtlas === "original" ? unversioned ?? atlasName(manifest.previousManifest ?? manifest)
      : requestedAtlas ?? atlasName(manifest);
    const grid = versions.find(entry => atlasName(entry) === atlas) ?? (atlas === unversioned ? legacy : undefined);
    if (!grid) throw new NotFoundException("找不到这一版转台帧");
    if (frame !== "front" && frame !== "back" &&
        (!/^\d{1,2}$/u.test(frame) || String(Number(frame)) !== frame || Number(frame) >= grid.sheetCount)) {
      throw new NotFoundException("找不到这一组转台帧");
    }
    const key = fittingOrbitFrameKey(id, frame, atlas === grid.atlasId ? grid.atlasId : undefined, grid.atlasVersion);
    if (atlas !== "white") return this.images.readObject(key);
    return this.images.cachedFigure(`orbits/${id}/${frame}`, async () => {
      const { bytes } = await this.images.readObject(key);
      if (frame === "front" || frame === "back") return fittingFigure(bytes);
      const capacity = grid.columns * grid.rows;
      return matteFittingSheet(bytes, grid, Math.min(capacity, grid.frameCount - Number(frame) * capacity));
    });
  }

  async providerInput(id: string, key: unknown) {
    const task = await this.db.fittingOrbit.findFirst({
      where: { id, status: { in: ["submitting", "polling"] }, project: { deletedAt: null } },
    });
    if (!task || !verifyFittingOrbitInput(task, key)) {
      throw new NotFoundException("转台素材链接已失效");
    }
    const image = await this.images.readObject(task.frontObjectKey);
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.mimeType)) throw new NotFoundException("转台素材格式不可用");
    return image;
  }
}
