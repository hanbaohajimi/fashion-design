"use client";

import { useEffect, useRef, useState } from "react";
import { notifyOperation } from "../../components/operation-notice";
import { userFacingError } from "../../components/user-facing-error";
import { privateRequestSignal } from "../auth/private-fetch";
import { ProjectApiError } from "./projects-api";
import { useDuplicateProject } from "./use-projects";

interface CopyFlight {
  readonly controller: AbortController;
  readonly result: Promise<void>;
}

const knownRejections = new Set([400, 409, 422]);
const emptyActivity: ReadonlySet<string> = new Set();
const copyKey = (accountId: string, projectId: string) =>
  `fashion:project-copy:${JSON.stringify([accountId, projectId])}`;

function readCopyKey(storageKey: string): string | undefined {
  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(saved)) return saved;
  } catch { /* Current-page retries can still use memory. */ }
  return undefined;
}

export function useProjectCopy(accountId: string | undefined, setNotice: (message: string | null) => void) {
  const mutation = useDuplicateProject();
  const flights = useRef(new Map<string, CopyFlight>());
  const keys = useRef(new Map<string, string>());
  const [activity, setActivity] = useState({ accountId, projects: emptyActivity });
  if (activity.accountId !== accountId) setActivity({ accountId, projects: emptyActivity });

  useEffect(() => {
    const operations = flights.current;
    return () => {
      for (const flight of operations.values()) flight.controller.abort();
      operations.clear();
    };
  }, [accountId]);

  const copyProject = (projectId: string): Promise<void> => {
    if (!accountId) return Promise.resolve();
    const storageKey = copyKey(accountId, projectId);
    const previous = flights.current.get(storageKey);
    if (previous) return previous.result;

    const idempotencyKey = keys.current.get(storageKey) ?? readCopyKey(storageKey) ?? crypto.randomUUID();
    keys.current.set(storageKey, idempotencyKey);
    try {
      sessionStorage.setItem(storageKey, idempotencyKey);
    } catch { /* Keep the same key for the lifetime of this page. */ }

    const controller = new AbortController();
    const signal = privateRequestSignal(controller.signal);
    const clearKey = () => {
      keys.current.delete(storageKey);
      try {
        if (sessionStorage.getItem(storageKey) === idempotencyKey) sessionStorage.removeItem(storageKey);
      } catch { /* Storage can become unavailable while the request is in progress. */ }
    };
    setNotice(null);
    setActivity(current => ({
      accountId,
      projects: new Set([...(current.accountId === accountId ? current.projects : []), projectId]),
    }));
    const result = mutation.mutateAsync({ idempotencyKey, projectId, signal })
      .then(() => {
        signal.throwIfAborted();
        clearKey();
        notifyOperation({
          id: `duplicate:${projectId}`,
          title: "已复制当前设计；历史对话和执行记录保留在原项目",
        });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        const message = userFacingError(error, "暂时无法核对复制结果。");
        if (error instanceof ProjectApiError && knownRejections.has(error.status)) {
          clearKey();
          setNotice(message);
        } else {
          setNotice(`${message} 再次选择「创建副本」可核对原请求。`);
        }
      })
      .finally(() => {
        if (flights.current.get(storageKey)?.controller !== controller) return;
        flights.current.delete(storageKey);
        if (controller.signal.aborted) return;
        setActivity(current => {
          if (current.accountId !== accountId) return current;
          const projects = new Set(current.projects);
          projects.delete(projectId);
          return { accountId, projects };
        });
      });
    flights.current.set(storageKey, { controller, result });
    return result;
  };

  return {
    copyProject,
    duplicatingProjectIds: activity.accountId === accountId ? activity.projects : emptyActivity,
  };
}
