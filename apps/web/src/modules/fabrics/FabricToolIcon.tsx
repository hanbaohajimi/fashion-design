import { WorkspaceToolIcon } from "../projects/WorkspaceToolIcon";

const paths = {
  preset: "m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-1a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v1",
  compare: "M12 2v20M9 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4M15 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4",
  filter: "M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm8 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  flip: "M6 8V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v4M6 16v4a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-4M3.5 10Q2 11 2 12c0 2 4.5 3.5 10 3.5S22 14 22 12q0-1-1.5-2M9.5 12.5l3 3-3 3",
  upload: "M12 15V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  back: "M20 12H4m7-7-7 7 7 7",
};

export function FabricToolIcon({ name }: { name: "all" | keyof typeof paths }) {
  if (name === "all") return <WorkspaceToolIcon name="fabrics" size={17} />;
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
