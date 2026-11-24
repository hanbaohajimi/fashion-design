import {
  Inject,
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { Prisma, type PrismaClient } from "@fashion/db";
import { imageFeedbackSchema, type ImageFeedback } from "@fashion/shared";
import { DESIGN_ASSETS_DB } from "./design-assets.service";
import { ProjectAccessPolicy } from "../studio/project-access.policy";
import { S3FileStorage } from "../files/storage.service";

@Injectable()
export class ImageWorkspaceService {
  constructor(
    @Inject(DESIGN_ASSETS_DB) private readonly db: PrismaClient,
    @Inject(ProjectAccessPolicy) private readonly access: ProjectAccessPolicy,
    @Inject(S3FileStorage) private readonly storage: S3FileStorage,
  ) {}

  async owned(userId: string, assetId: string) {
    const asset = await this.db.designAsset.findFirst({
      where: { id: assetId, archivedAt: null },
    });
    if (!asset) throw new NotFoundException("图片不存在");
    await this.access.require(userId, asset.projectId);
    return asset;
  }
  async feedback(userId: string, assetId: string): Promise<ImageFeedback> {
    await this.owned(userId, assetId);
    const saved = await this.db.imageAssetFeedback.findUnique({
      where: { assetId },
    });
    return saved
      ? imageFeedbackSchema.parse({
          ...(saved.data as object),
          revision: saved.revision,
        })
      : { revision: 0, annotations: [], comments: [] };
  }
  async save(userId: string, assetId: string, input: ImageFeedback) {
    await this.owned(userId, assetId);
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${assetId}))`;
      const current = await tx.imageAssetFeedback.findUnique({
        where: { assetId },
      });
      if ((current?.revision ?? 0) !== input.revision)
        throw new ConflictException("标注已在其他窗口更新，请重新加载后合并");
      const revision = input.revision + 1;
      const data = JSON.parse(
        JSON.stringify({
          annotations: input.annotations,
          comments: input.comments,
        }),
      ) as Prisma.InputJsonValue;
      await tx.imageAssetFeedback.upsert({
        where: { assetId },
        create: { assetId, revision, data },
        update: { revision, data },
      });
      return { ...input, revision };
    });
  }
  async bytes(asset: { url: string }) {
    if (!asset.url.startsWith("s3://"))
      throw new BadRequestException("图片尚未保存到私有存储");
    const key = asset.url.slice(5);
    const info = await this.storage.head(key);
    if (info.contentLength <= 0 || info.contentLength > 50 * 1024 * 1024)
      throw new BadRequestException("图片文件大小不受支持");
    return {
      body: Buffer.from(await this.storage.readPrefix(key, info.contentLength)),
      contentType: info.contentType ?? "image/png",
    };
  }
}
