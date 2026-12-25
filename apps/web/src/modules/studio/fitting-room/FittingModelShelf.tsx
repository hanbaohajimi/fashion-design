"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import type { FittingBoundModel, FittingModelBind, FittingModelPreview } from "@fashion/shared";
import { useRef } from "react";
import { Button, ImagePreview, Notice, Skeleton } from "../../../components/ui";
import { userFacingError } from "../../../components/user-facing-error";
import { FittingIcon } from "./FittingIcon";
import { fittingRoomApi } from "./fitting-room-api";
import styles from "./fitting-room.module.css";

export function FittingModelShelf({
  accountId, defaultModel, presetModels = [], model, canEdit, busy, onPick, onChooseImage, onUpload, onSave, onArchive,
}: {
  accountId: string; defaultModel: FittingBoundModel; model: FittingBoundModel;
  presetModels?: FittingModelPreview[];
  canEdit: boolean; busy: string | null; onPick: (model: FittingModelBind["model"]) => void;
  onChooseImage: () => void; onUpload: (file: File) => void; onSave: () => void; onArchive: (id: string) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const models = useInfiniteQuery({
    queryKey: ["fitting-models", accountId],
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) => fittingRoomApi.models(signal, pageParam || undefined),
    getNextPageParam: (page, _pages, _last, cursors) =>
      page.nextCursor && !cursors.includes(page.nextCursor) ? page.nextCursor : undefined,
  });
  const entries = models.data?.pages.flatMap(page => page.items) ?? [];
  const builtIn: (FittingModelPreview & { selection: FittingModelBind["model"] })[] = [
    { ...defaultModel, selection: { kind: "default" } },
    ...presetModels.map(entry => ({
      ...entry,
      selection: { kind: "preset" as const, id: entry.id },
    })),
  ];
  return <div className={styles.modelPanel}>
    <div className={styles.railLine}>
      <span>当前模特</span><strong>{model.name}</strong>
    </div>
    <div className={styles.secondaryActions}>
      <Button disabled={!canEdit || Boolean(busy)} onClick={onChooseImage}>
        <FittingIcon name="photo" size={16} />从当前项目选图
      </Button>
      <Button disabled={!canEdit || Boolean(busy)} loading={busy === "upload"} onClick={() => file.current?.click()}>
        <FittingIcon name="upload" size={16} />上传模特图
      </Button>
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" aria-label="上传模特图文件" hidden
        onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) onUpload(selected);
        }} />
    </div>
    {model.source && canEdit ? <Button variant="ghost" loading={busy === "save-model"} disabled={Boolean(busy)}
      onClick={onSave}>存入我的模特</Button> : null}
    <h3>系统内置</h3>
    <div className={styles.modelGrid}>
      {builtIn.map(entry => <button key={entry.id} type="button" className={styles.tile}
        aria-pressed={entry.id === (model.presetModelId ?? model.id)} disabled={!canEdit || Boolean(busy)}
        onClick={() => onPick(entry.selection)}>
        <div className={styles.tileImage}><ImagePreview src={entry.thumbnailUrl} alt="" retryable={false} revealOnLoad={false} /></div>
        <span>{entry.name}</span>
      </button>)}
    </div>
    <h3>我的模特</h3>
    {models.isPending ? <Skeleton label="正在读取我的模特" /> : null}
    {models.isSuccess && entries.length === 0 ? <p className={styles.emptyModelList}>暂无已保存的模特</p> : null}
    <div className={styles.modelGrid}>
      {entries.map(entry => <div className={styles.modelTile} key={entry.id}>
        <button type="button" className={styles.tile} aria-pressed={entry.id === model.accountModelId}
          disabled={!canEdit || Boolean(busy)} onClick={() => onPick({ kind: "account", id: entry.id })}>
          <div className={styles.tileImage}><ImagePreview src={entry.thumbnailUrl} alt="" retryable={false} revealOnLoad={false} /></div>
          <span>{entry.name}</span>
        </button>
        {canEdit ? <button type="button" className={styles.archiveModel} aria-label={"归档模特 " + entry.name}
          disabled={Boolean(busy)} onClick={() => onArchive(entry.id)}>归档</button> : null}
      </div>)}
    </div>
    {models.isError ? <Notice tone="error" action={<Button disabled={models.isFetching} onClick={() => {
      if (models.isFetchNextPageError) void models.fetchNextPage({ cancelRefetch: false });
      else void models.refetch();
    }}>重试</Button>}>{userFacingError(models.error, "我的模特暂未加载。")}</Notice> : null}
    {models.hasNextPage && !models.isFetchNextPageError ? <Button loading={models.isFetchingNextPage}
      onClick={() => void models.fetchNextPage({ cancelRefetch: false })}>加载更多模特</Button> : null}
  </div>;
}
