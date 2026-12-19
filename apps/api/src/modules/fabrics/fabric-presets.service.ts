import { FabricScope, FileStatus, type Prisma, type PrismaClient } from "@fashion/db";
import { fabricDetailsSchema } from "@fashion/shared";
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";

import { S3FileStorage } from "../files/storage.service";
import { fabricPresets } from "./fabric-presets";
import { FABRICS_DB } from "./fabrics.service";

const OWNER_ID = "system-fabric-library";
const ASSET_DIRECTORY = resolve(__dirname, "../../../assets/fabrics");
const MIME_TYPE = "image/webp";
const RETRY_DELAY_MS = 15_000;

type Preset = (typeof fabricPresets)[number];
type PresetDatabase = Pick<PrismaClient, "$transaction" | "fabric" | "fileAsset" | "user">;

const presetId = (preset: Preset) => `fabric-preset-${preset.slug}`;

@Injectable()
export class FabricPresetsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FabricPresetsService.name);
  private retry?: ReturnType<typeof setTimeout>;
  private stopping = false;

  constructor(
    @Inject(FABRICS_DB) private readonly database: PresetDatabase,
    @Inject(S3FileStorage) private readonly storage: Pick<S3FileStorage, "uploadBuffer">,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.install();
    } catch (error) {
      if (this.stopping) return;
      this.logger.warn("内置面料初始化失败，稍后自动重试", error);
      this.retry = setTimeout(() => { void this.onModuleInit(); }, RETRY_DELAY_MS).unref();
    }
  }

  onModuleDestroy(): void {
    this.stopping = true;
    clearTimeout(this.retry);
  }

  private async install(): Promise<void> {
    const existing = new Set((await this.database.fabric.findMany({
      where: { id: { in: fabricPresets.map(presetId) } },
      select: { id: true },
    })).map(({ id }) => id));

    const files: Prisma.FileAssetCreateManyInput[] = [];
    const fabrics: Prisma.FabricCreateManyInput[] = [];
    for (const preset of fabricPresets) {
      const id = presetId(preset);
      if (existing.has(id)) continue;
      const details = fabricDetailsSchema.parse({
        name: preset.name,
        category: preset.category,
        appearanceNotes: preset.appearanceNotes,
        provenance: { appearanceNotes: { source: "ai_visual", note: "AI 生成的面料外观参考" } },
      });
      const file = await this.uploadImages(preset, `${id}-image`);
      files.push(file);
      fabrics.push({ id, scope: FabricScope.PRESET, mainFileId: file.id, tags: [...preset.tags], details });
    }
    if (!fabrics.length) return;

    // The catalog uses private FileAssets with an owner that cannot sign in.
    // Publish records only after the images and thumbnails have been uploaded.
    await this.database.$transaction([
      this.database.user.createMany({
        data: [{ id: OWNER_ID, email: "fabric-library@catalog.invalid", name: "Atelier 面料库", deletedAt: new Date() }],
        skipDuplicates: true,
      }),
      this.database.fileAsset.createMany({ data: files, skipDuplicates: true }),
      this.database.fabric.createMany({ data: fabrics, skipDuplicates: true }),
    ]);
  }

  private async uploadImages(preset: Preset, id: string) {
    const bytes = await readFile(resolve(ASSET_DIRECTORY, `${preset.slug}.webp`));
    const source = sharp(bytes);
    const { width, height } = await source.metadata();
    const thumbnail = (size: number) => source.clone()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 86 })
      .toBuffer();
    const prefix = `presets/fabrics/${preset.slug}`;
    const objectKey = `${prefix}/original.webp`;
    const thumbnail256Key = `${prefix}/256.webp`;
    const thumbnail1024Key = `${prefix}/1024.webp`;
    const [sha256] = await Promise.all([
      this.put(objectKey, bytes),
      thumbnail(256).then(image => this.put(thumbnail256Key, image)),
      thumbnail(1024).then(image => this.put(thumbnail1024Key, image)),
    ]);
    return {
      id,
      ownerId: OWNER_ID,
      originalName: `${preset.name}.webp`,
      mimeType: MIME_TYPE,
      sizeBytes: bytes.length,
      sha256,
      objectKey,
      thumbnail256Key,
      thumbnail1024Key,
      width,
      height,
      status: FileStatus.READY,
      completedAt: new Date(),
    };
  }

  private async put(key: string, bytes: Buffer): Promise<string> {
    const digest = createHash("sha256").update(bytes).digest();
    await this.storage.uploadBuffer(key, bytes, MIME_TYPE, digest.toString("base64"));
    return digest.toString("hex");
  }
}
