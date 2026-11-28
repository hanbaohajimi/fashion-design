export const imageAspectPresets = [
  { name: "方形", ratio: "1:1", width: 1024, height: 1024 },
  { name: "竖幅", ratio: "3:4", width: 768, height: 1024 },
  { name: "故事", ratio: "9:16", width: 864, height: 1536 },
  { name: "横幅", ratio: "4:3", width: 1024, height: 768 },
  { name: "宽屏", ratio: "16:9", width: 1536, height: 864 },
] as const;
export type ImageAspectPreset = typeof imageAspectPresets[number];

export interface ImageAspectRun { preset: ImageAspectPreset; nodeId: string | null }

export function readAspectRun(key: string): ImageAspectRun | null {
  try {
    const saved = key && JSON.parse(sessionStorage.getItem(key) ?? "null");
    const preset = imageAspectPresets.find(item => item.ratio === saved?.ratio);
    return preset && typeof saved.nodeId === "string" && saved.nodeId ? { preset, nodeId: saved.nodeId } : null;
  } catch {
    return null;
  }
}

export function rememberAspectRun(key: string, run: ImageAspectRun | null) {
  if (!key) return;
  try {
    if (run?.nodeId) sessionStorage.setItem(key, JSON.stringify({ ratio: run.preset.ratio, nodeId: run.nodeId }));
    else sessionStorage.removeItem(key);
  } catch { /* In-memory tracking is sufficient for the open editor. */ }
}
