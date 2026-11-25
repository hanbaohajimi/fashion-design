"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StudioSummary } from "@fashion/shared";
import { Button, Notice, Skeleton } from "../../components/ui";
import { useDraftSwitchDialog } from "../../components/drafts/use-draft-switch-dialog";
import { DraftScopeProvider } from "../../components/drafts/use-persistent-draft";
import { flushWorkspaceDrafts } from "../../components/drafts/draft-repository";
import { useAuth } from "../auth/AuthProvider";
import { fetchStudio } from "./studio-api";
import { PlanningBoard } from "./PlanningBoard";
import { StudioHeaderContext } from "./StudioPageHeader";
import { StudioAssetNames } from "./studio-object-context";

/** The planning tab uses the same documents and draft identity as the former page. */
export function CollectionPlanning({
  projectId,
  collectionId,
  collectionName,
  canEdit,
  onDirty,
  onSaved,
}: {
  projectId: string;
  collectionId: string;
  collectionName?: string | undefined;
  canEdit: boolean;
  onDirty?: ((dirty: boolean) => void) | undefined;
  onSaved?: (() => Promise<unknown>) | undefined;
}) {
  const { session } = useAuth();
  const [data, setData] = useState<StudioSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const recordChange = useDraftSwitchDialog();
  const scope = useMemo(
    () =>
      session
        ? {
            accountId: session.user.id,
            projectId,
            editor: "studio:planning",
          }
        : null,
    [session, projectId],
  );
  const reload = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await fetchStudio(projectId, controller.signal);
      if (controller.signal.aborted) return false;
      setData(next);
      setError(null);
      return true;
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "款式规划读取失败，请重试。",
        );
      return false;
    }
  }, [projectId]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void reload();
    });
    return () => {
      cancelAnimationFrame(frame);
      request.current?.abort();
    };
  }, [reload]);
  const reportDirty = useCallback(
    (value: boolean) => {
      dirty.current = value;
      onDirty?.(value);
    },
    [onDirty],
  );
  const beforeChange = async () => {
    try {
      await flushWorkspaceDrafts();
    } catch {
      setError("草稿暂未写入本机，请稍后重试切换资料。");
      return false;
    }
    return !dirty.current || recordChange.confirm();
  };
  const editable = canEdit && Boolean(data?.capabilities.edit);
  const summary = useMemo(() => {
    if (!data || !collectionName) return data;
    const current = data.collections.find(item => item.id === collectionId);
    if (current?.name === collectionName) return data;
    const named = { id: collectionId, name: collectionName };
    return { ...data, collections: current
      ? data.collections.map(item => item.id === collectionId ? named : item) : [...data.collections, named] };
  }, [data, collectionId, collectionName]);
  return (
    <>
      {error ? (
        <Notice tone="error" action={<Button onClick={() => void reload()}>重新读取规划</Button>}>
          {error}
        </Notice>
      ) : null}
      {!data && !error ? <Skeleton label="正在读取款式规划" /> : null}
      {summary ? (
        <DraftScopeProvider scope={scope}>
          <StudioHeaderContext
            value={{ readOnly: !editable, embedded: true }}
          >
            <StudioAssetNames data={summary}>
              <PlanningBoard
                key={collectionId}
                projectId={projectId}
                data={summary}
                collectionId={collectionId}
                canEdit={editable}
                onDirty={reportDirty}
                onSaved={async () => { await reload(); await onSaved?.(); }}
                beforeChange={beforeChange}
              />
            </StudioAssetNames>
          </StudioHeaderContext>
        </DraftScopeProvider>
      ) : null}
      {recordChange.dialog}
    </>
  );
}
