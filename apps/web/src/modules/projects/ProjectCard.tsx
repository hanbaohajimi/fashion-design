"use client";

import Link from "next/link";
import { Button, ImagePreview, Menu } from "../../components/ui";
import { userFacingError } from "../../components/user-facing-error";
import { useLayoutEffect, useRef, useState } from "react";

import type { Project } from "./project-types";
import styles from "./projects.module.css";
import motion from "./project-motion.module.css";
import { useProjectNameValidation } from "./project-name";
import { ProjectEditedTime } from "./ProjectEditedTime";
import { ProjectPlaceholder } from "./ProjectPlaceholder";

interface ProjectCardProps {
  readonly duplicating: boolean;
  readonly index: number;
  readonly highlight?: string;
  readonly onArchive: (project: Project) => Promise<void>;
  readonly onDelete: (project: Project) => Promise<void>;
  readonly onDuplicate: (project: Project) => Promise<void>;
  readonly onRename: (project: Project, name: string) => Promise<void>;
  readonly onRestore: (project: Project) => Promise<void>;
  readonly project: Project;
}

function projectTitle(name: string, search: string) {
  if (!search) return name;
  const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return name.split(new RegExp(`(${escaped})`, "iu")).map((part, index) =>
    index % 2 ? <mark key={index}>{part}</mark> : part,
  );
}

function getStyleLabel(style?: string): string {
  const labels: Record<string, string> = {
    minimalist: "极简",
    "avant-garde": "先锋",
    streetwear: "街头",
    couture: "高定",
    casual: "休闲",
    formal: "正装",
    sportswear: "运动",
  };
  return style ? labels[style] || style : "";
}

function getMaterialLabel(material?: string): string {
  const labels: Record<string, string> = {
    knit: "针织",
    woven: "梭织",
    leather: "皮革",
    technical: "科技",
    hybrid: "混合",
  };
  return material ? labels[material] || material : "";
}

