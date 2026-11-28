"use client";


import { useEffect, useState } from "react";
import type { StudioSummary } from "@fashion/shared";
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

export function CanvasModuleWorkspace({
  projectId,
  entryId,
  canEdit,
  onClose,
  onGraphChange,
  onChooseImage,
}: {
  projectId: string;
  entryId: string;
  canEdit: boolean;
  onClose: () => void;
  onGraphChange: () => Promise<void>;
  onChooseImage: (assetId: string, action: ImageToolEntry) => Promise<void>;
}) {
  const [data, setData] = useState<StudioSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openingImage, setOpeningImage] = useState(false);
  const [search, setSearch] = useState("");
  const entry = creationCatalog.find((item) => item.id === entryId);
  const imageAction = entry?.imageAction;
  const editable = canEdit && Boolean(data?.capabilities.edit);
  const title = entry?.title ?? "创作功能";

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

  const openImage = async (
    getAssetId: () => Promise<string>,
    fallback: string,
  ) => {
    if (!imageAction || !editable || openingImage) return;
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
      onClose={onClose}
      className={panel.picker}
      returnFocusSelector='[data-guide="workspace-functions"]'
    >
      <section className={panel.frame} data-canvas-panel={entryId}>
        <CanvasPanelHeader title={title} onClose={onClose} />
        <div className={panel.body}>
          {error ? (
            <Notice
              tone="error"
              action={
                !data ? <Button onClick={() => void reload()}>重新读取</Button> : null
              }
            >
              {error}
            </Notice>
          ) : null}
          {!data && !error ? (
            <Skeleton label="正在读取功能资料" className={panel.loading} />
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
                      <span>{asset.name}</span>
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
    </WorkflowDialog>
  );
}
