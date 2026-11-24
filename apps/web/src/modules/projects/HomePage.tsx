"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { AppHeader } from "../../components/AppHeader";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import controls from "../../components/ui.module.css";
import pageStyles from "../../components/workspace-page.module.css";
import { Button, Notice, Skeleton } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useGuardedRouter } from "../use-guarded-router";
import { PublicLanding } from "./PublicLanding";
import { lookImage, packshot } from "./lookbook-data";
import { useProjects } from "./use-projects";
import { useProjectEntry } from "./ProjectEntryProvider";
import { HOME_SHORTCUTS } from "./workspace-tools";
import { WorkspaceToolIcon } from "./WorkspaceToolIcon";
import styles from "./home.module.css";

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
          aria-busy={entry.creating}
          onClick={() => void entry.create()}
        >
          <span className={styles.createCopy}>
            <strong>{entry.creating ? "正在创建项目…" : "新建项目创作"}</strong>
            <span className={styles.createMark}><WorkspaceToolIcon name="plus" size={17} />打开空白画布</span>
          </span>
          <span className={styles.study} aria-hidden="true">
            <span className={styles.studyHalo} />
            <span className={styles.studyCard}>
              <span className={styles.shirt} style={packshot(0, 1)} />
              <span className={styles.studyCaption}>参考单品</span>
            </span>
            <span className={styles.studyModel}>
              <Image src={lookImage(0, true)} width={571} height={1010} alt="" unoptimized />
              <i /><i /><i /><i />
            </span>
          </span>
        </button>
        <section
          className={styles.shortcuts}
          aria-label="创作快捷入口"
          data-guide="home-shortcuts"
        >
          {HOME_SHORTCUTS.map((tool) => (
            <button
              key={tool.value}
              data-tool={tool.value}
              type="button"
              disabled={entry.creating}
              aria-busy={entry.creating || undefined}
              onClick={() => void entry.start(tool.value)}
            >
              <span className={styles.shortcutIcon}>
                <WorkspaceToolIcon name={tool.value} size={26} />
              </span>
              <span>{tool.label}</span>
            </button>
          ))}
        </section>
        <section
          className={styles.recent}
          aria-labelledby="recent-projects"
          data-guide="home-recent"
        >
          <header className={styles.sectionHeading}>
            <h2 id="recent-projects">最近项目</h2>
            <Link className={controls.button} href="/projects">全部项目</Link>
          </header>
          {query.isError ? (
            <Notice tone="error">
              最近项目读取失败。
              <Button onClick={() => void query.refetch()}>重新加载</Button>
            </Notice>
          ) : null}
          <div className={styles.projectGrid}>
            {query.isPending
              ? Array.from({ length: 3 }, (_, index) => (
                  <Skeleton
                    key={index}
                    label="正在加载最近项目"
                    className={styles.projectSkeleton}
                  />
                ))
              : projects.map((project) => (
                  <Link
                    key={project.id}
                    href={`/${project.id}`}
                    className={styles.project}
                  >
                    <span className={styles.projectCover}>
                      {project.coverUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={project.coverUrl} alt="" />
                      ) : (
                        <WorkspaceToolIcon name="projects" size={24} />
                      )}
                    </span>
                    <span className={styles.projectInfo}>
                      <strong title={project.name}>{project.name}</strong>
                      <time dateTime={project.lastEditedAt ?? project.updatedAt}>
                        {new Date(project.lastEditedAt ?? project.updatedAt).toLocaleDateString(
                          "zh-CN",
                        )}
                      </time>
                    </span>
                  </Link>
                ))}
          </div>
          {!query.isPending && !query.isError && !projects.length ? (
            <p className={styles.empty}>暂无最近项目</p>
          ) : null}
        </section>
      </div>
    </main>
  );
}