export function ProjectCard({
  duplicating,
  highlight = "",
  onArchive,
  onDelete,
  onDuplicate,
  onRename,
  onRestore,
  project,
}: ProjectCardProps) {
  const [renaming, setRenaming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [name, setName] = useState(project.name);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renamePending, setRenamePending] = useState(false);
  const renameFlight = useRef(false);
  const renameInput = useRef<HTMLInputElement>(null);
  const menuTrigger = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  const validation = useProjectNameValidation(name, renaming);
  const contentSummary = [
    project.canvasObjectCount ? `${project.canvasObjectCount} 个画布对象` :
      project.creationCount ? `${project.creationCount} 项创作记录` : "",
    project.assetCount ? `${project.assetCount} 张设计图` : "",
  ].filter(Boolean).join("，");
  useLayoutEffect(() => {
    if (!renaming && !confirmingDelete && restoreFocus.current) {
      restoreFocus.current = false;
      menuTrigger.current?.focus();
    }
  }, [renaming, confirmingDelete]);
  const finishRename = () => {
    restoreFocus.current = document.activeElement === document.body ||
      Boolean(renameInput.current?.form?.contains(document.activeElement));
    setRenaming(false);
  };
  const cancelRename = () => {
    if (renameFlight.current) return;
    setName(project.name);
    setRenameError(null);
    validation.reset();
    finishRename();
  };
  const cancelDelete = () => {
    if (deletePending) return;
    restoreFocus.current = true;
    setConfirmingDelete(false);
  };

  const submitRename = async (): Promise<void> => {
    if (renameFlight.current) return;
    const trimmed = name.trim();

    if (trimmed === project.name) {
      setRenameError(null);
      finishRename();
      return;
    }
    if (!validation.validate(renameInput.current)) return;
    setRenameError(null);
    renameFlight.current = true;
    setRenamePending(true);
    try {
      await onRename(project, trimmed);
      setName(trimmed);
      finishRename();
    } catch (error) {
      setRenameError(userFacingError(error, "重命名失败，请重试"));
    } finally {
      renameFlight.current = false;
      setRenamePending(false);
    }
  };

  const runDelete = async (): Promise<void> => {
    if (deletePending) {
      return;
    }

    setDeletePending(true);
    setDeleteError(null);

    try {
      await onDelete(project);
      setConfirmingDelete(false);
    } catch (error) {
      setDeleteError(userFacingError(error, "删除项目失败，请重试"));
    } finally {
      setDeletePending(false);
    }
  };

  return (
    <article
      data-project-card
      data-project-id={project.id}
      className={`${styles.projectCard} ${
        project.optimistic ? styles.optimisticCard : ""
      }`}
    >
      <div className={styles.projectCover} data-empty={!project.coverUrl || undefined}>
        {project.coverUrl ? <ImagePreview src={project.coverUrl} alt={`${project.name} 封面`} retryable={false} />
          : <ProjectPlaceholder variant={project.archived ? "archive" : "project"} />}
      </div>

      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          {renaming ? (
            <form
              noValidate
              className={styles.renameForm}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  cancelRename();
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void submitRename();
              }}
            >
              <label className={styles.srOnly} htmlFor={`rename-${project.id}`}>
                项目名称
              </label>
              <input
                aria-describedby={
                  renameError || validation.error ? `rename-error-${project.id}` : undefined
                }
                aria-invalid={Boolean(validation.error)}
                autoFocus
                ref={renameInput}
                readOnly={renamePending}
                id={`rename-${project.id}`}
                maxLength={80}
                minLength={3}
                onBlur={validation.onBlur}
                onCompositionStart={validation.onCompositionStart}
                onCompositionEnd={validation.onCompositionEnd}
                onChange={(event) => { setName(event.target.value); setRenameError(null); }}
                value={name}
              />
              <Button size="small" variant="primary" loading={renamePending} type="submit">保存</Button>
              <Button
                size="small"
                variant="ghost"
                disabled={renamePending}
                onClick={cancelRename}
                type="button"
              >
                取消
              </Button>
              <small className={motion.fieldFeedback} id={`rename-error-${project.id}`} role={renameError || validation.error ? "alert" : undefined}>
                {renameError ?? validation.error}
              </small>
            </form>
          ) : (
            <h2>
              {project.optimistic || confirmingDelete ? project.name : (
                <Link
                  className={styles.projectOpen}
                  href={`/${encodeURIComponent(project.id)}`}
                  aria-label={`打开项目 ${project.name}`}
                  aria-describedby={`project-meta-${project.id}`}
                  title={project.name}
                >
                  {projectTitle(project.name, highlight)}
                </Link>
              )}
            </h2>
          )}

          {!project.optimistic && !renaming ? (
            <Menu disabled={confirmingDelete} triggerRef={menuTrigger} className={styles.cardMenu} label={`${project.name} 项目操作`} tooltip trigger={
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
                <circle cx="4" cy="10" r="1.5" />
                <circle cx="10" cy="10" r="1.5" />
                <circle cx="16" cy="10" r="1.5" />
              </svg>
            }>
                <button
                  onClick={() => {
                    setName(project.name);
                    setRenameError(null);
                    setRenaming(true);
                  }}
                  type="button"
                >
                  重命名
                </button>
                <button
                  aria-busy={duplicating}
                  aria-describedby={`duplicate-runway-note-${project.id}`}
                  disabled={duplicating}
                  onClick={() => {
                    void onDuplicate(project);
                  }}
                  type="button"
                >
                  {duplicating ? "复制中…" : "创建副本"}
                </button>
                <small id={`duplicate-runway-note-${project.id}`} className={styles.duplicateNote}>
                  服装秀作品、执行历史及活动任务保留在原项目。
                </small>
                <button
                  onClick={() => {
                    void (project.archived
                      ? onRestore(project)
                      : onArchive(project));
                  }}
                  type="button"
                >
                  {project.archived ? "恢复项目" : "归档"}
                </button>
                <button
                  className={styles.deleteAction}
                  onClick={() => {
                    setDeleteError(null);
                    setConfirmingDelete(true);
                  }}
                  type="button"
                >
                  删除
                </button>
            </Menu>
          ) : null}
        </div>

        {project.metadata &&
        (project.metadata.season ||
          project.metadata.style ||
          project.metadata.materialType ||
          (project.metadata.fabricCount ?? 0) > 0) ? (
          <div className={styles.cardTags}>
            {project.metadata.season && (
              <span className={`${styles.tag} ${styles.tagSeason}`}>
                {project.metadata.season}
              </span>
            )}
            {project.metadata.style && (
              <span className={`${styles.tag} ${styles.tagStyle}`}>
                {getStyleLabel(project.metadata.style)}
              </span>
            )}
            {project.metadata.materialType && (
              <span className={`${styles.tag} ${styles.tagMaterial}`}>
                {getMaterialLabel(project.metadata.materialType)}
              </span>
            )}
            {(project.metadata.fabricCount ?? 0) > 0 && (
                <span className={`${styles.tag} ${styles.tagMaterial}`}>
                  {project.metadata.fabricCount} 款面料
                </span>
              )}
          </div>
        ) : null}

        <div className={styles.cardMeta} id={`project-meta-${project.id}`}>
          <ProjectEditedTime project={project} />
          {project.optimistic || duplicating ? (
            <span className={styles.cardProgress} role="status">{duplicating ? "正在创建副本…" : "正在保存"}</span>
          ) : contentSummary ? (
            <span className={styles.cardSummary} title={contentSummary}>{contentSummary}</span>
          ) : null}
        </div>

        {confirmingDelete ? (
          <div
            className={styles.confirmPanel}
            role="group"
            aria-labelledby={`confirm-delete-${project.id}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                cancelDelete();
              }
            }}
          >
            <p id={`confirm-delete-${project.id}`}>
              {contentSummary
                ? `“${project.name}”含 ${contentSummary}。删除项目及其设计资料后无法找回。`
                : `确认删除“${project.name}”及其画布和创作记录？删除后无法找回。`}
            </p>
            {deleteError ? <small role="alert">{deleteError}</small> : null}
            <div className={styles.confirmActions}>
              <button
                autoFocus
                disabled={deletePending}
                onClick={cancelDelete}
                type="button"
              >
                保留
              </button>
              <button
                aria-busy={deletePending}
                data-confirm="true"
                disabled={deletePending}
                onClick={() => void runDelete()}
                type="button"
              >
                {deletePending ? "正在删除…" : "确认删除"}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}
