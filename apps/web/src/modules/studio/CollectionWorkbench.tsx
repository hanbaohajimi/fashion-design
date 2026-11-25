"use client";

import { useState, useSyncExternalStore } from "react";
import type { StudioSummary } from "@fashion/shared";
import {
  CollectionDrawer,
  type CollectionTab,
} from "../board/generation/CollectionDrawer";
import { WorkflowProjectPanels } from "../board/workflow/WorkflowProjectPanels";
import { flushWorkspaceDrafts } from "../../components/drafts/draft-repository";
import { Button, Notice, Skeleton } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { rememberedSeries, rememberSeries } from "./collection-view-preference";
import { BoardProjectContext } from "../board/board-context";
import type { CollectionDetail } from "../board/generation/collection-types";

/** A single selected series owns its direction, planning and generated looks. */
type WorkbenchProps = {
  projectId: string; data: StudioSummary; canEdit: boolean; active?: boolean;
  initialCollectionId?: string | undefined; initialTab?: CollectionTab; sourceAssetId?: string | undefined;
  onDirty: (dirty: boolean) => void; beforeChange: () => Promise<boolean>;
  onCollection?: ((id: string) => void) | undefined; onRecord?: ((id: string) => void | Promise<void>) | undefined;
  onSaved?: (() => Promise<unknown>) | undefined;
};

const subscribeHydration = () => () => undefined;
export function CollectionWorkbench(props: WorkbenchProps) {
  const accountId = useAuth().session?.user.id;
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  if (!hydrated) return <Skeleton label="正在打开系列工作台" />;
  return <CollectionSession key={JSON.stringify([accountId, props.projectId, props.initialCollectionId, props.sourceAssetId])}
    {...props} accountId={accountId} />;
}

function CollectionSession({
  accountId,
  active = true,
  projectId,
  data,
  canEdit,
  initialCollectionId,
  initialTab = "dna",
  sourceAssetId,
  onDirty,
  beforeChange,
  onCollection,
  onRecord,
  onSaved,
}: WorkbenchProps & { accountId: string | undefined }) {
  const [collectionId, setCollectionId] = useState<string | null>(() => {
    if (initialCollectionId) return initialCollectionId;
    if (sourceAssetId || (canEdit && rememberedSeries(accountId, projectId, "creating"))) return null;
    const planned = data.slots[0]?.currentRevision.payload;
    const plannedId = planned && "collectionId" in planned ? planned.collectionId : undefined;
    const last = rememberedSeries(accountId, projectId, "opened");
    return last ?? (initialTab === "planning" && plannedId && data.collections.some(item => item.id === plannedId) ? plannedId : null)
      ?? data.collections[0]?.id ?? null;
  });
  const [query, setQuery] = useState("");
  const [admission, setAdmission] = useState<CollectionDetail>();
  const [entryHero, setEntryHero] = useState(sourceAssetId);
  const [error, setError] = useState<string | null>(null);
  const switchCollection = async () => {
    try {
      await flushWorkspaceDrafts();
      if (await beforeChange()) {
        setAdmission(undefined);
        setCollectionId(null);
        setError(null);
      }
    } catch {
      setError("当前修改尚未保存，请重试切换系列。");
    }
  };
  return (
    <BoardProjectContext.Provider value={projectId}>
        {error ? (
          <Notice tone="error">
            {error}
            <Button onClick={() => void switchCollection()}>
              重试切换系列
            </Button>
          </Notice>
        ) : null}
        {collectionId ? (
          <CollectionDrawer
            key={collectionId}
            embedded
            active={active}
            initialDetail={admission}
            collectionId={collectionId}
            canEdit={canEdit}
            initialTab={initialTab}
            onDirty={onDirty}
            onPlanningSaved={onSaved}
            onCollectionRenamed={() => { void onSaved?.().catch(() => undefined); }}
            onClose={() => void switchCollection()}
            onRecord={onRecord ? () => onRecord(collectionId) : undefined}
          />
        ) : (
          <WorkflowProjectPanels
            embedded
            hideTrigger
            projectId={projectId}
            canEdit={canEdit}
            accountId={accountId}
            active={active}
            assets={data.assets}
            text={query} onSearch={setQuery}
            initialHeroAssetId={entryHero}
            startCreating={!data.collections.length || Boolean(rememberedSeries(accountId, projectId, "creating"))}
            collectionsOpen
            onCollection={(id, created) => {
              setAdmission(created?.id === id && created.projectId === projectId ? created : undefined);
              setEntryHero(undefined);
              rememberSeries(accountId, projectId, "opened", id);
              setCollectionId(id);
              onCollection?.(id);
            }}
          />
        )}
    </BoardProjectContext.Provider>
  );
}
