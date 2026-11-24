import { imageToolEntries, type ImageToolEntry } from "./image-tool-entry";

export const creationCatalog: readonly { id: string; title: string; description: string; category: string; module: "image" | "collections"; imageAction?: ImageToolEntry }[] = [
  { id: "image", title: "图片创作", description: "输入要求，连接参考，生成新作品", category: "图片", module: "image" },
  { id: "collections", title: "系列工作台", description: "定义设计方向、安排款式规划与扩展系列", category: "工作台", module: "collections" },
  ...imageToolEntries.map((entry) => ({ id: `image-${entry.action}`, title: entry.label, description: entry.description, category: "图片", module: "image" as const, imageAction: entry.action })),
];
