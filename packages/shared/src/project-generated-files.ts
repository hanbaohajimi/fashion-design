export type GeneratedFileKind = "image" | "video" | "audio" | "document";
export type GeneratedFileFilter = GeneratedFileKind | "all";
export type GeneratedFileDomain = "asset" | "runway" | "export";

export interface ProjectGeneratedFile {
  id: string;
  domain: GeneratedFileDomain;
  resourceId: string;
  kind: GeneratedFileKind;
  title: string;
  operation: string;
  createdAt: string;
  archived: boolean;
  status: "ready" | "expired" | "unavailable";
  mimeType: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  sizeBytes: number | null;
  expiresAt: string | null;
  previewUrl: string | null;
  contentUrl: string | null;
  sourceHref: string | null;
  nodeId: string | null;
}

export interface ProjectGeneratedFilePage {
  items: ProjectGeneratedFile[];
  nextCursor: string | null;
}
/** Normalize characters that cannot be used in a portable download name. */
export function exportNameStem(value: string): string {
  return value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-").replace(/\s+/gu, " ");
}

/** Old exports converted spaces to hyphens; keep the saved file discoverable under its human name. */
export function exportNameSearchAlternatives(query: string): string[] {
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const stem = exportNameStem(query);
  return [...new Set([stem, stem.replace(/ /gu, "-")])].filter(value => value && value !== query);
}
