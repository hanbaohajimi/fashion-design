"use client";

import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDraftScope } from "../../../components/drafts/use-persistent-draft";
import { privateRequestSignal } from "../../auth/private-fetch";
import { useSerialPolling } from "../../use-serial-polling";
import { BoardProjectContext } from "../board-context";
import {
  Button,
  Dialog,
  Input,
  Notice,
  Select,
  Skeleton,
  Tabs,
  TabPanel,
} from "../../../components/ui";
import controls from "../../../components/ui.module.css";

import {
  fetchCollection,
  fetchCollectionConsistency,
  updateCollection,
  retryCollectionDna,
} from "./collection-api";
import type {
  CollectionDetail,
  CollectionLook,
  CollectionLookSummary,
  GarmentType,
} from "./collection-types";
import { GARMENT_TYPE_OPTIONS } from "./collection-types";
import { DNACard } from "./DNACard";
import { useCollectionDnaEditor, type DnaSaveState } from "./use-collection-dna-editor";
import { DnaConflictReview } from "./DnaConflictReview";
import { ImageColorSampler } from "../../palette/ImageColorSampler";
import { PALETTE_LIMIT } from "../../palette/color-exploration";
import { ExportModal } from "./ExportModal";
import styles from "./collection-workbench.module.css";
import { LookGrid } from "./LookGrid";
import { CollectionTitle } from "./CollectionTitle";
import { CollectionPlanning } from "../../studio/CollectionPlanning";

export type CollectionTab = "dna" | "planning" | "looks";

type ExtractionAction =
  | { version: string; phase: "submitting" | "reading" }
  | { version: string; phase: "error"; message: string };

function latestLook(current: CollectionLook | undefined, next: CollectionLook): CollectionLook {
  return current?.analysisUpdatedAt && next.analysisUpdatedAt &&
    Date.parse(current.analysisUpdatedAt) > Date.parse(next.analysisUpdatedAt) ? current : next;
}

interface CollectionDrawerProps {
  readonly collectionId: string;
  readonly onClose: () => void;
  readonly embedded?: boolean;
  readonly active?: boolean;
  readonly canEdit?: boolean;
  readonly onRecord?: (() => void | Promise<void>) | undefined;
  readonly initialTab?: CollectionTab;
  readonly onDirty?: ((dirty: boolean) => void) | undefined;
  readonly onPlanningSaved?: (() => Promise<unknown>) | undefined;
  readonly onCollectionRenamed?: ((id: string, name: string) => void) | undefined;
  readonly initialDetail?: CollectionDetail | undefined;
}

export function CollectionDrawer(props: CollectionDrawerProps) {
  const scope = useDraftScope();
  const projectId = useContext(BoardProjectContext);
  return <CollectionDrawerContent key={JSON.stringify([scope?.accountId, projectId, props.collectionId])}
    {...props} expectedProjectId={projectId} />;
}

