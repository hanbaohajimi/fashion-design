"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Dialog,
  EmptyState,
  ImagePreview,
  Notice,
  Skeleton,
  UploadInput,
} from "../../../components/ui";
import {
  useUploadFeedback,
  UploadFeedbackPreview,
} from "../../../components/interactions/use-upload-feedback";
import {
  createCollection,
  importDesignAsset,
  listCollections,
} from "../generation/collection-api";
import type { CollectionDetail } from "../generation/collection-types";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import panelStyles from "./canvas-panel.module.css";
import styles from "./workflow-project-panels.module.css";
import {
  completeUpload,
  putOriginal,
  signImageUpload,
  validateImage,
  waitForThumbnail,
} from "../file-upload-api";

export function WorkflowProjectPanels({
  projectId,
  onCollection,
  collectionsOpen,
  onCollectionsOpenChange,
  hideTrigger = false,
  embedded = false,
  initialHeroAssetId,
  initialHeroLabel = "以所选图片建立系列",
  canEdit = true,
}: {
  projectId: string;
  onCollection: (id: string) => void;
  collectionsOpen?: boolean;
  onCollectionsOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
  embedded?: boolean;
  initialHeroAssetId?: string | undefined;
  initialHeroLabel?: string;
  canEdit?: boolean;
}) {
  const [localPanel, setLocalPanel] = useState<"collections" | null>(null);
  const panel =
    collectionsOpen === undefined
      ? localPanel
      : collectionsOpen
        ? "collections"
        : null;
  const setPanel = (value: "collections" | null) => {
    setLocalPanel(value);
    onCollectionsOpenChange?.(value === "collections");
  };
  const [collections, setCollections] = useState<readonly CollectionDetail[]>(
    [],
  );
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const uploadFeedback = useUploadFeedback();
  const load = useCallback(async () => {
    if (panel === "collections") {
      setCollections(await listCollections(projectId));
      setLoaded(true);
    }
  }, [panel, projectId]);
  useEffect(() => {
    if (!panel) return;
    let active = true;
    const refresh = () => {
      if (active)
        void load().catch((cause: unknown) => {
          if (active)
            setError(
              cause instanceof Error ? cause.message : "系列列表读取失败",
            );
        });
    };
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [load, panel]);
  const action = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  const openCollection = (id: string) => {
    onCollection(id);
    if (!embedded) setPanel(null);
  };

  return (
    <>
      {!hideTrigger ? (
        <Button onClick={() => setPanel("collections")}>系列</Button>
      ) : null}
      {panel ? (
        <CollectionPanelSurface
          embedded={embedded}
          label={embedded ? "选择系列" : "系列工作台"}
          returnFocusSelector={
            hideTrigger ? '[data-guide="workspace-functions"]' : undefined
          }
          onClose={() => {
            if (!busy) setPanel(null);
          }}
        >
          <div className={styles.picker}>
            {embedded ? (
              <header className={styles.heading}>
                <h2>选择系列</h2>
              </header>
            ) : null}
            {error ? (
              <Notice
                tone="error"
                action={
                  <Button loading={busy} onClick={() => void action(load)}>
                    重试
                  </Button>
                }
              >
                {error}
              </Notice>
            ) : null}
            {canEdit ? (
              <div className={styles.actions}>
                {initialHeroAssetId ? (
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        const collection =
                          await createCollection(initialHeroAssetId);
                        openCollection(collection.id);
                      })
                    }
                  >
                    {initialHeroLabel}
                  </Button>
                ) : null}
                <UploadInput
                  label="上传主推款"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    void action(async () => {
                      const invalid = validateImage(file);
                      if (invalid) throw new Error(invalid);
                      const upload = uploadFeedback.start(file);
                      try {
                        upload.stage("signing");
                        const signed = await signImageUpload(
                          projectId,
                          file,
                          upload.signal,
                        );
                        upload.stage(
                          signed.upload ? "uploading" : "processing",
                        );
                        const processing = signed.upload
                          ? await putOriginal(signed.upload, file, {
                              signal: upload.signal,
                              onProgress: upload.onProgress,
                            }).then(() => {
                              upload.stage("processing");
                              return completeUpload(
                                signed.file.id,
                                upload.signal,
                              );
                            })
                          : signed.file;
                        const ready = await waitForThumbnail(
                          signed.file.id,
                          processing,
                          60_000,
                          upload.signal,
                        );
                        upload.signal.throwIfAborted();
                        upload.stage("adding");
                        const asset = await importDesignAsset(
                          projectId,
                          ready.id,
                        );
                        const collection = await createCollection(asset.id);
                        upload.done(
                          ready.thumbnail256Url ?? ready.thumbnail1024Url,
                        );
                        openCollection(collection.id);
                      } catch (cause) {
                        upload.fail();
                        if (!upload.signal.aborted) throw cause;
                      }
                    });
                    event.target.value = "";
                  }}
                />
              </div>
            ) : null}
            <UploadFeedbackPreview
              preview={uploadFeedback.preview}
              onCancel={
                uploadFeedback.preview?.stage === "adding"
                  ? undefined
                  : uploadFeedback.cancel
              }
              onClear={uploadFeedback.clear}
            />
            {!loaded && !error ? <Skeleton label="正在读取系列列表" /> : null}
            {collections.length ? (
              <ul className={styles.list}>
                {collections.map((collection) => (
                  <li key={collection.id}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => openCollection(collection.id)}
                    >
                      <span className={styles.thumb}>
                        <ImagePreview
                          src={
                            collection.hero.thumbnailUrl ?? collection.hero.url
                          }
                          alt=""
                          retryable={false}
                          revealOnLoad={false}
                        />
                      </span>
                      <strong>{collection.name}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            ) : loaded && !error ? (
              <EmptyState title="还没有系列">
                {canEdit ? "选择一张主推款图片来创建系列。" : null}
              </EmptyState>
            ) : null}
          </div>
        </CollectionPanelSurface>
      ) : null}
    </>
  );
}

function CollectionPanelSurface({
  embedded,
  children,
  label,
  onClose,
  returnFocusSelector,
}: {
  embedded: boolean;
  children: ReactNode;
  label: string;
  onClose: () => void;
  returnFocusSelector?: string | undefined;
}) {
  return embedded ? (
    <section aria-label={label}>{children}</section>
  ) : (
    <Dialog
      className={panelStyles.picker}
      label={label}
      onClose={onClose}
      returnFocusSelector={returnFocusSelector}
    >
      <div className={panelStyles.frame}>
        <CanvasPanelHeader
          title={label}
          onClose={onClose}
          closeLabel="关闭系列选择"
        />
        <div className={panelStyles.body}>{children}</div>
      </div>
    </Dialog>
  );
}
