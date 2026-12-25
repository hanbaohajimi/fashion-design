"use client";
import type { DragEvent as ReactDragEvent } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { Button, Dialog, DialogHeading, ImagePreview } from "../../components/ui";
import { PicturePreview } from "../../components/interactions/picture-preview";
import { TooltipButton } from "../../components/WarmTooltip";
import { FABRIC_DRAG_MIME, fabricToDragPayload } from "../board/fabric-drag";
import {
  createFabric,
  deleteFabric,
  parseFabricTags,
  type FabricUploadInput,
  updateFabric,
  validateFabricUpload,
} from "./fabric-api";
import type { Fabric } from "./fabric-types";
import { canManageFabric } from "./fabric-filters";
import { FabricFlipCard } from "./FabricFlipCard";
import { FabricToolIcon } from "./FabricToolIcon";
import compareStyles from "./fabric-comparison.module.css";
import styles from "./fabrics.module.css";
import { useCoutureMotion } from "../../components/motion/use-couture-motion";
import {
  createFabricDetailsDraft,
  parseFabricDetailsDraft,
  type FabricDetailsDraft,
  FabricDetailsEditor,
  FabricDetailsSummary,
} from "./FabricDetailsEditor";

const FABRIC_IMAGE_ACCEPT =
  "image/jpeg,image/png,image/webp,image/heic,image/heif";

interface FabricUploadPanelProps {
  readonly compact?: boolean;
  readonly onUploaded: (fabric: Fabric) => void;
}