function CollectionDrawerContent({
  collectionId,
  onClose,
  embedded = false,
  active = true,
  canEdit = true,
  onRecord,
  initialTab = "dna",
  onDirty,
  onPlanningSaved,
  onCollectionRenamed,
  initialDetail,
  expectedProjectId,
}: CollectionDrawerProps & { expectedProjectId: string }) {
  const [collection, setCollection] = useState<CollectionDetail | null>(null);
  const [consistency, setConsistency] = useState<CollectionLookSummary | null>(
    null,
  );
  const { draft, serverDna, saveState, saveError, review, readOnlyPending, loadDna, receiveServerDna, changeDna,
    flushDna, flushForExit, resolveDna, discardDna, backupDna } = useCollectionDnaEditor(collectionId, canEdit);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [consistencyError, setConsistencyError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [loadingCollection, setLoadingCollection] = useState(false);
  const [loadingConsistency, setLoadingConsistency] = useState(false);
  const [looksConfirmed, setLooksConfirmed] = useState(false);
  const [tab, setTab] = useState<CollectionTab>(initialTab);
  const [planningVisited, setPlanningVisited] = useState(
    initialTab === "planning",
  );
  const [extractionAction, setExtractionAction] = useState<ExtractionAction | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [sampling, setSampling] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [failedHeroUrl, setFailedHeroUrl] = useState("");
  const tabsId = useId();
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const collectionRequestId = useRef(0);
  const consistencyRequestId = useRef(0);
  const knownName = useRef<string | null>(null);
  const nameRevision = useRef(0);
  const initialApplied = useRef(false);

  const receiveName = (name: string) => {
    if (!mountedRef.current || knownName.current === name) return;
    nameRevision.current++;
    knownName.current = name;
    setCollection(current => current?.id === collectionId ? { ...current, name } : current);
    onCollectionRenamed?.(collectionId, name);
  };

  const closeAfterSave = async () => {
    if ((!collection && embedded) || await flushForExit()) onClose();
  };

  const closeExport = (): void => {
    setExportOpen(false);
    window.requestAnimationFrame(() => exportTriggerRef.current?.focus());
  };

  const loadCollection = useCallback(async (): Promise<CollectionDetail> => {
    const requestId = ++collectionRequestId.current;
    const initialNameRevision = nameRevision.current;
    setLoadingCollection(true);
    setCollectionError(null);
    try {
      const result = initialDetail && !initialApplied.current ? initialDetail : await fetchCollection(collectionId);
      if (result.id !== collectionId) throw new Error("没有取得当前系列的资料，请重新读取。");
      if (expectedProjectId && result.projectId !== expectedProjectId) throw new Error("此系列不属于当前项目，请重新选择系列。");
      if (initialDetail && !initialApplied.current) initialApplied.current = true;
      if (!mountedRef.current || requestId !== collectionRequestId.current) {
        return result;
      }
      if (initialNameRevision === nameRevision.current) knownName.current = result.name;
      setCollection({ ...result, name: knownName.current ?? result.name });
      loadDna(result.dna);
      return result;
    } catch (reason) {
      if (mountedRef.current && requestId === collectionRequestId.current) {
        setCollectionError(
          reason instanceof Error ? reason.message : "系列 DNA 读取失败",
        );
      }
      throw reason;
    } finally {
      if (mountedRef.current && requestId === collectionRequestId.current) {
        setLoadingCollection(false);
      }
    }
  }, [collectionId, expectedProjectId, initialDetail, loadDna]);

  const refreshConsistency = useCallback(async (signal?: AbortSignal, reportError = true) => {
    const requestId = ++consistencyRequestId.current;
    setLoadingConsistency(true);
    try {
      const result = await fetchCollectionConsistency(collectionId, signal);
      signal?.throwIfAborted();
      if (!mountedRef.current || requestId !== consistencyRequestId.current) {
        return result;
      }
      setConsistency(current => {
        if (!current) return result;
        const previous = new Map(current.looks.map(look => [look.assetId, look]));
        return { ...result, looks: result.looks.map(look => latestLook(previous.get(look.assetId), look)) };
      });
      setConsistencyError(null);
      return result;
    } catch (reason) {
      if (reportError && !signal?.aborted && mountedRef.current && requestId === consistencyRequestId.current) {
        setConsistencyError(
          reason instanceof Error ? reason.message : "系列状态读取失败",
        );
      }
      throw reason;
    } finally {
      if (mountedRef.current && requestId === consistencyRequestId.current) {
        setLoadingConsistency(false);
      }
    }
  }, [collectionId]);

  const receiveLookAnalysis = (updated: CollectionLook) => {
    setConsistency(current => current && {
      ...current,
      looks: current.looks.map(look => {
        if (look.assetId !== updated.assetId || !updated.analysisUpdatedAt || latestLook(look, updated) === look) return look;
        return { ...look, analysisStatus: updated.analysisStatus, analysisUpdatedAt: updated.analysisUpdatedAt,
          similarityScore: updated.similarityScore };
      }),
    });
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      collectionRequestId.current += 1;
      consistencyRequestId.current += 1;
    };
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      void loadCollection().catch(() => undefined);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loadCollection]);

  const extractionStatus = serverDna?.extractionStatus;
  const awaitingExtraction = extractionStatus === "running" || extractionStatus === "unconfirmed";
  const canRetryExtraction = canEdit && serverDna?.extractionRetryable &&
    (extractionStatus === "failed" || extractionStatus === "unconfirmed");
  const currentAction = extractionAction?.version === serverDna?.updatedAt ? extractionAction : null;
  const checkingExtraction = currentAction?.phase === "reading";
  const extractionSync = useSerialPolling(
    JSON.stringify([collectionId, serverDna?.updatedAt, extractionStatus]),
    active && !exportOpen && tab === "dna" && (awaitingExtraction || checkingExtraction),
    3000,
    async signal => {
      try {
        const result = await fetchCollection(collectionId, signal);
        signal.throwIfAborted();
        if (result.id !== collectionId || expectedProjectId && result.projectId !== expectedProjectId)
          throw new Error("系列资料与当前项目不一致，请重新读取。");
        if (!mountedRef.current) return;
        receiveServerDna(result.dna);
        if (checkingExtraction) setExtractionAction(current => current === currentAction ? null : current);
      } catch (cause) {
        if (checkingExtraction && !signal.aborted && mountedRef.current) {
          const message = cause instanceof Error ? cause.message : "系列 DNA 读取失败";
          // The automatic lane reports its own errors. A terminal state gets only the requested read.
          const failure: ExtractionAction | null = awaitingExtraction ? null : { version: currentAction.version, phase: "error", message };
          setExtractionAction(current => current === currentAction ? failure : current);
        }
        throw cause;
      }
    },
  );
  const extractionError = currentAction?.phase === "error" ? currentAction.message : extractionSync.error;
  const readExtractionAgain = () => {
    if (!serverDna || checkingExtraction) return;
    setExtractionAction({ version: serverDna.updatedAt, phase: "reading" });
    extractionSync.retry();
  };

  const heroImageUrl = collection
    ? (collection.hero.thumbnailUrl ?? collection.hero.url)
    : "";

  const saveSourceGarmentType = async (
    sourceGarmentType: GarmentType | null,
  ): Promise<void> => {
    if (!canEdit) return;
    const signal = privateRequestSignal();
    setSourceSaving(true);
    setSourceError(null);
    try {
      const updated = await updateCollection(collectionId, sourceGarmentType);
      signal.throwIfAborted();
      if (updated.id !== collectionId || (expectedProjectId && updated.projectId !== expectedProjectId))
        throw new Error("未取得当前系列的核心款类型。");
      if (mountedRef.current) setCollection(current => current?.id === collectionId
        ? { ...current, sourceGarmentType: updated.sourceGarmentType } : current);
    } catch (reason) {
      if (mountedRef.current && !signal.aborted) {
        setSourceError(
          reason instanceof Error ? reason.message : "核心款类型保存失败",
        );
      }
      throw reason;
    } finally {
      if (mountedRef.current) setSourceSaving(false);
    }
  };

  const retryExtraction = async () => {
    if (!serverDna || !canRetryExtraction || currentAction?.phase === "submitting") return;
    const action = { version: serverDna.updatedAt, phase: "submitting" } as const;
    const signal = privateRequestSignal();
    setExtractionAction(action);
    try {
      const next = await retryCollectionDna(collectionId, action.version);
      if (!mountedRef.current || signal.aborted) return;
      receiveServerDna(next);
      setExtractionAction(current => current === action ? null : current);
    } catch (cause) {
      if (!mountedRef.current || signal.aborted) return;
      const message = cause instanceof Error ? cause.message : "重试提取失败";
      setExtractionAction(current => current === action ? { ...action, phase: "error", message } : current);
    }
  };
  const extractionRetryButton = canRetryExtraction && <Button size="small" loading={currentAction?.phase === "submitting"}
    disabled={checkingExtraction} onClick={() => void retryExtraction()}>
    {extractionStatus === "unconfirmed" ? "核对后重试提取" : "重试提取"}
  </Button>;

  return (
    <CollectionSurface
      embedded={embedded}
      label={exportOpen ? "导出成果" : "系列工作台"}
      className={`${styles.collectionDrawer} ${controls.controlSurface} ${exportOpen ? styles.collectionExport : ""}`}
      onClose={() => void closeAfterSave()}
    >
      <div className={styles.collectionContents} hidden={exportOpen}>
        <div className={styles.collectionNavigation}>
          <header className={styles.collectionHeader}>
            <div className={styles.collectionIdentity}>
              {collection ? <CollectionTitle key={String(canEdit)} id={collectionId} projectId={collection.projectId}
                name={collection.name} canEdit={canEdit} onName={receiveName}>
                {canEdit && tab === "dna" && <SaveIndicator state={saveState} />}
              </CollectionTitle> : <h3>系列资料</h3>}
            </div>
            <div className={styles.collectionActions}>
              <Button
                disabled={!collection}
                variant="ghost"
                onClick={() => setExportOpen(true)}
                ref={exportTriggerRef}
                type="button"
              >
                导出 PDF
              </Button>
              <Button
                aria-label={embedded ? "切换系列" : "关闭系列工作台"}
                onClick={() => void closeAfterSave()}
                type="button"
              >
                {embedded ? "切换系列" : "关闭"}
              </Button>
            </div>
          </header>

          {collection ? (
            <Tabs<CollectionTab>
              id={tabsId}
              label="系列工作区"
              className={styles.collectionTabs}
              value={tab}
              onChange={(next) => {
                if (next === "planning") setPlanningVisited(true);
                setTab(next);
              }}
              options={[
                { value: "dna", label: "设计方向" },
                { value: "planning", label: "款式规划" },
                { value: "looks", label: "系列扩展" },
              ]}
            />
          ) : null}
        </div>

        {!collection && !collectionError ? (
          <Skeleton
            label="正在加载设计方向"
            className={styles.collectionSkeleton}
          />
        ) : collectionError && !draft ? (
          <Notice
            tone="error"
            action={
              <Button
                loading={loadingCollection}
                onClick={() => void loadCollection().catch(() => undefined)}
              >
                重新读取
              </Button>
            }
          >
            {collectionError}
          </Notice>
        ) : collection && draft ? (
          <>
            {review && canEdit ? <><DnaConflictReview base={review.base} local={draft} server={review.server}
              uncertain={review.uncertain} onResolve={resolveDna} /><Button size="small" onClick={() => backupDna(collection.name)}>下载本页副本</Button></> : (saveError || readOnlyPending) ? (
              <Notice
                tone="error"
                action={<div className={styles.paletteActions}>
                  {canEdit && <Button
                    loading={saveState === "saving"}
                    onClick={() => void flushDna().catch(() => undefined)}
                  >
                    重试保存
                  </Button>}
                  <Button onClick={() => backupDna(collection.name)}>下载本页副本</Button>
                  {readOnlyPending && <Button onClick={() => setDiscarding(true)} disabled={saveState === "saving"}>放弃本页修改</Button>}
                </div>}
              >
                {readOnlyPending ? "当前系列暂时不允许保存，本页修改仍可下载为副本。" : saveError}
              </Notice>
            ) : null}
            {active && !exportOpen && tab === "looks" && (
              <LookAnalysisReader collectionId={collectionId} read={refreshConsistency} onConfirmed={setLooksConfirmed}
                awaiting={consistency?.looks.some(look => !look.isHero &&
                  (look.analysisStatus === "pending" || look.analysisStatus === "running")) ?? false}
                error={consistencyError} loading={loadingConsistency} />
            )}
            {tab !== "dna" && (awaitingExtraction || extractionStatus === "failed") && (
              <Notice tone={extractionStatus === "running" ? "info" : "warning"}>
                {extractionStatus === "running"
                  ? "设计方向仍在整理，当前已保存资料可继续查看和编辑。"
                  : extractionStatus === "unconfirmed"
                    ? "自动提取结果尚未确认，当前已保存资料可继续使用。"
                    : "自动提取未完成，当前已保存资料可继续使用。"}
              </Notice>
            )}
            <TabPanel
              tabsId={tabsId}
              value="dna"
              activeValue={tab}
              keepMounted
              className={styles.collectionDirection}
            >
              <section className={styles.collectionHero}>
                <figure>
                  {heroImageUrl && failedHeroUrl !== heroImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      alt="系列核心款"
                      onError={() => setFailedHeroUrl(heroImageUrl)}
                      src={heroImageUrl}
                    />
                  ) : (
                    <div
                      aria-label="系列核心款预览暂不可用"
                      className={styles.collectionHeroFallback}
                      role="img"
                    >
                      预览暂不可用
                    </div>
                  )}
                </figure>
                <SourceGarmentTypeEditor
                  disabled={sourceSaving || !canEdit}
                  error={sourceError}
                  key={`${collection.sourceGarmentType?.code ?? "unspecified"}:${collection.sourceGarmentType?.label ?? ""}`}
                  onSave={saveSourceGarmentType}
                  value={collection.sourceGarmentType}
                />
              </section>
              {checkingExtraction ? <Notice tone="info">正在重新读取设计方向…</Notice> : extractionError && <Notice tone="error" action={<Button size="small" onClick={readExtractionAgain}>重试读取</Button>}>
                {extractionError}
              </Notice>}
              <fieldset disabled={!canEdit} className={styles.dnaFields}>
                <legend>设计要点</legend>
                {extractionStatus === "running" && <Notice tone="info">正在整理核心款的设计方向。当前已保存资料可以继续编辑。</Notice>}
                {extractionStatus === "manual" && <Notice tone="info">自动提取已停止，当前资料按手工编辑保存。</Notice>}
                {extractionStatus === "unconfirmed" && <Notice tone="warning" action={extractionRetryButton}>上次提取结果尚未确认。当前手工修改已保留。</Notice>}
                {extractionStatus === "failed" && <Notice tone="warning" action={extractionRetryButton}>自动提取未完成，请填写系列要点。</Notice>}
                <p>多个关键词可用逗号或换行分隔。</p>
                <DNACard
                  dna={draft}
                  onSampleImage={canEdit ? () => setSampling(true) : undefined}
                  onChange={changeDna}
                />
              </fieldset>
            </TabPanel>
            <TabPanel
              tabsId={tabsId}
              value="planning"
              activeValue={tab}
              keepMounted
              className={styles.collectionPlanning}
            >
              {planningVisited ? (
                <CollectionPlanning
                  key={`${collection.projectId}:${collectionId}`}
                  projectId={collection.projectId}
                  collectionId={collectionId}
                  collectionName={collection.name}
                  canEdit={canEdit}
                  onDirty={onDirty}
                  onSaved={onPlanningSaved}
                />
              ) : null}
            </TabPanel>
            <TabPanel
              tabsId={tabsId}
              value="looks"
              activeValue={tab}
              keepMounted
            >
              {consistency ? (
                <LookGrid
                  active={active && !exportOpen && tab === "looks"}
                  beforeGenerate={flushDna}
                  collectionId={collectionId}
                  projectId={collection.projectId}
                  consistency={consistency}
                  onRefresh={refreshConsistency}
                  onAnalysisReceived={active && !exportOpen && tab === "looks" && looksConfirmed ? receiveLookAnalysis : undefined}
                  sourceGarmentType={collection.sourceGarmentType}
                  canEdit={canEdit}
                  onSubmitted={onRecord}
                />
              ) : !consistencyError ? (
                <Skeleton
                  label="正在加载系列扩展款"
                  className={styles.collectionSkeleton}
                />
              ) : null}
            </TabPanel>
          </>
        ) : null}
      </div>
      {exportOpen && collection ? (
        <ExportModal
          embedded
          beforeCreate={flushDna}
          onBack={closeExport}
          onClose={() => void closeAfterSave()}
          source={{
            collectionId,
            name: collection.name,
            previewUrl: collection.hero.thumbnailUrl ?? collection.hero.url,
            type: "collection",
          }}
        />
      ) : null}
      {discarding && <Dialog label="放弃本页设计要点修改" onClose={() => setDiscarding(false)}>
        <h3>放弃本页设计要点修改？</h3>
        <p>将回到已读取的系列版本。需要留存的内容可以先下载副本。</p>
        <div className={styles.paletteActions}><Button onClick={() => setDiscarding(false)}>保留修改</Button><Button onClick={() => {
          discardDna(); setDiscarding(false);
        }}>确认放弃</Button></div>
      </Dialog>}
      {sampling && collection && draft && <ImageColorSampler key={`${collection.id}:${collection.hero.assetId}`}
        heroId={collection.hero.assetId} referenceFileIds={draft.referenceFileIds} palette={draft.palette}
        locked={!canEdit || draft.locks.palette} onClose={() => setSampling(false)} onApply={colors => changeDna(current => {
          if (current.locks.palette || current.palette.length + colors.length > PALETTE_LIMIT) return null;
          const existing = new Set(current.palette.map(color => color.hex.toUpperCase()));
          if (colors.some(color => existing.has(color.hex.toUpperCase()))) return null;
          return { ...current, palette: [...current.palette, ...colors] };
        })} />}
    </CollectionSurface>
  );
}

