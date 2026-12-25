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
import { HOME_SHORTCUTS } from "./workspace-tools";
import { WorkspaceToolIcon } from "./WorkspaceToolIcon";
import styles from "./home.module.css";

const editedDate = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit",
});

function ShirtStudy() {
  return (
    <span className={styles.study} aria-hidden="true">
      <svg className={styles.pattern} viewBox="0 0 600 240" fill="none" preserveAspectRatio="xMidYMid slice">
        <g stroke="currentColor">
          <path d="M6 248C129 191 66 23 217-12M19 249C134 197 80 25 230-9M237 276Q299 92 499-12M396-8l50 267M274 91l325-57M294 196l330-56" />
          <path d="M86 108Q219 90 271-18M402 254l-18-98q80-19 64-95l174-28M199 261l-30-165" strokeDasharray="4 5" />
          <path d="m96 55 8 8m-8 0 8-8m297 134 8 8m-8 0 8-8m127-53 8 8m-8 0 8-8" strokeWidth="1.4" />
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
  const projects =
    query.data?.pages
      .flatMap((page) => page.items)
      .filter((project) => !project.optimistic)
      .slice(0, 6) ?? [];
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
            <Notice tone="error">
              {projects.length ? "最近项目刷新失败，仍显示上次载入的项目。" : "最近项目读取失败。"}
              <Button loading={query.isFetching} onClick={() => void query.refetch()}>重新加载</Button>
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
                  href={`/${project.id}`}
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
                    <time dateTime={project.lastEditedAt ?? project.updatedAt}>
                      {editedDate.format(new Date(project.lastEditedAt ?? project.updatedAt))}
                    </time>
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
