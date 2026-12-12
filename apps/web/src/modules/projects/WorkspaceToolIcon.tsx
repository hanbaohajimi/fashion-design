import type { ProjectDestination } from "./workspace-tools";

export function WorkspaceToolIcon({
  name,
  size = 24,
}: {
  name:
    | ProjectDestination
    | "image"
    | "home"
    | "projects"
    | "assets"
    | "trends"
    | "fabrics"
    | "plus";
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
      {name === "home" ? (
        <>
          <path d="m3 10 9-7 9 7v10H3Z" />
          <path d="M9 20v-7h6v7" />
        </>
      ) : name === "plus" ? (
        <path d="M12 4v16M4 12h16" />
      ) : name === "projects" ? (
        <>
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
        </>
      ) : name === "assets" ? (
        <>
          <rect x="3" y="7" width="13" height="13" rx="2" />
          <path d="M8 7V4h13v12h-5" />
        </>
      ) : name === "trends" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="m16 8-2.5 5.5L8 16l2.5-5.5Z" />
        </>
      ) : name === "fabrics" ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
        </>
      ) : name === "fitting-room" ? (
        <>
          <path d="M10 6a2 2 0 1 1 4 0c0 2-2 2-2 4l9 7v2H3v-2l9-7" />
        </>
      ) : name === "runway" ? (
        <>
          <path d="m8 3-5 18h18L16 3M12 4v3m0 4v3m0 4v2" />
        </>
      ) : (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 15 4-5 3 3 3-5" />
        </>
      )}
    </svg>
  );
}
