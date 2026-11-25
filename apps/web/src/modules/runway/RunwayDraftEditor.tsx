"use client";

import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import {
  type RunwayDraft,
  type RunwayShowView,
  type StudioSummary,
} from "@fashion/shared";
import {
  Button,
  Field,
  ImagePreview,
  Input,
  Notice,
  Textarea,
} from "../../components/ui";
import {
  useStudioForm,
  type StudioPanelProps,
} from "../studio/use-studio-form";
import { useStudioAssetName } from "../studio/studio-object-context";
import { draftLabels, type ShowDraft } from "./runway-draft-recovery";
import { useRunwayDraftSave } from "./use-runway-draft-save";
import {
  RUNWAY_REFERENCE_LABELS,
  type RunwayReferenceKind,
  type RunwayReferencePicker,
} from "./runway-ui";
import styles from "./runway.module.css";

export function RunwayDraftEditor({
  projectId,
  data,
  canEdit,
  onDirty,
  existing,
  onPickReference,
  requestedReference,
  onReferenceRequested,
  onSavedShow,
  musicAvailable = false,
}: StudioPanelProps & {
  readonly data: StudioSummary;
  readonly existing?: RunwayShowView | undefined;
  readonly onPickReference?: RunwayReferencePicker | undefined;
  readonly requestedReference?: RunwayReferenceKind | undefined;
  readonly onReferenceRequested?: (() => void) | undefined;
  readonly onSavedShow: (show: RunwayShowView) => void;
  readonly musicAvailable?: boolean;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const reportDirty = useCallback(
    (dirty: boolean) => {
      if (mounted.current) onDirty(dirty);
    },
    [onDirty],
  );
  const form = useStudioForm<ShowDraft>(
    {
      title: existing?.title ?? "新服装秀",
      draft: existing?.draft ?? {
        prompt: "",
        modelCount: 6,
        withMusic: false,
        inputs: [],
      },
    },
    reportDirty,
    { draftKey: existing?.id ?? "new" },
  );
  const { setDraft } = form;
  const saving = useRunwayDraftSave(projectId, existing, form, onSavedShow);
  const draft = saving.value;
  const assetName = useStudioAssetName();
  const pickReference = async (kind: RunwayReferenceKind) => {
    form.setError(null);
    try {
      await onPickReference?.(kind, (assetIds) => {
        if (!mounted.current || !assetIds.length) return;
        const distinct = [...new Set(kind === "background" ? assetIds.slice(0, 1) : assetIds)];
        const inputs: RunwayDraft["inputs"] = distinct.map((sourceId) => ({
          kind, sourceType: "asset", sourceId,
        }));
        setDraft((current) => ({
          ...current,
          draft: {
            ...current.draft,
            inputs: [
              ...current.draft.inputs.filter((input) =>
                input.kind !== kind ||
                (kind !== "background" && (input.sourceType !== "asset" || !distinct.includes(input.sourceId))),
              ),
              ...inputs,
            ],
          },
        }));
      });
    } catch (cause) {
      if (mounted.current)
        form.setError(cause instanceof Error ? cause.message : "画布暂时无法打开，请重试。");
    }
  };
  const pickRequestedReference = useEffectEvent((kind: RunwayReferenceKind) => {
    onReferenceRequested?.();
    void pickReference(kind);
  });
  useEffect(() => {
    if (requestedReference && canEdit && onPickReference && form.recovery.ready)
      pickRequestedReference(requestedReference);
  }, [requestedReference, canEdit, onPickReference, form.recovery.ready]);

  const fieldText = (value: string | number | boolean | RunwayDraft["inputs"]) => {
    if (Array.isArray(value)) return value.map(input => input.sourceType === "asset"
      ? data.assets.some(asset => asset.id === input.sourceId) ? assetName(input.sourceId) : `画布素材 ${input.sourceId}`
      : `${input.sourceType === "file" ? "上传文件" : "历史参考"} ${input.sourceId}`).join("、") || "无";
    return typeof value === "boolean" ? value ? "开启" : "关闭" : String(value) || "空";
  };
  return (
    <form
      className={styles.draft}
      aria-label="服装秀需求与素材"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEdit) void saving.save();
      }}
    >
      <div className={styles.specification}>
        <div className={styles.formGrid}>
          <Field label="服装秀名称">
            <Input
              aria-label="服装秀名称"
              required
              maxLength={200}
              value={draft.title}
              disabled={!canEdit || form.busy}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  title: event.target.value,
                }))
              }
            />
          </Field>
          <Field label="出场人数">
            <Input
              aria-label="出场人数"
              type="number"
              required
              min={1}
              step={1}
              value={draft.draft.modelCount}
              disabled={!canEdit || form.busy}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  draft: {
                    ...current.draft,
                    modelCount: Number(event.target.value),
                  },
                }))
              }
            />
          </Field>
        </div>
        <Field label="秀场需求">
          <Textarea
            aria-label="秀场需求"
            placeholder="描述服装、场景或走秀动作"
            required
            maxLength={8000}
            rows={5}
            value={draft.draft.prompt}
            disabled={!canEdit || form.busy}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                draft: { ...current.draft, prompt: event.target.value },
              }))
            }
          />
        </Field>
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={draft.draft.withMusic}
            disabled={(!musicAvailable && !draft.draft.withMusic) || !canEdit || form.busy}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                draft: { ...current.draft, withMusic: event.target.checked },
              }))
            }
          />
          生成背景音乐{musicAvailable ? "" : "（暂不可用）"}
        </label>
      </div>
      <fieldset
        className={styles.sourcePicker}
        disabled={!canEdit || form.busy || !form.recovery.ready}
      >
        <legend>{canEdit ? "画布参考图（选填）" : "参考图"}</legend>
        {canEdit ? (
          <div className={styles.sourceActions}>
            {Object.entries(RUNWAY_REFERENCE_LABELS).map(([kind, label]) => (
              <Button
                key={kind}
                type="button"
                data-runway-reference={kind}
                disabled={!onPickReference}
                onClick={() => void pickReference(kind as RunwayReferenceKind)}
              >
                {label}
              </Button>
            ))}
          </div>
        ) : null}
        {!canEdit && !draft.draft.inputs.length ? (
          <p className={styles.muted}>未添加参考图</p>
        ) : null}
        <ul className={styles.sourceList}>
          {draft.draft.inputs.map((input, index) => {
            const asset = data.assets.find(
              (item) => input.sourceType === "asset" && item.id === input.sourceId,
            );
            const label = input.sourceType === "style_revision"
              ? "历史参考图，请从画布重新选择"
              : asset ? assetName(asset.id) : RUNWAY_REFERENCE_LABELS[input.kind];
            const url = input.sourceType === "asset"
              ? asset?.thumbnailUrl ?? asset?.url ?? `/api/design-assets/${encodeURIComponent(input.sourceId)}/content`
              : input.sourceType === "file" ? `/api/files/${encodeURIComponent(input.sourceId)}/content` : undefined;
            return (
              <li key={`${input.kind}:${input.sourceType}:${input.sourceId}`}>
                <span className={styles.sourceImage}>
                  <ImagePreview src={url} alt={label} />
                </span>
                <span>
                  <strong>{label}</strong>
                  {label !== RUNWAY_REFERENCE_LABELS[input.kind] ? <small>{RUNWAY_REFERENCE_LABELS[input.kind]}</small> : null}
                </span>
                {canEdit ? (
                  <Button
                    size="small"
                    disabled={form.busy}
                    aria-label={`移除素材 ${index + 1}`}
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        draft: {
                          ...current.draft,
                          inputs: current.draft.inputs.filter(
                            (_, at) => at !== index,
                          ),
                        },
                      }))
                    }
                  >
                    移除
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>
      {form.error ? (
        <div className={styles.formError}>
          <Notice tone="error">{form.error}</Notice>
        </div>
      ) : null}
      {canEdit && saving.pending && !form.busy ? <div className={styles.formError}>
        <Notice tone="warning">《{saving.pending.input.title}》的创建结果尚未确认。{saving.pending.record
          ? "确认会沿用原请求，本页后续修改将保留为草稿。"
          : "原请求仅保留在本页，请在刷新或离开前确认结果。"}</Notice>
      </div> : null}
      {canEdit && saving.retainedHere ? <div className={styles.formError}>
        <Notice tone="warning">《{saving.retainedHere.title}》已创建。{saving.retainedHere.conflict
          ? "这件作品另有一份本机草稿。" : "本机暂时无法完整转存后续修改。"}
          当前修改仍在本页，可保存到同一作品，也可先复制留存。</Notice>
        <details>
          <summary>查看可复制草稿</summary>
          <Textarea aria-label="可复制的服装秀草稿" readOnly rows={6} onFocus={event => event.currentTarget.select()}
            value={JSON.stringify({ projectId, showId: saving.retainedHere.id, ...draft }, null, 2)} />
        </details>
      </div> : null}
      {canEdit && saving.stale ? <section className={styles.formError} aria-label="核对服装秀版本">
        {!saving.merge || !saving.latest ? <Button type="button" loading={saving.reading} onClick={() => void saving.reload()}>
          核对最新版本
        </Button> : <>
          <p>已读取第 {saving.latest.version} 版。{saving.merge.updated.length
            ? `服务端更新了${saving.merge.updated.map(key => draftLabels[key]).join("、")}。` : "服务端与本页没有冲突。"}
            合并后可继续编辑。</p>
          {saving.merge.updated.filter(key => !saving.merge?.conflicts.includes(key)).map(key => (
            <p className={styles.muted} key={key}>{draftLabels[key]} · {fieldText(saving.merge?.theirs[key] ?? "")}</p>
          ))}
          {saving.merge.conflicts.map(key => <fieldset key={key} className={styles.sourcePicker}>
            <legend>{draftLabels[key]}</legend>
            {(["local", "server"] as const).map(side => <label className={styles.checkbox} key={side}>
              <input type="radio" name={`runway-merge-${key}`} checked={saving.choices[key] === side}
                onChange={() => saving.setChoices(current => ({ ...current, [key]: side }))} />
              {side === "local" ? "保留本页" : "采用已保存版本"} · {fieldText((side === "local" ? saving.merge?.ours : saving.merge?.theirs)?.[key] ?? "")}
            </label>)}
          </fieldset>)}
          <Button type="button" disabled={saving.merge.conflicts.some(key => !saving.choices[key])}
            onClick={() => void saving.apply()}>合并到草稿</Button>
        </>}
      </section> : null}
      {canEdit ? (
        <footer className={styles.draftActions} data-guide="studio-actions">
          <span role="status">
            {form.dirty ? "修改未保存" : existing ? "需求已保存" : null}
          </span>
          <Button
            type="submit"
            variant={form.dirty || !existing ? "primary" : "secondary"}
            loading={form.busy}
            disabled={!form.recovery.ready || !saving.ready || saving.stale || saving.archived}
          >
            {saving.pending ? "确认原创建请求" : saving.retainedHere ? "保存到已创建作品" : "保存需求"}
          </Button>
        </footer>
      ) : null}
    </form>
  );
}
