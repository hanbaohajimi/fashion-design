export const fittingModelPresets = [
  { id: "lin-ran", name: "林冉" },
  { id: "amara-ellis", name: "阿玛拉" },
  { id: "sofia-reyes", name: "索菲娅" },
  { id: "chen-yu", name: "陈宇" },
  { id: "noah-bennett", name: "诺亚" },
] as const;

export type FittingModelPreset = (typeof fittingModelPresets)[number];
