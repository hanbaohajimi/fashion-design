export const imageToolEntries = [
  { action: "inpaint", label: "局部修改", description: "在原图上画线或标记，输入修改要求" },
  { action: "erase", label: "擦除", description: "涂抹需要移除的元素" },
  { action: "remove_background", label: "移除背景", description: "生成保留主体的透明背景图" },
  { action: "crop", label: "裁剪图片", description: "调整原图的保留范围" },
  { action: "outpaint", label: "扩展画面", description: "补全原图四周的内容" },
  { action: "orient", label: "旋转与翻转", description: "调整角度或镜像图片" },
  { action: "adjust", label: "色彩与明暗", description: "调整亮度、对比度、饱和度与冷暖" },
] as const;
export type ImageToolEntry = (typeof imageToolEntries)[number]["action"];
export interface ImageToolEntryRequest { assetId: string; action: ImageToolEntry | "history"; nonce: number }

/** Entry commands select an editor only; business submission remains explicit. */
export function imageToolEntryMode(action: ImageToolEntry | "history") {
  return action === "crop" || action === "outpaint" ? "resize" : action;
}
