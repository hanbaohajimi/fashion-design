"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { AppHeader } from "../../components/AppHeader";
import { StatusMark } from "../../components/StatusMark";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import controls from "../../components/ui.module.css";
import pageStyles from "../../components/workspace-page.module.css";
import { Button, ImagePreview, Notice, Skeleton, SkeletonGroup } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useGuardedRouter } from "../use-guarded-router";
import { PublicLanding } from "./PublicLanding";
import { lookImage, packshot } from "./lookbook-data";
import { useProjects } from "./use-projects";
import { useProjectEntry } from "./ProjectEntryProvider";
import { ProjectPlaceholder } from "./ProjectPlaceholder";
import { HOME_SHORTCUTS, type HomeShortcut } from "./workspace-tools";
import { WorkspaceToolIcon } from "./WorkspaceToolIcon";
import { ProjectEditedTime } from "./ProjectEditedTime";
import type { Project } from "./project-types";
import styles from "./home.module.css";

function ShirtStudy() {
  return (
    <span className={styles.study} aria-hidden="true">
      <svg className={styles.pattern} viewBox="0 0 600 240" fill="none" preserveAspectRatio="xMidYMid slice">
        <g stroke="currentColor" strokeLinejoin="round">
          <path d="M306-8Q274 42 290 75C309 114 351 97 398 29L588 61Q562 145 600 176M283 257l61-208M241 145l384 62M530 14l-42 255" />
          <path d="M295-7Q265 42 280 79C303 128 358 99 402 40L575 69Q552 153 600 189M319 11l-30 104M263 223l342 54" strokeDasharray="5 5" />
          <path d="m574 99 8 4-10 5m-7 43 10-5m-9 9 10-5M333 224l15-92m-6 6 6-6 3 9m-13 77-5 6-3-8" />
        </g>
      </svg>
      <svg className={styles.flat} viewBox="0 0 230 240" fill="none">
        <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d="m85 24-46 16Q22 53 21 102l-11 97 24 4 25-107 1 62-4 46q60 22 118 0l-4-46 1-62 25 107 24-4-11-97q-1-49-18-62l-46-16" />
          <path d="M39 40q1 42 20 56M191 40q-1 42-20 56M115 49v165M84 25l8-12c13-4 33-4 46 0l8 12-4 33-27-9-27 9-4-33Z" />
          <path d="M92 13q3 21 23 36 20-15 23-36M95 25q19-6 40 0M130 77h28v28l-14 5-14-5Z" />
          <path d="m10 199-2 17 22 4 4-17m162 0 4 17 22-4-2-17M5 223l219 0M48 12h134M75 6v222M162 6v222" />
          <path d="M109 49v164M121 49v164M57 198q58 22 116 0M130 83h28M43 38q1 39 16 52M187 38q-1 39-16 52" strokeDasharray="3 3" />
          <path d="M115 68v130" strokeDasharray=".1 21.5" strokeWidth="3" />
        </g>
      </svg>
      <span className={styles.studyCard}>
        <span className={styles.shirt} style={packshot(0, 1)} />
        <span className={styles.studyCaption}>参考单品</span>
      </span>
      <span className={styles.swatches}>
        <span /><span /><span /><span />
      </span>
      <svg className={styles.thread} viewBox="0 0 154 76" fill="none">
        <path
          d="M4 63C44 76 96 53 88 30 77 2 44 66 94 52c18-5 29-24 52-39m-16 1 17-2-4 16"
          stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        />
      </svg>
      <span className={styles.studyModel}>
        <Image src={lookImage(0, true)} width={571} height={1010} alt="" loading="eager" unoptimized />
        <i /><i /><i /><i />
      </span>
    </span>
  );
}

function ShortcutPreview({ tool }: { tool: HomeShortcut }) {
  return tool === "fitting-room" ? (
    <span className={styles.pieces} aria-hidden="true">
      {[0, 1, 2].map((item) => <span key={item} style={packshot(1, item)} />)}
    </span>
  ) : (
    <span className={styles.lineup} aria-hidden="true">
      {[1, 0, 2].map((look) => (
        <Image
          key={look}
          src={lookImage(look, true)}
          alt=""
          width={look === 0 ? 36 : 30}
          height={look === 0 ? 64 : 53}
          unoptimized={look === 0}
          fetchPriority="low"
          draggable={false}
        />
      ))}
    </span>
  );
}

// The first page can overlap a previously loaded page after a project moves.
function recentProjects(pages: readonly { items: readonly Project[] }[] = []) {
  const recent = new Map<string, Project>();
  for (const page of pages) {
    for (const project of page.items) {
      if (project.optimistic || recent.has(project.id)) continue;
      recent.set(project.id, project);
      if (recent.size === 6) return [...recent.values()];
    }
  }
  return [...recent.values()];
}

