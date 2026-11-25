"use client";

import { useSubmitFeedback } from "../../components/interactions/use-submit-feedback";

/* refactoring-ui §2.1/§2.8/§3.3：主要内容为真实款式位置与当前编辑对象；状态统计和历史为次级。保存为主操作，网格不引入排序行为。 */

import { useEffect, useState } from "react";
import { studioSlotSchema } from "@fashion/shared";
import type {
  StudioDocumentInput,
  StudioDocumentView,
  StudioSummary,
} from "@fashion/shared";
import {
  Button,
  EmptyState,
  Field,
  Input,
  ImagePreview,
  Notice,
  Select,
  Textarea,
} from "../../components/ui";
import { createCollection } from "../board/generation/collection-api";
import { saveStudioDocument } from "./studio-api";
import { useStudioForm, type StudioPanelProps } from "./use-studio-form";
import { SaveBar } from "./studio-ui";
import styles from "./studio.module.css";
import { StudioEditSection } from "./StudioEditSection";
import { StudioPageHeader } from "./StudioPageHeader";
import { StudioCount } from "./StudioCount";
import { useDraftScope } from "../../components/drafts/use-persistent-draft";
import { planningDraftKey } from "./planning-drafts";
import { mergeSavedRecords } from "./studio-records";
import { PlanningSlotImage } from "./PlanningSlotImage";
import { PlanningSaveRecovery } from "./PlanningSaveRecovery";

type Slot = Extract<
  StudioDocumentInput,
  { type: "COLLECTION_SLOT" }
>["payload"];
const roles = { HERO: "主推款", CORE: "基础款", EXPERIMENTAL: "实验款" };
const states = {
  PLANNED: "待设计",
  DESIGNING: "设计中",
  REVIEW: "待评审",
  DONE: "已完成",
};

