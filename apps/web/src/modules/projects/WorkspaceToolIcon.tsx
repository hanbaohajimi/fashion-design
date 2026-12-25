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
    | "arrow"
    | "archive"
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
          <path d="m3.5 9 7-5.5a2.4 2.4 0 0 1 3 0l7 5.5v9.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
          <path d="M9.5 16.5h5" />
        </>
      ) : name === "plus" ? (
        <path d="M12 4v16M4 12h16" />
      ) : name === "arrow" ? (
        <path d="M4 12h16m-6-6 6 6-6 6" />
      ) : name === "archive" ? (
        <>
          <rect x="3" y="3.5" width="18" height="4.5" rx="1.5" />
          <path d="M4.5 8v10.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8m-10 4h5" />
        </>
      ) : name === "projects" ? (
        <path d="M2.5 18V6a2 2 0 0 1 2-2h4a2 2 0 0 1 1.5.7L12 7h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Zm0-8h19" />
      ) : name === "assets" ? (
        <>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="3.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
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
          <path d="M9.8 6.7a2.2 2.2 0 1 1 3.5 1.8c-.9.6-1.3.9-1.3 1.8v.7l9 6a1.2 1.2 0 0 1-.7 2.2H3.7A1.2 1.2 0 0 1 3 17l9-6" />
        </>
      ) : name === "runway" ? (
        <>
          <path d="M3 13V4.5h18V13M7 13V8.5h10V13M8.5 13 3 20h18l-5.5-7zM12 13V9" />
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