export function WorkspaceHome() {
  const { session, loading } = useAuth();
  const query = useProjects("", "active", Boolean(session));
  const entry = useProjectEntry();
  const params = useSearchParams();
  const router = useGuardedRouter();
  useEffect(() => {
    if (session && params.get("new") === "1")
      void router.replace("/projects?new=1");
  }, [session, params, router]);
  if (loading)
    return (
      <main className={`${pageStyles.page} ${styles.page}`}>
        <WorkspacePageHeader title="创作首页" />
        <Skeleton label="正在打开工作室" />
      </main>
    );
  if (!session) return <PublicLanding />;
  const { pending } = entry;
  const creatingCanvas = pending && "destination" in pending && pending.destination === "canvas";
  const creatingShortcut = pending && "shortcut" in pending ? pending.shortcut : null;
  const projects = recentProjects(query.data?.pages);
  return (
    <main
      className={`${pageStyles.page} ${styles.page}`}
      data-guide-page="home"
      data-guide-ready={query.isSuccess ? "true" : "false"}
    >
      <AppHeader current="home" guideReady={query.isSuccess} />
      <div>
        <WorkspacePageHeader title="创作首页" showDirectoryToggle />
        <button
          type="button"
          className={styles.createCanvas}
          data-guide="home-create"
          disabled={entry.creating}
          aria-busy={creatingCanvas || undefined}
          onClick={() => void entry.create()}
        >
          <span className={styles.createCopy}>
            <strong>{creatingCanvas ? "正在创建项目…" : "新建项目创作"}</strong>
            <span className={styles.createMark}>
              {creatingCanvas
                ? <StatusMark status="running" size={17} decorative />
                : <WorkspaceToolIcon name="plus" size={17} />}
              打开空白画布
            </span>
          </span>
          <ShirtStudy />
        </button>
        <section
          className={styles.shortcuts}
          aria-label="创作快捷入口"
          data-guide="home-shortcuts"
        >
          {HOME_SHORTCUTS.map((tool) => (
            <div key={tool.value} className={styles.shortcut}>
              <span className={styles.shortcutIcon}>
                {creatingShortcut === tool.value
                  ? <StatusMark status="running" size={26} decorative />
                  : <WorkspaceToolIcon name={tool.value} size={26} />}
              </span>
              <span className={styles.shortcutCopy}>
                <button
                  type="button"
                  data-tool={tool.value}
                  aria-describedby={`home-${tool.value}-hint`}
                  disabled={entry.creating}
                  aria-busy={creatingShortcut === tool.value || undefined}
                  onClick={() => void entry.start(tool.value)}
                >
                  {tool.label}
                </button>
                <span id={`home-${tool.value}-hint`} role="status">
                  {creatingShortcut === tool.value
                    ? "正在创建项目…"
                    : tool.value === "fitting-room"
                      ? "搭配单品，预览试穿效果"
                      : "选择造型，编排走秀分镜"}
                </span>
              </span>
              <ShortcutPreview tool={tool.value} />
              <WorkspaceToolIcon name="arrow" size={20} />
            </div>
          ))}
        </section>
        <section
          className={styles.recent}
          aria-labelledby="recent-projects"
          data-guide="home-recent"
        >
          <header className={styles.sectionHeading}>
            <h2 id="recent-projects">最近项目</h2>
            <Link className={controls.button} href="/projects">
              全部项目
              <WorkspaceToolIcon name="arrow" size={16} />
            </Link>
          </header>
          {query.isError ? (
            <Notice tone="error" action={
              <Button loading={query.isFetching} onClick={() => void query.refetch()}>重新加载</Button>
            }>
              {projects.length ? "最近项目刷新失败，仍显示上次载入的项目。" : "最近项目读取失败。"}
            </Notice>
          ) : null}
          {query.isPending ? (
            <SkeletonGroup className={styles.projectGrid ?? ""}>
              {Array.from({ length: 3 }, (_, index) => (
                <div className={styles.project} key={index}>
                  <Skeleton label="正在加载最近项目" className={styles.projectCover} />
                  <div className={styles.projectSkeleton} aria-hidden="true" />
                </div>
              ))}
            </SkeletonGroup>
          ) : (
            <div className={styles.projectGrid}>
              {projects.map((project) => (
                <Link
                  key={project.id}
                  href={`/${encodeURIComponent(project.id)}`}
                  title={project.name}
                  className={styles.project}
                >
                  <div className={styles.projectCover} data-empty={!project.coverUrl || undefined}>
                    {project.coverUrl ? (
                      <ImagePreview src={project.coverUrl} alt="" retryable={false} />
                    ) : (
                      <ProjectPlaceholder />
                    )}
                  </div>
                  <span className={styles.projectInfo}>
                    <strong>{project.name}</strong>
                    <ProjectEditedTime project={project} />
                  </span>
                </Link>
              ))}
            </div>
          )}
          {!query.isPending && !query.isError && !projects.length ? (
            <div className={styles.empty}>
              <ProjectPlaceholder width={112} />
              <strong>暂无最近项目</strong>
              <p>新建项目后，可以在这里继续编辑。</p>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
