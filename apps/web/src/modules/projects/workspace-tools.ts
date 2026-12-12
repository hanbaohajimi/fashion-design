import { STUDIO_GROUPS, type StudioTab } from "../studio/studio-navigation";
import { fittingRoomHref } from "../studio/fitting-room/fitting-room-state";

export type ProjectDestination = "canvas" | "fitting-room" | StudioTab;
export const WORKSPACE_TOOL_GROUPS = STUDIO_GROUPS.map((group) => ({
  id: "creation",
  label: "创作工具",
  items: [
    { value: "canvas" as const, label: "画布创作" },
    ...group.items,
  ],
}));
const runwayShortcut = { value: "runway", label: "服装秀", canvasEntry: "project-runway" } as const;
const canvasShortcuts = [
  { value: "image", label: "服装生成", canvasEntry: "image" },
  runwayShortcut,
] as const;
export const HOME_SHORTCUTS = [
  { value: "fitting-room", label: "试衣间" },
  runwayShortcut,
] as const;
export type HomeShortcut = (typeof HOME_SHORTCUTS)[number]["value"];
export function canvasShortcut(value: string | null) {
  return canvasShortcuts.find((item) => item.value === value) ?? null;
}
export function homeShortcutHref(projectId: string, shortcut: HomeShortcut) {
  if (shortcut === "fitting-room") return fittingRoomHref(projectId);
  return `/${encodeURIComponent(projectId)}?openTool=${shortcut}`;
}
export function projectDestinationHref(
  projectId: string,
  destination: ProjectDestination,
) {
  const base = `/${encodeURIComponent(projectId)}`;
  if (destination === "canvas") return base;
  if (destination === "fitting-room") return fittingRoomHref(projectId);
  return `${base}/studio?tab=${destination}`;
}
export function destinationLabel(destination: ProjectDestination) {
  return (
    WORKSPACE_TOOL_GROUPS.flatMap((group) => group.items)
      .find((item) => item.value === destination)?.label ?? "画布创作"
  );
}