function LookAnalysisReader({ collectionId, read, awaiting, error, loading, onConfirmed }: {
  readonly collectionId: string;
  readonly read: (signal: AbortSignal) => Promise<CollectionLookSummary>;
  readonly awaiting: boolean;
  readonly error: string | null;
  readonly loading: boolean;
  readonly onConfirmed: (confirmed: boolean) => void;
}) {
  const [needsRead, setNeedsRead] = useState(true);
  useEffect(() => () => onConfirmed(false), [onConfirmed]);
  const sync = useSerialPolling(collectionId, needsRead || awaiting, 3000, async signal => {
    await read(signal);
    signal.throwIfAborted();
    setNeedsRead(false);
    onConfirmed(true);
  });
  if (!error) return null;
  return <Notice tone="error" action={
    <Button aria-label="重新读取系列状态" loading={loading} onClick={() => {
      setNeedsRead(true);
      sync.retry();
    }}>重新读取</Button>
  }>{error}</Notice>;
}

function CollectionSurface({
  embedded,
  children,
  label,
  className,
  onClose,
}: {
  embedded: boolean;
  children: ReactNode;
  label: string;
  className: string;
  onClose: () => void;
}) {
  return embedded ? (
    <section aria-label={label} data-embedded className={className}>
      {children}
    </section>
  ) : (
    <Dialog label={label} className={className} onClose={onClose}>
      {children}
    </Dialog>
  );
}

