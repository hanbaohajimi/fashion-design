interface ProjectPlaceholderProps {
  readonly width?: number;
  readonly variant?: "project" | "archive" | "search";
}

/** A folder with a paper pattern. No simulated project artwork or metadata. */
export function ProjectPlaceholder({ width = 88, variant = "project" }: ProjectPlaceholderProps) {
  return (
    <svg
      aria-hidden="true"
      width={width}
      height={width * 0.8}
      viewBox="0 0 100 80"
      fill="none"
      stroke="var(--color-study-outline)"
      strokeWidth="1.2"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path
        d="M11 62V21a4 4 0 0 1 4-4h22l7 7h37a4 4 0 0 1 4 4v34z"
        fill="var(--color-welcome-mist)"
      />
      <g transform="rotate(9 52 35)">
        <rect x="33" y="7" width="42" height="52" rx="2" fill="var(--color-paper)" />
        <path d="M48 16c2 5 10 5 12 0l9 5-3 7-4-2v14H46V26l-4 2-3-7z" />
        <path d="M54 20v17" strokeDasharray="2 3" />
      </g>
      <path
        d="M11 63 8 35h29l5 5h48l-4 23a5 5 0 0 1-5 4H16a5 5 0 0 1-5-4Z"
        fill="var(--color-action-subtle)"
      />
      {variant === "archive" ? (
        <g>
          <rect x="8" y="37" width="82" height="8" rx="2" fill="var(--color-welcome-mist)" />
          <rect x="37" y="50" width="24" height="10" rx="2" fill="var(--color-paper)" />
          <path d="M44 55h10" />
        </g>
      ) : (
        <path d="M40 52h17" strokeWidth="2" />
      )}
      {variant === "search" ? (
        <g stroke="var(--color-action)">
          <path d="m84 63 10 10" strokeWidth="4" />
          <circle cx="76" cy="55" r="12" fill="var(--color-paper)" strokeWidth="2" />
          <path d="M70 55a6 6 0 0 1 6-6" stroke="var(--color-study-outline)" />
        </g>
      ) : null}
    </svg>
  );
}
