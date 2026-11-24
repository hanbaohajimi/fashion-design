"use client";

import { useEffect, useState } from "react";
import type { CanvasCreation, StudioSummary } from "@fashion/shared";
import {
  DraftScopeProvider,
  useDraftScope,
} from "../../../components/drafts/use-persistent-draft";
import { flushWorkspaceDrafts } from "../../../components/drafts/draft-repository";
import {
  Button,
  EmptyState,
  ImagePreview,
  Notice,
  Skeleton,
  UploadInput,
} from "../../../components/ui";
import { SearchField } from "../../../components/SearchField";
import { fetchStudio } from "../../studio/studio-api";
import { studioAssetNames } from "../../studio/studio-object-context";
import { WorkflowDialog } from "./WorkflowDialog";
import { CanvasPanelHeader } from "./CanvasPanelHeader";
import { useDraftSwitchDialog } from "../../../components/drafts/use-draft-switch-dialog";
import { creationCatalog } from "./creation-catalog";
import styles from "./creation-workspace.module.css";
import panel from "./canvas-panel.module.css";
import type { ImageToolEntry } from "./image-tool-entry";
import {
  completeUpload,
  putOriginal,
  signImageUpload,
  validateImage,
  waitForThumbnail,
} from "../file-upload-api";
import { importDesignAsset } from "../generation/collection-api";
import { CollectionWorkbench } from "../../studio/CollectionWorkbench";

