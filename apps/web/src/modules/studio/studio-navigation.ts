/** Destinations available from the project workroom. */
export const STUDIO_GROUPS = [
  {
    label: "创作",
    items: [
      { value: "planning", label: "系列工作台" },
      { value: "fitting-room", label: "试衣间" },
      { value: "runway", label: "服装秀" },
    ],
  },
] as const;

export const STUDIO_TABS = STUDIO_GROUPS.flatMap((group) => [...group.items])
  .filter((item) => item.value !== "fitting-room");
export type StudioTab = (typeof STUDIO_TABS)[number]["value"];
export function isStudioTab(value: string | undefined): value is StudioTab {
  return STUDIO_TABS.some((item) => item.value === value);
}
