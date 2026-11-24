"use client";

import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import {
  runwayEditableDraftSchema,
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
import { saveRunwayShow } from "./runway-api";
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
  const form = useStudioForm(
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
  const { draft, setDraft } = form;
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

  const save = async () => {
    const parsed = runwayEditableDraftSchema.safeParse(draft.draft);
    if (!draft.title.trim() || !parsed.success) {
      form.setError(
        !draft.title.trim()
          ? "请填写服装秀名称"
          : (parsed.error?.issues[0]?.message ?? "请检查需求资料"),
      );
      return;
    }
    await form.submit(async (requestKey) => {
      const saved = await saveRunwayShow(
        projectId,
        { title: draft.title.trim(), draft: parsed.data },
        requestKey,
        existing,
      );
      if (mounted.current) onSavedShow(saved);
    });
  };
  return (
    <form
      className={styles.draft}
      aria-label="服装秀需求与素材"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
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
      {canEdit ? (
        <footer className={styles.draftActions} data-guide="studio-actions">
          <span role="status">
            {form.dirty ? "修改未保存" : existing ? "需求已保存" : null}
          </span>
          <Button
            type="submit"
            variant={form.dirty || !existing ? "primary" : "secondary"}
            loading={form.busy}
            disabled={!form.recovery.ready || existing?.archived}
          >
            保存需求
          </Button>
        </footer>
      ) : null}
    </form>
  );
}