/** Domain forms keep their own records and task lifecycles inside the canvas shell. */
export function CanvasModuleWorkspace({
  projectId,
  entryId,
  sourceAssetId,
  canEdit,
  onClose,
  onGraphChange,
  creation,
  onRecord,
  onChooseImage,
}: {
  projectId: string;
  entryId: string;
  sourceAssetId: string | undefined;
  canEdit: boolean;
  onClose: () => void;
  onGraphChange: () => Promise<void>;
  creation?: CanvasCreation | undefined;
  onRecord?:
    | ((resource: NonNullable<CanvasCreation["resource"]>) => Promise<void>)
    | undefined;
  onChooseImage?:
    ((assetId: string, action: ImageToolEntry) => Promise<void>) | undefined;
}) {
  const scope = useDraftScope();
  const [data, setData] = useState<StudioSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingRecord, setPendingRecord] = useState<NonNullable<
    CanvasCreation["resource"]
  > | null>(null);
  const [openingImage, setOpeningImage] = useState(false);
  const [search, setSearch] = useState("");
  const recordChange = useDraftSwitchDialog();
  const entry = creationCatalog.find((item) => item.id === entryId);
  const imageAction = entry?.imageAction;
  const editable = canEdit && Boolean(data?.capabilities.edit);
  const title = entry?.title ?? "创作功能";

  const linkRecord = async (
    resource: NonNullable<CanvasCreation["resource"]>,
  ) => {
    setPendingRecord(resource);
    try {
      await onRecord?.(resource);
      setPendingRecord(null);
      setError(null);
    } catch {
      setError("资料已保存，画布记录尚未关联，请重试关联。");
    }
  };

  const reload = async () => {
    setError(null);
    try {
      setData(await fetchStudio(projectId));
      setError(null);
      await onGraphChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "功能资料载入失败");
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void fetchStudio(projectId, controller.signal)
      .then(setData)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "功能资料载入失败");
      });
    return () => controller.abort();
  }, [projectId]);

  const close = () => {
    if (imageAction) {
      onClose();
      return;
    }
    void flushWorkspaceDrafts()
      .then(onClose)
      .catch(() => setError("当前修改尚未保存，请重试返回画布。"));
  };

  const beforeChange = async () => {
    await flushWorkspaceDrafts();
    return !dirty || recordChange.confirm();
  };

  const openImage = async (
    getAssetId: () => Promise<string>,
    fallback: string,
  ) => {
    if (!imageAction || !editable || openingImage || !onChooseImage) return;
    setOpeningImage(true);
    setError(null);
    try {
      await onChooseImage(await getAssetId(), imageAction);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : fallback);
    } finally {
      setOpeningImage(false);
    }
  };

  const upload = async (file: File) => {
    const invalid = validateImage(file);
    if (invalid) throw new Error(invalid);
    const signed = await signImageUpload(projectId, file);
    const uploaded = signed.upload
      ? await putOriginal(signed.upload, file).then(() =>
          completeUpload(signed.file.id),
        )
      : signed.file;
    await waitForThumbnail(signed.file.id, uploaded);
    return (await importDesignAsset(projectId, signed.file.id)).id;
  };

  const names = data && imageAction ? studioAssetNames(data) : null;
  const images =
    names && data
      ? data.assets.map((asset, index) => ({
          ...asset,
          name: names.get(asset.id) ?? `设计图片 ${index + 1}`,
        }))
      : [];
  const query = search.trim().toLocaleLowerCase();
  const matches = query
    ? images.filter((asset) =>
        `${asset.name} ${asset.id}`.toLocaleLowerCase().includes(query),
      )
    : images;

  return (
    <WorkflowDialog
      label={title}
      onClose={close}
      className={imageAction ? panel.picker : panel.workbench}
      returnFocusSelector='[data-guide="workspace-functions"]'
    >
      <DraftScopeProvider
        scope={
          scope
            ? {
                ...scope,
                editor: `canvas-module:${creation?.id ?? entryId}:${sourceAssetId ?? "independent"}`,
              }
            : null
        }
      >
        <section className={panel.frame} data-canvas-panel={entryId}>
          <CanvasPanelHeader title={title} onClose={close} />
          <div className={panel.body}>
            {error ? (
              <Notice
                tone="error"
                action={
                  pendingRecord || !data ? (
                    <Button
                      onClick={() =>
                        void (pendingRecord
                          ? linkRecord(pendingRecord)
                          : reload())
                      }
                    >
                      {pendingRecord ? "重试关联" : "重新读取"}
                    </Button>
                  ) : null
                }
              >
                {error}
              </Notice>
            ) : null}
            {!data && !error ? (
              <Skeleton label="正在读取功能资料" className={panel.loading} />
            ) : null}
            {data && entry?.module === "collections" ? (
              <CollectionWorkbench
                projectId={projectId}
                data={data}
                canEdit={editable}
                initialCollectionId={
                  creation?.resource?.kind === "collection"
                    ? creation.resource.id
                    : undefined
                }
                sourceAssetId={sourceAssetId}
                onDirty={setDirty}
                beforeChange={beforeChange}
                onSaved={reload}
                onCollection={(id) => {
                  void linkRecord({ kind: "collection", id });
                }}
                onRecord={(id) => linkRecord({ kind: "collection", id })}
              />
            ) : null}
            {data && imageAction ? (
              <section
                aria-label="选择工具输入图片"
                className={styles.pickerContent}
                aria-busy={openingImage}
              >
                <div className={styles.pickerToolbar}>
                  <h3>
                    项目中的图片 <span>{images.length} 项</span>
                  </h3>
                  <UploadInput
                    label="上传图片"
                    accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                    disabled={!editable || openingImage}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (file)
                        void openImage(() => upload(file), "图片导入失败");
                    }}
                  />
                </div>
                {images.length >= 8 ? (
                  <SearchField
                    aria-label="搜索项目图片"
                    placeholder="搜索图片名称或编号"
                    value={search}
                    onChange={(event) => setSearch(event.currentTarget.value)}
                  />
                ) : null}
                {openingImage ? (
                  <p className={styles.pickerStatus} role="status">
                    正在打开图片编辑器…
                  </p>
                ) : null}
                {matches.length ? (
                  <div className={styles.assetPicker}>
                    {matches.map((asset) => (
                      <button
                        key={asset.id}
                        type="button"
                        aria-label={asset.name}
                        disabled={!editable || openingImage}
                        onClick={() =>
                          void openImage(async () => asset.id, "图片打开失败")
                        }
                      >
                        <ImagePreview
                          src={asset.thumbnailUrl ?? asset.url}
                          alt=""
                          retryable={false}
                          revealOnLoad={false}
                        />
                        <span title={asset.name}>{asset.name}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    title={images.length ? "没有匹配的图片" : "项目还没有图片"}
                  />
                )}
              </section>
            ) : null}
          </div>
        </section>
        {recordChange.dialog}
      </DraftScopeProvider>
    </WorkflowDialog>
  );
}