function SaveIndicator({ state }: { readonly state: DnaSaveState }) {
  const label = {
    error: "保存失败",
    saved: "已保存",
    saving: "保存中",
    unsaved: "待保存",
  }[state];
  return (
    <span className={styles.saveIndicator} data-state={state} role="status">
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

function SourceGarmentTypeEditor({
  disabled,
  error,
  onSave,
  value,
}: {
  readonly disabled: boolean;
  readonly error: string | null;
  readonly onSave: (value: GarmentType | null) => Promise<void>;
  readonly value: GarmentType | null;
}) {
  const [code, setCode] = useState(value?.code ?? "");
  const [customLabel, setCustomLabel] = useState(
    value?.code === "custom" ? value.label : "",
  );

  return (
    <section className={styles.sourceGarmentEditor}>
      <header>
        <h3>核心款类型</h3>
      </header>
      <div>
        <label>
          <Select
            aria-label="服装类型"
            disabled={disabled}
            onChange={(event) => {
              const nextCode = event.target.value;
              setCode(nextCode);
              if (!nextCode) {
                void onSave(null).catch(() => undefined);
                return;
              }
              const option = GARMENT_TYPE_OPTIONS.find(
                (item) => item.code === nextCode,
              );
              if (option && option.code !== "custom") {
                void onSave(option).catch(() => undefined);
              }
            }}
            value={code}
          >
            <option value="">未指定</option>
            {GARMENT_TYPE_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </Select>
        </label>
        {code === "custom" ? (
          <label>
            <Input
              aria-label="自定义类型"
              disabled={disabled}
              maxLength={64}
              onBlur={() => {
                const label = customLabel.trim();
                if (label) {
                  void onSave({ code: "custom", label }).catch(() => undefined);
                }
              }}
              onChange={(event) => setCustomLabel(event.target.value)}
              placeholder="输入团队使用的服装类型"
              value={customLabel}
            />
          </label>
        ) : null}
      </div>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
