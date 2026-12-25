"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "../auth/AuthProvider";
import { useGuardedRouter } from "../use-guarded-router";
import { navigateAfterSave } from "../navigation";
import { Button } from "../../components/ui";
import { userFacingError } from "../../components/user-facing-error";
import { useCreateProject } from "./use-projects";
import { isProjectCreationRejected } from "./projects-api";
import {
  homeShortcutHref,
  projectDestinationHref,
  type HomeShortcut,
  type ProjectDestination,
} from "./workspace-tools";
import styles from "./home.module.css";

interface EntryActions {
  create: (destination?: ProjectDestination) => Promise<void>;
  start: (shortcut: HomeShortcut) => Promise<void>;
  creating: boolean;
  pending: CreationIntent | null;
}
const EntryContext = createContext<EntryActions>({
  create: async () => undefined,
  start: async () => undefined,
  creating: false,
  pending: null,
});
export const useProjectEntry = () => useContext(EntryContext);

type CreationIntent = { destination: ProjectDestination } | { shortcut: HomeShortcut };

export function ProjectEntryProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return (
    <ProjectEntrySession
      key={session?.user.id ?? "anonymous"}
      accountId={session?.user.id}
    >
      {children}
    </ProjectEntrySession>
  );
}

function ProjectEntrySession({
  accountId,
  children,
}: {
  accountId: string | undefined;
  children: ReactNode;
}) {
  const router = useGuardedRouter();
  const mutation = useCreateProject();
  const [pending, setPending] = useState<CreationIntent | null>(null);
  const creating = pending !== null;
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  const intent = useRef<CreationIntent>({ destination: "canvas" });
  const requestKeys = useRef(new Map<string, string>());
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const runCreate = async (next: CreationIntent) => {
    if (lock.current || !accountId) return;
    lock.current = true;
    intent.current = next;
    setPending(next);
    setError(null);
    // 此提供者跨页面保留。原入口的回执不能打断用户后来打开的页面。
    const origin = window.location.pathname + window.location.search;
    const isCurrent = () => alive.current && window.location.pathname + window.location.search === origin;
    const target = "shortcut" in next ? `canvas:${next.shortcut}` : next.destination;
    const storageKey = `fashion:quick-project:${accountId}:${target}`;
    const clearKey = () => {
      const key = requestKeys.current.get(storageKey);
      requestKeys.current.delete(storageKey);
      try {
        if (sessionStorage.getItem(storageKey) === key) sessionStorage.removeItem(storageKey);
      } catch {
        /* Storage can become unavailable during the request. */
      }
    };
    try {
      if (!(await navigateAfterSave(() => undefined))) {
        if (isCurrent()) setError("当前修改尚未保存，请处理保存问题后重试。");
        return;
      }
      if (!isCurrent()) return;
      // Keep the original shortcut key so an unfinished creation can retry after a route change.
      let key = requestKeys.current.get(storageKey);
      if (!key) {
        try {
          key = sessionStorage.getItem(storageKey) ?? undefined;
        } catch {
          /* In-memory retries remain available. */
        }
        key ??= crypto.randomUUID();
        requestKeys.current.set(storageKey, key);
        try {
          sessionStorage.setItem(storageKey, key);
        } catch {
          /* The request identity is retained in memory. */
        }
      }
      const project = await mutation.mutateAsync({
        name: "未命名项目",
        idempotencyKey: key,
      });
      if (!isCurrent()) return;
      const href = "shortcut" in next
        ? homeShortcutHref(project.id, next.shortcut)
        : projectDestinationHref(project.id, next.destination);
      if (await router.push(href)) clearKey();
      else if (isCurrent()) setError("项目已创建，请保存当前修改后重试进入。");
    } catch (cause) {
      if (isProjectCreationRejected(cause)) clearKey();
      if (isCurrent())
        setError(userFacingError(cause, "项目创建失败，请重试。"));
    } finally {
      lock.current = false;
      if (alive.current) setPending(null);
    }
  };
  return (
    <EntryContext
      value={{
        create: (destination = "canvas") => runCreate({ destination }),
        start: (shortcut) => runCreate({ shortcut }),
        creating,
        pending,
      }}
    >
      {children}
      {error ? (
        <div className={styles.creationError} role="alert">
          <span>{error}</span>
          <Button
            disabled={creating}
            onClick={() => void runCreate(intent.current)}
          >
            重试创建
          </Button>
          <Button disabled={creating} onClick={() => setError(null)}>
            关闭
          </Button>
        </div>
      ) : null}
    </EntryContext>
  );
}
