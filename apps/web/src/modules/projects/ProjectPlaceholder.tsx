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
      <g transform="rotate(-12 40 37)">
        <rect x="20" y="12" width="36" height="40" rx="2" fill="var(--swatch-linen-wash)" />
        <path d="M26 19h20m-20 5h13m-13 5h13" stroke="var(--swatch-linen)" />
      </g>
      <g transform="rotate(7 54 32)">
        <rect x="33" y="6" width="44" height="52" rx="2" fill="var(--color-paper)" />
        <path d="m50 15-8 4-4 15 5 1 4-11v18h16V24l4 11 5-1-4-15-8-4" fill="var(--color-action-subtle)" />
        <path d="m50 15 1-2h8l1 2-5 6zM50 15l-1 7 6-1 6 1-1-7M55 21v20m3-16h4" />
        <path d="M53 24v13" strokeDasharray="1 3" />
      </g>
      <path
        d="M11 63 8 35h29l5 5h48l-4 23a5 5 0 0 1-5 4H16a5 5 0 0 1-5-4Z"
        fill="var(--color-selection-bg)"
      />
      {variant === "archive" ? (
        <g>
          <rect x="8" y="37" width="82" height="8" rx="2" fill="var(--color-welcome-mist)" />
          <rect x="37" y="50" width="24" height="10" rx="2" fill="var(--color-paper)" />
          <path d="M44 55h10" />
        </g>
      ) : (
        <g>
          <path d="M13 40h21l6 5h45" strokeDasharray="2 3" />
          <rect x="37" y="50" width="24" height="9" rx="2" fill="var(--color-paper)" />
          <path d="M43 54.5h12" />
        </g>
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