export function FabricUploadPanel({
  compact = false,
  onUploaded,
}: FabricUploadPanelProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const restoreUploadFocus = useRef(false);
  const play = useCoutureMotion();
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [tagText, setTagText] = useState("");
  const [detailsDraft, setDetailsDraft] = useState(createFabricDetailsDraft);
  const [previewFailed, setPreviewFailed] = useState(false);
  const tagHelp = useId();
  const tags = parseFabricTags(tagText);
  const tagTooLong = tags.some(tag => tag.length > 30);
  // Allocate the blob only for a mounted preview, including Strict Mode remounts.
  const attachPreview = useCallback((image: HTMLImageElement | null) => {
    if (!image || !file) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const reset = (): void => {
    setError(null);
    setFile(null);
    setTagText("");
    setDetailsDraft(createFabricDetailsDraft());
    if (fileInput.current) fileInput.current.value = "";
  };

  const chooseFile = useCallback(
    (nextFile: File | undefined): void => {
      if (!nextFile || submitting) return;
      setSuccess(null);
      const nextError = validateFabricUpload({
        file: nextFile,
        tags: ["待填写"],
      });
      if (nextError) {
        setError(nextError);
        return;
      }
      setError(null);
      setPreviewFailed(false);
      setFile(nextFile);
    },
    [submitting],
  );

  useEffect(() => {
    const belongsToPanel = (event: DragEvent): boolean => {
      const node = panel.current;
      return Boolean(node && event.composedPath().includes(node));
    };
    const onWindowDragOver = (event: DragEvent): void => {
      if (!belongsToPanel(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onWindowDrop = (event: DragEvent): void => {
      if (!belongsToPanel(event)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setDragging(false);
      chooseFile(event.dataTransfer?.files[0]);
    };

    window.addEventListener("dragover", onWindowDragOver, true);
    window.addEventListener("drop", onWindowDrop, true);
    return () => {
      window.removeEventListener("dragover", onWindowDragOver, true);
      window.removeEventListener("drop", onWindowDrop, true);
    };
  }, [chooseFile]);

  const submit = async (): Promise<void> => {
    if (submitting) return;
    const parsed = parseFabricDetailsDraft(detailsDraft);
    if (!parsed.success) {
      setError(parsed.error);
      return;
    }
    const input: FabricUploadInput = {
      file,
      details: parsed.details,
      tags,
    };
    const validationError = validateFabricUpload(input);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const created = await createFabric(input);
      setSuccess("面料已加入面料库");
      reset();
      onUploaded(created);
      play("material", {
        anchor: panel.current,
        eventKey: `fabric-upload:${created.id}`,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "面料上传失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="上传面料"
      className={styles.fabricUploadPanel}
      data-compact={compact}
      data-dragging={dragging}
      data-has-file={Boolean(file)}
      data-native-file-drop-owner="fabric-library"
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        setDragging(false);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        chooseFile(event.dataTransfer.files[0]);
      }}
      ref={panel}
    >
      <input
        accept={FABRIC_IMAGE_ACCEPT}
        disabled={submitting}
        aria-label="选择面料图片"
        hidden
        onChange={(event) => {
          chooseFile(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
        ref={fileInput}
        type="file"
      />

      {!file ? (
        <button
          className={styles.fabricUploadTrigger}
          ref={button => {
            if (button && restoreUploadFocus.current) {
              restoreUploadFocus.current = false;
              button.focus();
            }
          }}
          onClick={() => fileInput.current?.click()}
          type="button"
        >
          <strong>
            <span aria-hidden="true">＋</span>
            添加面料
          </strong>
          <span>{dragging ? "松开以选择图片" : "选择图片或拖放到这里"}</span>
          {!compact && <span>JPG、PNG、WebP、HEIC 或 HEIF，最大 50 MB</span>}
        </button>
      ) : (
        <form
          className={styles.fabricUploadForm}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className={styles.fabricUploadPreview}>
            {previewFailed ? (
              <span className={styles.uploadFallback} role="status">
                <strong>{file.name}</strong>
                当前浏览器无法预览，可更换图片或继续上传。
              </span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img alt="待上传面料预览" ref={attachPreview} decoding="async" onError={() => setPreviewFailed(true)} />
            )}
            <button
              disabled={submitting}
              onClick={() => fileInput.current?.click()}
              type="button"
            >
              更换图片
            </button>
          </div>
          <div className={styles.fabricUploadFields}>
            <label>
              <span>标签</span>
              <input
                autoFocus
                aria-describedby={tagHelp}
                aria-invalid={tagTooLong || tags.length > 12 || undefined}
                disabled={submitting}
                onChange={(event) => setTagText(event.currentTarget.value)}
                placeholder="例如：轻薄、垂坠、夏季（逗号分隔）"
                required
                value={tagText}
              />
            </label>
            <p className={styles.tagHelp} id={tagHelp}>
              <span data-limit-exceeded={tagTooLong}>最多 12 个标签，每个不超过 30 个字。</span>
              <span data-limit-exceeded={tags.length > 12}>{tags.length} / 12</span>
            </p>
            <FabricDetailsEditor
              value={detailsDraft}
              onChange={setDetailsDraft}
              disabled={submitting}
            />
          </div>
          <div className={styles.fabricUploadActions}>
            <Button disabled={submitting} onClick={() => {
              restoreUploadFocus.current = true;
              reset();
            }} type="button">
              取消
            </Button>
            <Button variant="primary" disabled={submitting} type="submit">
              {submitting ? "正在上传…" : "保存到面料库"}
            </Button>
          </div>
        </form>
      )}

      {error ? (
        <p className={styles.fabricUploadError} role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className={styles.fabricUploadSuccess} role="status">
          {success}
        </p>
      ) : null}
    </section>
  );
}

function FabricArchiveImage({ fabric, label }: { fabric: Fabric; label: string }) {
  const [ready, setReady] = useState(false);
  const [preview, setPreview] = useState<{ origin: HTMLElement; keyboard: boolean } | null>(null);
  return (
    <>
      <div className={styles.fabricDialogImage}>
        <ImagePreview alt={label} src={fabric.mainImageUrl} onReady={() => setReady(true)} />
        {ready && (
          <TooltipButton type="button" className={styles.archiveZoom}
            aria-label={`放大查看：${label}`} title="放大查看面料纹理"
            onClick={event => setPreview({
              origin: event.currentTarget.parentElement ?? event.currentTarget,
              keyboard: event.detail === 0,
            })}>
            <span>
              <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none"
                stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4M6 8.5h5M8.5 6v5" />
              </svg>
            </span>
          </TooltipButton>
        )}
      </div>
      {preview && <PicturePreview pictures={[{ id: fabric.id, name: label, src: fabric.mainImageUrl }]}
        sourceElement={preview.origin} keyboardOpened={preview.keyboard} onClose={() => setPreview(null)} />}
    </>
  );
}

interface FabricCardProps {
  readonly adding?: boolean;
  readonly addDisabled?: boolean;
  readonly compact?: boolean;
  readonly flipped?: boolean | undefined;
  readonly onFlipChange?: ((flipped: boolean) => void) | undefined;
  readonly fabric: Fabric;
  readonly onAdd?: ((fabric: Fabric) => void) | undefined;
  readonly onChanged?: ((id: string, updated: Fabric | null) => void) | undefined;
  readonly onCompare?: ((fabric: Fabric) => void) | undefined;
  readonly compared?: boolean;
  readonly compareFull?: boolean;
}

export function FabricCard({
  adding = false,
  addDisabled = false,
  compact = false,
  flipped,
  onFlipChange,
  fabric: sourceFabric,
  onAdd,
  onChanged,
  onCompare,
  compared = false,
  compareFull = false,
}: FabricCardProps) {
  const [updatedFabric, setUpdatedFabric] = useState<Fabric | null>(null);
  const fabric =
    updatedFabric &&
    updatedFabric.id === sourceFabric.id &&
    new Date(updatedFabric.updatedAt) >= new Date(sourceFabric.updatedAt)
      ? updatedFabric
      : sourceFabric;
  const [dialogPhase, setDialogPhase] = useState<"closed" | "open" | "closing">("closed");
  const [saving, setSaving] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editTagText, setEditTagText] = useState("");
  const [editDetails, setEditDetails] = useState<FabricDetailsDraft | null>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const restoreEditFocus = useRef(false);
  useEffect(() => {
    if (!editDetails && restoreEditFocus.current && !saving) {
      restoreEditFocus.current = false;
      editTrigger.current?.focus({ preventScroll: true });
    }
  }, [editDetails, saving]);
  const label = fabric.details?.name || fabric.tags.join("、") || "面料";
  const manageable = canManageFabric(fabric);
  const scopeLabel = fabric.scope === "preset" ? "系统内置" : "用户上传";

  const openManager = (): void => {
    setActionError(null);
    setDeleteConfirm(false);
    setDialogPhase("open");
  };

  const closeManager = (): void => {
    if (!saving) setDialogPhase("closing");
  };

  const beginDrag = (event: ReactDragEvent<HTMLElement>): void => {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(
      FABRIC_DRAG_MIME,
      JSON.stringify(fabricToDragPayload(fabric)),
    );
    event.dataTransfer.setData("text/plain", label);
  };

  const saveTags = async (): Promise<void> => {
    if (saving || !editDetails) return;
    const tags = parseFabricTags(editTagText);
    if (tags.length === 0) {
      setActionError("请至少添加一个标签");
      return;
    }
    if (tags.length > 12 || tags.some((tag) => tag.length > 30)) {
      setActionError("最多 12 个标签，每个不超过 30 个字");
      return;
    }

    const parsed = parseFabricDetailsDraft(editDetails);
    if (!parsed.success) {
      setActionError(parsed.error);
      return;
    }
    setActionError(null);
    setSaving(true);
    try {
      const updated = await updateFabric(fabric.id, {
        tags,
        details: parsed.details,
      });
      setUpdatedFabric(updated);
      restoreEditFocus.current = true;
      setEditDetails(null);
      onChanged?.(fabric.id, updated);
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : "面料档案保存失败",
      );
    } finally {
      setSaving(false);
    }
  };

  const removeFabric = async (): Promise<void> => {
    setActionError(null);
    setSaving(true);
    try {
      await deleteFabric(fabric.id);
      setDialogPhase("closing");
      onChanged?.(fabric.id, null);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "面料删除失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <article
      aria-label={compact ? `${label}，拖拽到白板` : `${label}，面料卡片`}
      className={compact ? styles.fabricCard : styles.libraryFabricCard}
      data-compact={compact}
      data-compared={onCompare ? compared : undefined}
      draggable={compact}
      onDragStart={compact ? beginDrag : undefined}
    >
      {compact ? (
        <>
          <div className={styles.cardVisual} data-guide="fabrics-preview">
            <ImagePreview
              alt={label}
              src={fabric.mainImageUrl}
              fit="cover"
              retryable={false}
              draggable={false}
            />
            <span className={styles.dragHint}>拖至白板</span>
            <button
              aria-label={`${manageable ? "管理" : "查看"}面料：${label}`}
              className={styles.fabricManageButton}
              onClick={openManager}
              type="button"
            >
              {manageable ? "管理" : "详情"}
            </button>
          </div>
          <div className={styles.cardBody}>
            <h3>{fabric.details?.name || "未命名面料"}</h3>
            <p className={styles.cardSpec}>
              {[
                fabric.details?.code,
                fabric.details?.weightGsm
                  ? `${fabric.details.weightGsm} g/m²`
                  : null,
              ]
                .filter(Boolean)
                .join(" ") || "规格未填写"}
            </p>
            <div className={styles.fabricTags}>
              <span className={styles.categoryPill} data-scope={fabric.scope}>
                {scopeLabel}
              </span>
              <p aria-label={`面料标签：${label}`} title={label}>
                {fabric.tags.map((tag) => `#${tag}`).join("  ")}
              </p>
            </div>
            {onAdd ? (
              <div className={styles.fabricCardActions}>
                <button
                  data-guide={
                    !addDisabled && !adding ? "fabrics-add" : undefined
                  }
                  disabled={addDisabled}
                  aria-busy={adding}
                  onClick={() => onAdd(fabric)}
                  type="button"
                >
                  {adding ? "正在加入…" : "加入当前项目"}
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <FabricFlipCard
          fabric={fabric}
          label={label}
          flipped={flipped}
          onFlipChange={onFlipChange}
          onOpenDetails={openManager}
          onAdd={onAdd}
          adding={adding}
          addDisabled={addDisabled}
        />
      )}

      {onCompare && <button type="button" className={compareStyles.pick} aria-label={`对比选项：${label}`}
        aria-pressed={compared} disabled={compareFull && !compared}
        onClick={() => onCompare(fabric)}>
        <span className={compareStyles.check} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path d="m3 8 3.5 3.5L13 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <span className={compareStyles.pickLabel}>{label}</span>
      </button>}
      {dialogPhase !== "closed" ? (
        <Dialog
          open={dialogPhase === "open"}
          busy={saving}
          label={manageable ? "管理或删除面料" : "面料档案"}
          className={styles.fabricDialog}
          onClose={closeManager}
          onAfterClose={() => {
            setEditDetails(null);
            setDialogPhase("closed");
          }}
        >
          <DialogHeading title={manageable ? "管理面料" : "面料档案"} onClose={closeManager}
            icon={<FabricToolIcon name="all" />} busy={saving}
            description={manageable ? scopeLabel : `${scopeLabel}，只读`} />
          <FabricArchiveImage key={fabric.mainImageUrl} fabric={fabric} label={label} />
          {editDetails ? (
            <form
              className={styles.fabricEditForm}
              onSubmit={(event) => {
                event.preventDefault();
                void saveTags();
              }}
            >
              <label>
                <span>标签</span>
                <input
                  autoFocus
                  disabled={saving}
                  onChange={(event) =>
                    setEditTagText(event.currentTarget.value)
                  }
                  placeholder="使用逗号分隔多个标签"
                  value={editTagText}
                />
              </label>
              <FabricDetailsEditor
                value={editDetails}
                onChange={setEditDetails}
                disabled={saving}
              />
              <footer>
                <Button
                  disabled={saving}
                  onClick={() => {
                    restoreEditFocus.current = true;
                    setEditDetails(null);
                    setActionError(null);
                  }}
                  type="button"
                >
                  取消
                </Button>
                <Button variant="primary" disabled={saving} type="submit">
                  {saving ? "保存中…" : "保存档案"}
                </Button>
              </footer>
            </form>
          ) : (
            <>
              <div
                className={styles.fabricRecord}
                tabIndex={0}
                role="region"
                aria-label="面料规格资料"
              >
                <div className={styles.fabricDialogTags}>
                  {fabric.tags.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                </div>
                <FabricDetailsSummary details={fabric.details} />
              </div>
              {manageable && <footer className={styles.fabricDialogActions}>
                {deleteConfirm ? (
                  <>
                    <span>确认删除这张面料？删除后将不再显示在面料库中。</span>
                    <Button
                      disabled={saving}
                      onClick={() => setDeleteConfirm(false)}
                      type="button"
                    >
                      取消
                    </Button>
                    <Button
                      variant="danger"
                      disabled={saving}
                      onClick={() => void removeFabric()}
                      type="button"
                    >
                      {saving ? "删除中…" : "确认删除"}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button ref={editTrigger} variant="primary" onClick={() => {
                      setEditTagText(fabric.tags.join("、"));
                      setEditDetails(createFabricDetailsDraft(fabric.details));
                    }} type="button">
                      编辑档案
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() => setDeleteConfirm(true)}
                      type="button"
                    >
                      删除
                    </Button>
                  </>
                )}
              </footer>}
            </>
          )}
          {actionError ? (
            <p className={styles.fabricUploadError} role="alert">
              {actionError}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </article>
  );
}