export function PlanningBoard(
  props: StudioPanelProps & { readonly data: StudioSummary; readonly collectionId?: string },
) {
  const scope = useDraftScope();
  const feedback = useSubmitFeedback();
  const beforeChange = async () => {
    const allowed = await props.beforeChange();
    if (allowed) feedback.reset();
    return allowed;
  };
  const [savedSlots, setSavedSlots] = useState<StudioDocumentView[]>([]);
  const slots = mergeSavedRecords(props.data.slots, savedSlots);
  const [id, setId] = useState<string | null>(() => props.data.slots.find((slot) =>
    !props.collectionId || (slot.currentRevision.payload as Slot).collectionId === props.collectionId,
  )?.id ?? null);
  const [draftVersion, setDraftVersion] = useState(0);
  const [creating, setCreating] = useState(false);
  const [localCollectionId, setCollectionId] = useState(
    (props.data.slots[0]?.currentRevision.payload as Slot | undefined)
      ?.collectionId ??
      props.data.collections[0]?.id ??
      "",
  );
  const collectionId = props.collectionId ?? localCollectionId;
  const visibleSlots = slots.filter((slot) => !collectionId ||
    (slot.currentRevision.payload as Slot).collectionId === collectionId);
  const [editorOpen, setEditorOpen] = useState(false);
  const assetById = new Map(props.data.assets.map(asset => [asset.id, asset]));
  const [error, setError] = useState<string | null>(null);
  const existing = slots.find((slot) => slot.id === id &&
    (slot.currentRevision.payload as Slot).collectionId === collectionId);
  const acceptSaved = (document: StudioDocumentView) => {
    setSavedSlots((current) => mergeSavedRecords(current, [document]));
    props.onDocumentSaved?.(document);
    if ((document.currentRevision.payload as Slot).collectionId === collectionId) setId(document.id);
    else { setId(null); setEditorOpen(false); }
  };
  const closeEditor = () => {
    setEditorOpen(false);
    requestAnimationFrame(() =>
      document
        .getElementById(`studio-slot-${id}`)
        ?.focus({ preventScroll: true }),
    );
  };
  return (
    <div className={`${styles.section} ${styles.planningSection}`}>
      <StudioPageHeader
        title={
          props.collectionId ? "款式规划" : props.data.collections.find(
            (collection) => collection.id === collectionId,
          )?.name ?? "建立设计系列"
        }
        {...(!props.collectionId ? { type: "款式规划" } : {})}
        actions={
          <Button
            variant={editorOpen ? "secondary" : "primary"}
            disabled={!props.canEdit}
            onClick={() =>
              void (async () => {
                if (await beforeChange()) {
                  setId(null);
                  setEditorOpen(true);
                  setDraftVersion((current) => current + 1);
                }
              })()
            }
          >
            新增计划位置
          </Button>
        }
      />
      {scope && scope.projectId === props.projectId && <PlanningSaveRecovery
        key={JSON.stringify([scope.accountId, props.projectId, collectionId])}
        accountId={scope.accountId} projectId={props.projectId} collectionId={collectionId} canEdit={props.canEdit}
        onReload={props.onSaved} onConfirmed={(saved, objectKey) => {
          if (!editorOpen || id === objectKey || (id === null && (objectKey === "new" || objectKey === `new:${collectionId}`))) {
            acceptSaved(saved);
            setDraftVersion(version => version + 1);
          } else {
            setSavedSlots(current => mergeSavedRecords(current, [saved]));
            props.onDocumentSaved?.(saved);
          }
        }} />}
      {props.data.collections.length ? (
        <div className={styles.summary}>
          {Object.entries(states).map(([value, label]) => (
            <div key={value}>
              <strong>
                <StudioCount value={
                  visibleSlots.filter(
                    (slot) =>
                      (slot.currentRevision.payload as Slot).status === value,
                  ).length
                } />
              </strong>
              <small>{label}</small>
            </div>
          ))}
        </div>
      ) : null}
      {!props.data.collections.length ? (
        <div className={styles.planningStart}>
          {props.data.assets[0] ? (
            <span className={styles.assetImage}>
              <ImagePreview
                src={props.data.assets[0].url}
                alt="建立系列使用的第一张设计图"
              />
            </span>
          ) : null}
          <div>
            <h3>还没有系列</h3>
            {!props.data.assets.length ? <p>先在画布中添加一张设计图。</p> : null}
            <Button
              disabled={!props.canEdit || !props.data.assets.length}
              loading={creating}
              onClick={() => {
                const asset = props.data.assets[0];
                if (!asset) return;
                setCreating(true);
                setError(null);
                void createCollection(asset.id, undefined, { projectId: props.projectId, deferExtraction: true })
                  .then(props.onSaved)
                  .catch((cause: unknown) =>
                    setError(
                      cause instanceof Error ? cause.message : "系列创建失败",
                    ),
                  )
                  .finally(() => setCreating(false));
              }}
            >
              用第一张设计图建立系列
            </Button>
            {error ? <Notice tone="error">{error}</Notice> : null}
          </div>
        </div>
      ) : null}
      <div
        className={styles.planningWorkspace}
        data-editing={editorOpen || undefined}
      >
        {!props.collectionId && props.data.collections.length > 1 ? (
          <Field label="当前系列">
            <Select searchable
              value={collectionId}
              onChange={(event) => {
                const value = event.target.value;
                void (async () => {
                  if (await beforeChange()) {
                    setCollectionId(value);
                    setId(
                      slots.find(
                        (slot) =>
                          (slot.currentRevision.payload as Slot)
                            .collectionId === value,
                      )?.id ?? null,
                    );
                    setEditorOpen(false);
                  }
                })();
              }}
            >
              {props.data.collections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <aside className={styles.planningGrid} aria-label="系列款式位置">
          {visibleSlots.map((slot) => {
              const payload = slot.currentRevision.payload as Slot;
              const image = payload.assetId ? assetById.get(payload.assetId) : undefined;
              return (
                <button
                  type="button"
                  className={styles.planningCard}
                  key={slot.id}
                  id={`studio-slot-${slot.id}`}
                  aria-pressed={id === slot.id}
                  onClick={() =>
                    void (async () => {
                      if (slot.id === id || (await beforeChange())) {
                        setId(slot.id);
                        setEditorOpen(true);
                      }
                    })()
                  }
                >
                  <span className={styles.assetImage}>
                    {payload.assetId && !image ? <span>关联图暂未列出</span> : <ImagePreview
                      retryable={false}
                      src={image?.thumbnailUrl ?? image?.url}
                      alt={payload.assetId ? payload.name : "尚未关联图片"}
                    />}
                  </span>
                  <strong>{payload.name}</strong>
                  <small>
                    {roles[payload.role]} {states[payload.status]}
                  </small>
                  {id === slot.id && editorOpen ? (
                    <small className={styles.currentPosition}>
                      正在编辑此位置
                    </small>
                  ) : null}
                </button>
              );
            })}
        </aside>
        <StudioEditSection
          title="编辑系列位置"
          open={editorOpen}
          onOpenChange={(next) => (next ? setEditorOpen(true) : closeEditor())}
          hideTrigger
        >
          <section className={styles.slotEditor}>
            <h3>
              {existing
                ? (existing.currentRevision.payload as Slot).name
                : "新系列位置"}
            </h3>
            <Button
              variant="ghost"
              onClick={() => {
                closeEditor();
              }}
            >
              关闭位置编辑
            </Button>
            <PlanningSlotEditor
              key={
                (existing?.id ?? "new") +
                ":" +
                (existing?.version ?? 0) +
                ":" +
                draftVersion
              }
              {...props}
              feedback={feedback}
              beforeChange={beforeChange}
              existing={existing}
              onDocumentSaved={acceptSaved}
              collectionId={collectionId}
            />
          </section>
        </StudioEditSection>
        {!editorOpen && props.data.collections.length > 0 && !visibleSlots.length ? (
          <EmptyState title="还没有款式位置" />
        ) : null}
      </div>
    </div>
  );
}

type SlotEditorProps = StudioPanelProps & {
  readonly data: StudioSummary;
  readonly existing: StudioDocumentView | undefined;
  readonly collectionId: string;
};

function PlanningSlotEditor(props: SlotEditorProps) {
  const scope = useDraftScope();
  const [draftKey, setDraftKey] = useState(props.existing?.id ?? "");
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (props.existing) return;
    let active = true;
    void planningDraftKey(scope, props.collectionId).then((key) => {
      if (active) { setDraftKey(key); setError(false); }
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [scope, props.collectionId, props.existing, retry]);
  if (error) return <Notice tone="error">本机规划草稿读取失败，当前草稿仍保留。<Button onClick={() => setRetry((value) => value + 1)}>重试读取草稿</Button></Notice>;
  if (!draftKey) return <p role="status">正在读取规划草稿…</p>;
  return <SlotEditor {...props} draftKey={draftKey} />;
}

function SlotEditor({
  projectId,
  data,
  existing,
  canEdit,
  onDirty,
  onSaved,
  beforeChange,
  feedback,
  onDocumentSaved,
  collectionId,
  draftKey,
}: SlotEditorProps & { readonly draftKey: string }) {
  const initial: Slot = existing
    ? (existing.currentRevision.payload as Slot)
    : {
        name: "",
        collectionId: collectionId || data.collections[0]?.id || "",
        category: "",
        role: "CORE",
        status: "PLANNED",
        notes: "",
      };
  const form = useStudioForm(initial, onDirty, { feedback, draftKey });
  const { draft, setDraft } = form;
  const missingCompletionImage = draft.status === "DONE" && !draft.assetId;
  const saveBlocked = missingCompletionImage || !form.recovery.ready || form.conflict || Boolean(form.recovery.conflict);
  const update = <K extends keyof Slot>(key: K, value: Slot[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  const save = async () => {
    if (saveBlocked) return;
    let saved: StudioDocumentView | undefined;
    if (
      await form.submit(async (key, recovery) => {
        saved = await saveStudioDocument(
          projectId,
          { type: "COLLECTION_SLOT", payload: studioSlotSchema.strip().parse(draft) },
          key,
          existing,
          recovery ? { ...recovery, sourceCollectionId: collectionId } : undefined,
        );
      })
    ) {
      if (saved && form.isMounted()) onDocumentSaved?.(saved);
      await onSaved();
    }
  };
  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {form.error ? (
        <Notice tone="error">
          {form.error}
          {form.conflict ? (
            <Button
              onClick={() =>
                void (async () => {
                  if (await beforeChange()) await onSaved();
                })()
              }
            >
              重新载入
            </Button>
          ) : null}
        </Notice>
      ) : null}
      <fieldset
        className={styles.form}
        disabled={!canEdit || form.busy || !data.collections.length}
      >
        <Field label="位置名称">
          <Input
            required
            value={draft.name}
            maxLength={120}
            onChange={(event) => update("name", event.target.value)}
            placeholder="例如：轻薄外套主推款"
          />
        </Field>
        <div className={styles.formGrid}>
          <Field label="所属系列">
            <Select searchable
              required
              value={draft.collectionId}
              onChange={(event) => update("collectionId", event.target.value)}
            >
              <option value="">选择系列</option>
              {data.collections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="品类">
            <Input
              value={draft.category}
              required
              onChange={(event) => update("category", event.target.value)}
            />
          </Field>
          <Field label="角色">
            <Select
              value={draft.role}
              onChange={(event) =>
                update("role", event.target.value as Slot["role"])
              }
            >
              {Object.entries(roles).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="进度">
            <Select
              value={draft.status}
              onChange={(event) =>
                update("status", event.target.value as Slot["status"])
              }
            >
              {Object.entries(states).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="设计要求和缺口说明">
          <Textarea
            rows={4}
            value={draft.notes}
            maxLength={2000}
            onChange={(event) => update("notes", event.target.value)}
          />
        </Field>
      </fieldset>
      <PlanningSlotImage assets={data.assets} assetId={draft.assetId} editable={canEdit && !!data.collections.length}
        busy={form.busy} required={draft.status === "DONE"} onChange={assetId => {
          setDraft(current => {
            if (assetId) return { ...current, assetId };
            const next = { ...current };
            delete next.assetId;
            return next;
          });
        }} />
      <SaveBar
        feedback={feedback?.snapshot}
        busy={form.busy}
        dirty={form.dirty}
        isNew={!existing}
        canEdit={canEdit && !!data.collections.length}
        submitDisabled={saveBlocked}
        hint={form.recovery.conflict ? "请先在本机草稿状态中核对差异，再保存本次修订。" : undefined}
      />
    </form>
  );
}
