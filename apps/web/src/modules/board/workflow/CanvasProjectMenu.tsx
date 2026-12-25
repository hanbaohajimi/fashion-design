"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { BrandLockup } from "../../../components/BrandLockup";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeading,
  Field,
  Input,
  Menu,
  Notice,
} from "../../../components/ui";
import { MotionReceipt } from "../../../components/motion/MotionReceipt";
import { useGuardedRouter } from "../../use-guarded-router";
import {
  useDeleteProject,
  useUpdateProject,
} from "../../projects/use-projects";
import { useProjectEntry } from "../../projects/ProjectEntryProvider";
import { validateProjectName } from "../../projects/project-name";
import { navigateAfterSave } from "../../navigation";
import { fetchProject } from "../../projects/projects-api";
import { WorkspaceToolIcon } from "../../projects/WorkspaceToolIcon";
import { useAuth } from "../../auth/AuthProvider";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./workflow-canvas.module.css";

export function CanvasProjectMenu({
  projectId,
  projectName,
  canEdit,
  onRename,
}: {
  projectId: string;
  projectName: string;
  canEdit: boolean;
  onRename: (name: string) => void;
}) {
  const router = useGuardedRouter();
  const entry = useProjectEntry();
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <Menu
        label="项目菜单"
        align="start"
        className={styles.canvasProjectMenu}
        popupClassName={styles.projectCommands}
        trigger={
          <>
            <BrandLockup size={26} showText={false} alt="" className={styles.projectMark} />
            <MotionReceipt receiptKey={`project:${projectId}`}>
              <span>{projectName}</span>
            </MotionReceipt>
            <WorkspaceIcon name="chevron" />
          </>
        }
      >
        <button type="button" onClick={() => void router.push("/")}>
          <WorkspaceToolIcon name="home" size={18} />
          回到主页
        </button>
        <button type="button" onClick={() => void router.push("/projects")}>
          <WorkspaceToolIcon name="projects" size={18} />
          全部项目
        </button>
        <hr />
        <button
          type="button"
          disabled={entry.creating}
          onClick={() => void entry.create()}
        >
          <WorkspaceToolIcon name="plus" size={18} />
          {entry.creating ? "正在创建…" : "创建新项目"}
        </button>
        <button
          type="button"
          disabled={!canEdit || entry.creating}
          onClick={() => setRenaming(true)}
        >
          <WorkspaceIcon name="annotate" />
          重命名项目
        </button>
        <button
          type="button"
          className={styles.deleteCommand}
          disabled={!canEdit || entry.creating}
          onClick={() => setDeleting(true)}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h18m-12 0V3h6v3M5 6l1 14h12l1-14m-9 4v6m4-6v6" />
          </svg>
          删除项目
        </button>
      </Menu>
      {renaming ? (
        <RenameProjectDialog
          projectId={projectId}
          projectName={projectName}
          onRename={onRename}
          onClose={() => setRenaming(false)}
        />
      ) : null}
      {deleting ? (
        <DeleteProjectDialog
          projectId={projectId}
          projectName={projectName}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </>
  );
}

function DeleteProjectDialog({
  projectId,
  projectName,
  onClose,
}: {
  projectId: string;
  projectName: string;
  onClose: () => void;
}) {
  const { session } = useAuth();
  const router = useRouter();
  const mutation = useDeleteProject();
  const permission = useQuery({
    queryKey: ["project-delete-permission", session?.user.id, projectId],
    queryFn: ({ signal }) => fetchProject(projectId, signal),
    enabled: Boolean(session),
    retry: false,
    staleTime: 0,
  });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const canDelete = permission.isSuccess && !permission.isFetching;
  return (
    <Dialog
      label="删除项目"
      className={styles.projectNameDialog}
      busy={pending}
      onClose={() => {
        if (!lock.current) onClose();
      }}
      returnFocusSelector="[data-canvas-chrome] summary"
    >
      <DialogHeading
        title={"删除「" + projectName + "」？"}
        description="项目及其设计资料将从工作区移除，此操作无法撤销。"
        onClose={onClose}
        busy={pending}
      />
      {(permission.isPending || !canDelete || error) && (
        <DialogBody>
          {permission.isPending || permission.isFetching ? (
            <p role="status">正在确认项目权限…</p>
          ) : permission.isError ? (
            <Notice tone="error">
              无法确认删除权限。
              <Button onClick={() => void permission.refetch()}>
                重新读取
              </Button>
            </Notice>
          ) : null}
          {error ? <Notice tone="error">{error}</Notice> : null}
        </DialogBody>
      )}
      <DialogFooter>
        <Button data-autofocus disabled={pending} onClick={onClose}>
          保留项目
        </Button>
        <Button
          variant="danger"
          disabled={!canDelete || pending}
          loading={pending}
          onClick={() => {
            if (lock.current || !canDelete) return;
            lock.current = true;
            setPending(true);
            setError(null);
            void (async () => {
              try {
                if (!(await navigateAfterSave(() => undefined)))
                  throw new Error("画布尚未保存，请处理保存问题后重试删除。");
                await mutation.mutateAsync(projectId);
                // Saving happened before deletion; do not save the removed project again.
                router.replace("/");
              } catch (cause) {
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "删除项目失败，请重试。",
                );
                lock.current = false;
                setPending(false);
              }
            })();
          }}
        >
          确认删除
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function RenameProjectDialog({
  projectId,
  projectName,
  onRename,
  onClose,
}: {
  projectId: string;
  projectName: string;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const mutation = useUpdateProject();
  const [name, setName] = useState(projectName);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  return (
    <Dialog
      label="重命名项目"
      className={styles.projectNameDialog}
      busy={mutation.isPending}
      onClose={() => {
        if (!lock.current) onClose();
      }}
      returnFocusSelector='summary[aria-label="项目菜单"]'
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (lock.current) return;
          const problem = validateProjectName(name);
          if (problem) {
            setError(problem);
            return;
          }
          lock.current = true;
          setError(null);
          void mutation
            .mutateAsync({ id: projectId, input: { name: name.trim() } })
            .then((project) => {
              onRename(project.name);
              onClose();
            })
            .catch((cause) =>
              setError(
                cause instanceof Error ? cause.message : "重命名失败，请重试。",
              ),
            )
            .finally(() => {
              lock.current = false;
            });
        }}
      >
        <DialogHeading
          title="重命名项目"
          onClose={onClose}
          busy={mutation.isPending}
        />
        <DialogBody>
          <Field label="项目名称">
            <Input
              id="canvas-project-name"
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              autoFocus
              disabled={mutation.isPending}
            />
          </Field>
          {error ? <Notice tone="error">{error}</Notice> : null}
        </DialogBody>
        <DialogFooter>
          <Button disabled={mutation.isPending} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={mutation.isPending}
            disabled={mutation.isPending}
          >
            保存名称
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
