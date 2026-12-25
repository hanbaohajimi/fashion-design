import type { WardrobeCategory } from "@fashion/shared";

export const categoryGroups = [
  "all",
  "top",
  "outerwear",
  "bottom",
  "onepiece",
  "shoes",
  "accessory",
] as const;
export type CategoryGroup = (typeof categoryGroups)[number];
export function categoryGroup(value: WardrobeCategory): CategoryGroup {
  switch (value) {
    case "bag":
    case "hat":
    case "scarf":
    case "belt":
      return "accessory";
    default:
      return value;
  }
}

const paths = {
  all: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  top: "M8 4 3 6 1.8 11l3.7 1.8L7 10.5V21h10V10.5l1.5 2.3 3.7-1.8L21 6l-5-2c-1 3.4-7 3.4-8 0Z",
  outerwear:
    "m8 4 4-1 4 1 3 3 2 13-4 .8-1-8 .4 8.2H7.6L8 12.8l-1 8-4-.8L5 7z M9 4l3 5 3-5 M12 9v12 M9 4l-1 4 3 2 M15 4l1 4-3 2",
  bottom: "M6.5 3h11L20 21h-6l-2-11-2 11H4z M6.4 6h11.2 M12 6v3",
  onepiece: "M9 3h2l1 3 1-3h2l1 4-2 5 5 9H5l5-9-2-5z M10 12h4",
  shoes:
    "M3 12c2 1 4 1 6-1l1-4 3 2 2 3c1.7 1.5 4.2 2 6 2.6V18H3z M3 15.8l6 .4 4-.5 8 .3 M12 10l-2 2 M14 12l-1.8 1.6",
  accessory: "M5 8h14l1.5 12h-17z M8.5 9V6a3.5 3.5 0 0 1 7 0v3",
  photo: "M4 4h16v16H4z M5 16l5-5 4 4 2-2 4 4 M15 8.5h.01",
  upload: "M12 15V3m-5 5 5-5 5 5 M4 15v5h16v-5",
  runway: "M5 4h14v12H5z M9 16l-3 5h12l-3-5 M9 8h6",
  crop: "M7 3v13a1 1 0 0 0 1 1h13 M3 7h13a1 1 0 0 1 1 1v13",
  add: "M12 5v14M5 12h14",
  project: "M3 18V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  undo: "m8 4-5 5 5 5 M4 9h9a6 6 0 0 1 0 12h-3",
  redo: "m16 4 5 5-5 5 M20 9h-9a6 6 0 0 0 0 12h3",
  frame: "M3 9V4h5 M16 4h5v5 M21 15v5h-5 M8 20H3v-5 M9 8h6v8H9z",
  reset: "M4 10a8 8 0 1 1 1 7 M4 4v6h6",
  down: "m6 9 6 6 6-6",
  back: "m14 5-7 7 7 7",
  hanger:
    "M10 7a2.3 2.3 0 1 1 3.2 2.2c-1 .4-1.2 1-1.2 2v.6l8.5 5c1.1.7.6 2.2-.7 2.2H4.2c-1.3 0-1.8-1.5-.7-2.2l8.5-5",
} as const;
export function FittingIcon({
  name,
  size = 19,
}: {
  name: keyof typeof paths;
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
