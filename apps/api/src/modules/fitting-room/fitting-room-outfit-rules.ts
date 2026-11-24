import { BadRequestException } from "@nestjs/common";
import type { OutfitSnapshotItem } from "@fashion/shared";
import sharp from "sharp";
import type { S3FileStorage } from "../files/storage.service";

const MAX_BYTES = 20 * 1024 * 1024;
export async function readWardrobeImage(
  storage: S3FileStorage,
  url: string,
): Promise<Buffer> {
  if (!url.startsWith("s3://"))
    throw new BadRequestException("单品素材必须位于项目私有存储中");
  const key = url.slice(5);
  const head = await storage.head(key);
  if (head.contentLength <= 0 || head.contentLength > MAX_BYTES)
    throw new BadRequestException("单品素材大小需在 20 MB 以内");
  const bytes = Buffer.from(await storage.readPrefix(key, head.contentLength));
  if (bytes.length !== head.contentLength)
    throw new BadRequestException("单品素材读取不完整");
  try {
    const metadata = await sharp(bytes, {
      limitInputPixels: 33_554_432,
    }).metadata();
    if (
      !metadata.width ||
      !metadata.height ||
      !["png", "jpeg", "webp"].includes(metadata.format ?? "")
    )
      throw new Error("format");
  } catch {
    throw new BadRequestException(
      "单品素材必须是可读取的 PNG、JPEG 或 WebP 图片",
    );
  }
  return bytes;
}

export async function cropWardrobeImage(
  bytes: Buffer,
  region: { x: number; y: number; width: number; height: number },
): Promise<Buffer> {
  const rotated = await sharp(bytes).rotate().png().toBuffer();
  const meta = await sharp(rotated).metadata();
  const width = meta.width;
  const height = meta.height;
  if (!width || !height) throw new BadRequestException("图片缺少可用尺寸");
  const left = Math.min(width - 1, Math.floor(region.x * width));
  const top = Math.min(height - 1, Math.floor(region.y * height));
  return sharp(rotated)
    .extract({
      left,
      top,
      width: Math.max(
        1,
        Math.min(width - left, Math.round(region.width * width)),
      ),
      height: Math.max(
        1,
        Math.min(height - top, Math.round(region.height * height)),
      ),
    })
    .png()
    .toBuffer();
}

export function assertOutfitItems(
  items: Pick<OutfitSnapshotItem, "itemId" | "category" | "layer">[],
  layeringConfirmed = false,
): void {
  if (new Set(items.map((item) => item.itemId)).size !== items.length)
    throw new BadRequestException("同一单品只能选择一个修订");
  const singleton = [
    "top",
    "outerwear",
    "bottom",
    "onepiece",
    "shoes",
    "bag",
    "hat",
    "scarf",
    "belt",
  ];
  for (const category of singleton) {
    const group = items.filter((item) => item.category === category);
    if (
      group.length > 1 &&
      (!layeringConfirmed ||
        new Set(group.map((item) => item.layer)).size !== group.length)
    )
      throw new BadRequestException(
        "同一穿着位置需要明确确认叠穿并设置不同层级，或替换原选择",
      );
  }
  if (
    items.some((item) => item.category === "onepiece") &&
    items.some((item) => item.category === "top" || item.category === "bottom")
  ) {
    const onepieces = items.filter((item) => item.category === "onepiece");
    if (
      !layeringConfirmed ||
      items.some(
        (item) =>
          ["top", "bottom"].includes(item.category) &&
          onepieces.some((onepiece) => onepiece.layer === item.layer),
      )
    )
      throw new BadRequestException(
        "连体单品与分体组合需要明确确认叠穿并设置不同层级",
      );
  }
}

export function outfitPrompt(
  items: Pick<OutfitSnapshotItem, "name" | "category" | "layer" | "wearNote">[],
): string {
  return [
    "第一张参考是原始模特，后续参考分别为独立单品。准确保留人物身份、脸型、肤色和身体比例。输出居中全身正面试穿摄影，人物自然站立、双臂稍离身体、眼睛朝正前，头顶与双脚完整入镜，白色无缝棚拍背景、柔光与极轻接触阴影。",
    "把以下全部单品穿戴在同一位模特身上；使用所给单品，不另行设计、不添加替代款，不绘制参考拼图或文字。保留颜色、图案位置、结构、材质视觉特征。层级数值越大越靠外。",
    ...items.map(
      (item, index) =>
        `参考 ${index + 2}：${item.name}；类别 ${item.category}；层级 ${item.layer}；${item.wearNote}`,
    ),
  ].join("\n");
}
