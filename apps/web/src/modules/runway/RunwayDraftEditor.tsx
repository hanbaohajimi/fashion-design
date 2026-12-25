"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef } from "react";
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
import { WorkspaceToolIcon } from "../projects/WorkspaceToolIcon";
import {
  useStudioForm,
  type StudioPanelProps,
} from "../studio/use-studio-form";
import { useStudioAssetName } from "../studio/studio-object-context";
import { draftLabels, type ShowDraft } from "./runway-draft-recovery";
import { useRunwayDraftSave } from "./use-runway-draft-save";
import { RunwayProgress } from "./RunwayProgress";
import {
  RUNWAY_REFERENCE_LABELS,
  type RunwayReferenceKind,
  type RunwayReferencePicker,
} from "./runway-ui";
import styles from "./runway.module.css";

function ReferenceIcon({ kind }: { kind: RunwayReferenceKind }) {
  if (kind === "cloth") return <WorkspaceToolIcon name="fitting-room" />;
  if (kind === "background") return <WorkspaceToolIcon name="image" />;
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5.5 20a6.5 6.5 0 0 1 13 0M3 7V4a1 1 0 0 1 1-1h3m10 0h3a1 1 0 0 1 1 1v3" />
    </svg>
  );
}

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
  busy = false,
  production,
}: StudioPanelProps & {
  readonly data: StudioSummary;
  readonly existing?: RunwayShowView | undefined;
  readonly onPickReference?: RunwayReferencePicker | undefined;
  readonly requestedReference?: RunwayReferenceKind | undefined;
  readonly onReferenceRequested?: (() => void) | undefined;
  readonly onSavedShow: (show: RunwayShowView) => void;
  readonly busy?: boolean;
  readonly production?: { ready: boolean; pending: boolean; blockedByRun: boolean; onStart: () => void };
}) {
  const id = useId();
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
        // Keep the local baseline used by drafts saved before music became the default.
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
  const disabled = !canEdit || busy || form.busy;
  const ready = form.recovery.ready && saving.ready;
  const saved = Boolean(existing && !form.dirty && !saving.pending && !saving.retainedHere && !saving.stale);
  const canStart = Boolean(ready && saved && production?.ready && !production.pending && !production.blockedByRun);
  let nextAction = saved ? "需求已保存" : "请先保存秀场需求";
  if (!ready) nextAction = "正在读取草稿…";
  else if (form.busy) nextAction = "正在保存需求…";
  else if (saving.pending) nextAction = "先确认原创建请求";
  else if (saving.stale) nextAction = "合并最新版本后再保存";
  else if (production?.pending) nextAction = "制作回执待确认";
  else if (production?.blockedByRun) nextAction = "本轮制作进行中，可返回查看进度";
  else if (canStart) nextAction = "需求已保存，可开始准备素材";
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
    if (requestedReference && !disabled && onPickReference && form.recovery.ready)
      pickRequestedReference(requestedReference);
  }, [requestedReference, disabled, onPickReference, form.recovery.ready]);

  const fieldText = (value: string | number | RunwayDraft["inputs"]) => {
    if (Array.isArray(value)) return value.map(input => input.sourceType === "asset"
      ? data.assets.some(asset => asset.id === input.sourceId) ? assetName(input.sourceId) : `画布素材 ${input.sourceId}`
      : `${input.sourceType === "file" ? "上传文件" : "历史参考"} ${input.sourceId}`).join("、") || "无";
    return String(value) || "空";
  };
  return (
    <form
      className={styles.draft}
      aria-label="服装秀需求与素材"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) void saving.save();
      }}
    >
      <div className={styles.draftHeading}>
        <RunwayProgress />
      </div>
      <div className={styles.specification}>
        <div className={styles.stepTitle}>
          <h3>{canEdit ? "基本信息" : "秀场需求与素材"}</h3>
          {canEdit && <p>写下这场秀要呈现的服装、场景和走秀方式。</p>}
        </div>
        <div className={styles.formGrid}>
          <Field label="服装秀名称">
            <Input
              aria-label="服装秀名称"
              required
              maxLength={200}
              value={draft.title}
              disabled={disabled}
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
              disabled={disabled}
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
            placeholder="在有自然光的庭院里展示亚麻外套和褶裙。模特慢步前进，在秀道尽头转身。"
            required
            maxLength={8000}
            rows={5}
            value={draft.draft.prompt}
            disabled={disabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                draft: { ...current.draft, prompt: event.target.value },
              }))
            }
          />
        </Field>
      </div>
      <fieldset
        className={styles.references}
        disabled={disabled || !form.recovery.ready}
      >
        <legend>{canEdit ? <>画布参考图 <span>选填</span></> : "参考图"}</legend>
        {canEdit ? <p>可以从画布选图，留空的类别会按需求生成。</p> :
          !draft.draft.inputs.length && <p>未添加参考图</p>}
        {(Object.keys(RUNWAY_REFERENCE_LABELS) as RunwayReferenceKind[]).map((kind) => {
          const label = RUNWAY_REFERENCE_LABELS[kind];
          const inputs = draft.draft.inputs.flatMap((input, index) => input.kind === kind ? [{ input, index }] : []);
          if (!canEdit && !inputs.length) return null;
          const details = inputs.length ? `已选 ${inputs.length} 张` : kind === "background" ? "全场共用一张" : "可选多张";
          const action = inputs.length ? kind === "background" ? "替换图片" : "添加图片" : "选图";
          return (
            <div key={kind} className={styles.referenceRow}>
              {canEdit ? (
                <Button
                  className={styles.referenceChoice}
                  variant="ghost"
                  aria-label={label}
                  aria-describedby={`${id}-${kind}-action ${id}-${kind}-details`}
                  data-runway-reference={kind}
                  disabled={!onPickReference}
                  onClick={() => void pickReference(kind)}
                >
                  <span className={styles.referenceIcon}><ReferenceIcon kind={kind} /></span>
                  <span className={styles.referenceLabel}>
                    <strong>{label}</strong>
                    <small id={`${id}-${kind}-details`}>{details}</small>
                  </span>
                  <span id={`${id}-${kind}-action`} className={styles.referenceAction}>
                    {(!inputs.length || kind !== "background") && <WorkspaceToolIcon name="plus" size={16} />}
                    {action}
                  </span>
                </Button>
              ) : <strong>{label}</strong>}
              {inputs.length > 0 && (
                <ul className={`${styles.sourceList} ${styles.referenceList}`}>
                  {inputs.map(({ input, index }) => {
                    const asset = input.sourceType === "asset" ? data.assets.find(item => item.id === input.sourceId) : undefined;
                    const name = input.sourceType === "style_revision"
                      ? "历史参考图，请从画布重新选择" : asset ? assetName(asset.id) : label;
                    const url = input.sourceType === "asset"
                      ? asset?.thumbnailUrl ?? asset?.url ?? `/api/design-assets/${encodeURIComponent(input.sourceId)}/content`
                      : input.sourceType === "file" ? `/api/files/${encodeURIComponent(input.sourceId)}/content` : undefined;
                    return (
                      <li key={`${input.kind}:${input.sourceType}:${input.sourceId}`}>
                        <span className={styles.sourceImage}><ImagePreview src={url} alt={name} /></span>
                        <span id={`${id}-reference-${index}`}><strong>{name}</strong></span>
                        {canEdit && (
                          <Button
                            size="small"
                            variant="ghost"
                            aria-label={`移除素材 ${index + 1}`}
                            aria-describedby={`${id}-reference-${index}`}
                            onClick={() => setDraft(current => ({
                              ...current,
                              draft: { ...current.draft, inputs: current.draft.inputs.filter((_, at) => at !== index) },
                            }))}
                          >
                            移除
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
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
          <span id={`${id}-next`} role="status">{nextAction}</span>
          <div className={styles.toolbar}>
            <Button
              type="submit"
              variant={saved ? "secondary" : "primary"}
              loading={form.busy}
              disabled={disabled || !ready || saving.stale || saving.archived}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v6h8V3m1 18v-8H7v8" />
              </svg>
              {saving.pending ? "确认原创建请求" : saving.retainedHere ? "保存到已创建作品" : "保存需求"}
            </Button>
            {production && <Button variant="primary" aria-describedby={`${id}-next`}
              loading={busy && production.pending} disabled={disabled || !canStart} onClick={production.onStart}>
              <WorkspaceToolIcon name="runway" size={18} />
              开始制作服装秀
            </Button>}
          </div>
        </footer>
      ) : null}
    </form>
  );
}
