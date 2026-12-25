"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { BRAND_NAME } from "../brand";
import { BrandLockup } from "./BrandLockup";
import { Dialog } from "./ui";
import { useWorkspaceChrome } from "./WorkspaceChrome";
import { TooltipButton } from "./WarmTooltip";
import { WorkspaceToolIcon } from "../modules/projects/WorkspaceToolIcon";
import styles from "./archive-navigation.module.css";

export type ArchiveSection =
  | "home"
  | "projects"
  | "studio"
  | "fabrics"
  | "assets"
  | "trends";

export function WorkspaceDirectoryToggle() {
  const { open, setOpen, compact, focused } = useWorkspaceChrome();
  return (
    <TooltipButton
      id="workspace-navigation-toggle"
      className={`${styles.toggle} ${styles.reopen}`}
      type="button"
      hidden={focused || (open && !compact)}
      aria-label="展开工作区目录"
      title="展开工作区目录"
      aria-controls="workspace-navigation"
      aria-expanded={open}
      data-guide={!open ? "projects-navigation" : undefined}
      data-guide-variant="collapsed"
      onClick={() => {
        setOpen(!open);
        if (!compact && !open)
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>("#workspace-navigation button")?.focus(),
          );
      }}
    >
      <BrandLockup tone="color" size={36} showText={false} alt="" />
    </TooltipButton>
  );
}

/** Global destinations only; project operations live in the canvas catalog. */
export function ArchiveNavigation({
  current,
  account,
}: {
  readonly current: ArchiveSection;
  readonly account?: ReactNode;
}) {
  const { open, setOpen, compact, kind } = useWorkspaceChrome();
  const close = (preventScroll = false) => {
    setOpen(false);
    requestAnimationFrame(() =>
      document.getElementById("workspace-navigation-toggle")?.focus({ preventScroll }),
    );
  };
  const link = (
    id: "home" | "projects" | "assets" | "trends",
    label: string,
    href: string,
  ) => (
    <Link
      href={href}
      prefetch={id === "trends" ? false : null}
      aria-current={
        current === id ||
        (id === "projects" && current === "studio")
          ? "page"
          : undefined
      }
    >
      <WorkspaceToolIcon name={id} size={20} />
      <span>{label}</span>
    </Link>
  );
  const directory = (
    <aside
      className={styles.rail}
      data-archive-navigation
      data-expanded={open}
      data-navigation-kind={kind}
      id="workspace-navigation"
      inert={!open}
      aria-hidden={!open || undefined}
      aria-label="工作区目录"
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.currentTarget.querySelector("details[open]")
        ) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className={styles.brandRow}>
        <Link
          href="/"
          className={styles.brand}
          aria-label={`${BRAND_NAME} 首页`}
        >
          <BrandLockup tone="color" size={40} />
        </Link>
        <TooltipButton
          className={styles.toggle}
          type="button"
          data-tooltip-escape-owner
          aria-label="收起工作区目录"
          onClick={(event) => close(event.detail > 0)}
        >
          <svg
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2.75" y="4" width="18.5" height="16" rx="3" />
            <path d="M9 4v16m7-11-3 3 3 3" />
          </svg>
        </TooltipButton>
      </div>
      <nav
        aria-label="工作区导航"
        className={styles.navigation}
        data-guide="projects-navigation"
        data-workspace-navigation-scroll
      >
        {link("home", "首页", "/")}
        {link("projects", "项目", "/projects")}
        {link("assets", "资产库", "/assets")}
        {link("trends", "发现", "/trends")}
      </nav>
      <div className={styles.account}>{account}</div>
    </aside>
  );
  return compact ? (
    <Dialog
      open={open}
      label="工作区目录"
      variant="navigation"
      className={styles.drawer}
      returnFocusSelector="#workspace-navigation-toggle"
      onClose={() => setOpen(false)}
    >
      {directory}
    </Dialog>
  ) : directory;
}
