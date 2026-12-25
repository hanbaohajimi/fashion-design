"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FITTING_ROOM_ATLAS_VERSION, FITTING_ROOM_ORBIT_ACTIVE, type FittingFrontCreate, type FittingFrontView,
  type FittingModelBind, type FittingProjectImage, type OutfitView, type WardrobeCategory, type WardrobeRevisionView,
} from "@fashion/shared";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, Dialog, DialogHeading, DialogBody, DialogFooter, Field, ImagePreview, Input, Menu, Notice, Skeleton, TabPanel, Tabs } from "../../../components/ui";
import { DraftScopeProvider, usePersistentDraft } from "../../../components/drafts/use-persistent-draft";
import { userFacingError } from "../../../components/user-facing-error";
import { FittingMediaPicker, type CropRegion } from "./FittingMediaPicker";
import { FittingModelShelf } from "./FittingModelShelf";
import { FittingFrontStage, type StagePin } from "./FittingFrontStage";
import { fittingHistory, initialHistory, type FittingHistoryAction } from "./fitting-room-history";
import { FittingCategoryBar, FittingFilterControls, FittingSceneTint, FittingViewControls, sceneGrade } from "./FittingSceneControls";
import { categoryGroup, FittingIcon, type CategoryGroup } from "./FittingIcon";
import { FittingTurntable } from "./FittingTurntable";
import { fittingRoomApi, uploadFittingReference } from "./fitting-room-api";
import {
  categoriesConflict, emptyFittingDraft, fittingCategories, fittingDraftFrom,
  fittingSelection, fittingSelectionHash, orderFittingItems, storedFittingDraft, type FittingDraft, type FittingRoomSource,
} from "./fitting-room-state";
import styles from "./fitting-room.module.css";

const tabs = [
  { value: "outfit", label: "当前搭配" }, { value: "closet", label: "项目衣橱" }, { value: "models", label: "模特" },
] as const;
type Tab = (typeof tabs)[number]["value"];
type Picker = { usage: "model" | "garment"; initial?: FittingRoomSource };
type Filter = CategoryGroup | "sets";
const baseline = JSON.stringify(storedFittingDraft(emptyFittingDraft));
const isOrbitPending = (status?: string) => FITTING_ROOM_ORBIT_ACTIVE.some(active => active === status);
const isFitting = (front?: FittingFrontView | null) => front?.status === "queued" || front?.status === "running";

function GarmentTile({ revision, selected, disabled, onPick }: {
  revision: WardrobeRevisionView;
  selected?: boolean;
  disabled: boolean;
  onPick: (revision: WardrobeRevisionView) => void;
}) {
  return (
    <button type="button" className={styles.tile} disabled={disabled} aria-pressed={selected}
      aria-label={revision.name} onClick={() => onPick(revision)}>
      <span className={styles.tileImage}>
        <ImagePreview src={revision.url} alt="" retryable={false} revealOnLoad={false} />
      </span>
      <span>{revision.name}</span>
    </button>
  );
}

interface FittingRoomWorkspaceProps {
  accountId: string;
  projectId: string;
  canEdit: boolean;
  initialSource?: FittingRoomSource | undefined;
  initialUsage: "garment" | "model";
  onCloseSource: () => void;
}

export function FittingRoomWorkspace(props: FittingRoomWorkspaceProps) {
  const scope = useMemo(() => ({ accountId: props.accountId, projectId: props.projectId, editor: "fitting-room" }),
    [props.accountId, props.projectId]);
  return <DraftScopeProvider scope={scope}>
    <FittingRoomEditor key={props.accountId + ":" + props.projectId} {...props} />
  </DraftScopeProvider>;
}

function FittingRoomEditor({
  accountId, projectId, canEdit: parentCanEdit, initialSource, initialUsage, onCloseSource,
}: FittingRoomWorkspaceProps) {
  const tabsId = useId();
  const queryClient = useQueryClient();
  const summaryKey = useMemo(() => ["fitting-room", accountId, projectId] as const, [accountId, projectId]);
  const summary = useQuery({ queryKey: summaryKey, staleTime: 0,
    queryFn: ({ signal }) => fittingRoomApi.summary(projectId, signal) });
  const room = summary.data;
  const lastTryOn = room?.lastTryOn;
  const lastCompleted = room?.lastCompletedTryOn;
  const startingHistory = useMemo(() => {
    const selection = lastCompleted?.selection ?? lastTryOn;
    return selection ? {
      ...initialHistory,
      present: { ...emptyFittingDraft, ...selection, tryOnId: lastCompleted?.tryOnId },
    } : initialHistory;
  }, [lastTryOn, lastCompleted]);
  const [localHistory, setLocalHistory] = useState<typeof initialHistory | null>(null);
  const history = localHistory ?? startingHistory;
  const dispatch = useCallback((action: FittingHistoryAction) => setLocalHistory(current => {
    const source = current ?? startingHistory;
    const next = fittingHistory(source, action);
    return next === source ? current : next;
  }), [startingHistory]);
  const draft = history.present;
  const setDraft = (update: (value: FittingDraft) => FittingDraft) => dispatch({ kind: "edit", update });
  const localDraft = localHistory?.present;
  const stored = useMemo(() => storedFittingDraft(localDraft ?? emptyFittingDraft, Boolean(localDraft)), [localDraft]);
  const recovery = usePersistentDraft({
    value: stored, baseline, restore: value => {
      const draft = fittingDraftFrom(value);
      if (draft) dispatch({ kind: "restore", draft });
    },
  });
  const { ready, checkpoint } = recovery;
  // Each button commits a discrete choice. Persist it even if the very next action is refresh.
  useEffect(() => { if (ready) void checkpoint(stored, baseline); }, [ready, checkpoint, stored]);
  const [tab, setTab] = useState<Tab>("outfit");
  const railBody = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [picker, setPicker] = useState<Picker | null>(initialSource ? { usage: initialUsage, initial: initialSource } : null);
  const [layering, setLayering] = useState<{ item: WardrobeRevisionView; replace: string[] } | null>(null);
  const [setName, setSetName] = useState<string | null>(null);
  const [saveAsNew, setSaveAsNew] = useState(false);
  const [view, setView] = useState<{ kind: "orbit" | "reference"; id: string } | null>(null);
  const viewer = view?.kind === "orbit" ? view.id : null;
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const flight = useRef(false);
  const requests = useRef(new Map<string, string>());
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => upload.current?.abort(), []);

  const canEdit = Boolean(room?.canEdit && parentCanEdit && recovery.ready);
  const catalog = useMemo(() => room?.items ?? [], [room?.items]);
  const visibleItems = useMemo(() => {
    if (tab !== "closet" || filter === "sets") return [];
    return filter === "all" ? catalog : catalog.filter(item => categoryGroup(item.currentRevision.category) === filter);
  }, [catalog, filter, tab]);
  const revisions = useMemo(() => {
    const index = new Map<string, WardrobeRevisionView>();
    for (const item of catalog) for (const revision of item.revisions) index.set(revision.id, revision);
    return index;
  }, [catalog]);
  const selected = draft.items.flatMap((entry, index) => {
    const revision = revisions.get(entry.revisionId);
    return revision ? [{ entry, revision, index }] : [];
  });
  const fullSelection = Boolean(draft.items.length) && selected.length === draft.items.length;
  const defaultModel = room?.defaultModel;
  const boundKey = (id: string) => ["fitting-bound-model", accountId, projectId, id] as const;
  const boundModel = useQuery({
    queryKey: boundKey(draft.modelId),
    enabled: recovery.ready && Boolean(draft.modelId) && draft.modelId !== defaultModel?.id,
    queryFn: ({ signal }) => fittingRoomApi.boundModel(projectId, draft.modelId, signal),
    retry: false,
  });
  const model = draft.modelId && draft.modelId !== defaultModel?.id ? boundModel.data : defaultModel;
  const content = fittingSelection(draft.items);
  const signature = useQuery({ queryKey: ["fitting-selection", content], enabled: fullSelection && recovery.ready,
    queryFn: () => fittingSelectionHash(content), staleTime: Infinity });
  const selectionHash = signature.data;
  const combinationKey = ["fitting-front", accountId, projectId, model?.id, selectionHash] as const;
  const frontKey = draft.tryOnId ? [...combinationKey, draft.tryOnId] as const : combinationKey;
  const frontLookup = useQuery({
    queryKey: frontKey,
    staleTime: 0,
    enabled: Boolean(fullSelection && recovery.ready && model?.id && signature.data),
    queryFn: model && selectionHash ? async ({ signal }) => {
      const lookup = { modelAssetId: model.id, selectionHash };
      const result = await fittingRoomApi.front(projectId, { ...lookup, tryOnId: draft.tryOnId }, signal);
      return draft.tryOnId && result?.orbit?.status !== "ready" ? fittingRoomApi.front(projectId, lookup, signal) : result;
    } : skipToken,
    refetchInterval: query => {
      const front = query.state.data;
      return isFitting(front) || isOrbitPending(front?.orbit?.status) ||
        front?.status === "ready" && front.hotspots === null && Date.now() - Date.parse(front.createdAt) < 600_000
        ? 3000 : false;
    },
  });
  const front = fullSelection && model ? frontLookup.data : null;
  const asset = front?.status === "ready" ? front.results[0] : undefined;
  const orbit = front?.orbit;
  const savedTryOn = front?.completedTryOn ?? lastCompleted;
  const readyOrbitId = orbit?.status === "ready" ? orbit.id : undefined;
  const lastCompletedOrbitId = lastCompleted?.orbitId;
  useEffect(() => {
    if (readyOrbitId && readyOrbitId !== lastCompletedOrbitId) void queryClient.invalidateQueries({ queryKey: summaryKey });
  }, [lastCompletedOrbitId, queryClient, readyOrbitId, summaryKey]);
  const showReference = view?.kind === "reference" && view.id === asset?.assetId;
  const inOrbit = Boolean(viewer && viewer === orbit?.id && orbit.status === "ready" && asset);
  const player = useQuery({
    queryKey: ["fitting-player", FITTING_ROOM_ATLAS_VERSION, accountId, projectId, viewer],
    enabled: inOrbit,
    queryFn: viewer ? ({ signal }) => fittingRoomApi.player(projectId, viewer, signal) : skipToken,
    refetchInterval: query => query.state.data?.upgrading ? 8000 : false,
    staleTime: 600_000,
  });
  const zoom = inOrbit ? 1 : { full: 1, mid: 1.5, portrait: 2.4 }[draft.framing];
  const pins: StagePin[] = asset ? (front?.hotspots ?? []).flatMap(pin => {
    const match = selected.find(item => item.entry.revisionId === pin.revisionId);
    return match ? [{ ...pin, name: match.revision.name, number: match.index + 1 }] : [];
  }) : [];

  async function exclusive<T>(name: string, run: () => Promise<T>): Promise<T> {
    if (!canEdit || flight.current) throw new Error("当前操作暂不可用。");
    flight.current = true;
    setNotice(null);
    setBusy(name);
    try { return await run(); }
    finally { flight.current = false; setBusy(null); }
  }
  function report(run: Promise<unknown>) {
    void run.catch(error => setNotice({ error: true, text: userFacingError(error) }));
  }
  function key(operation: string, body: object) {
    const signature = JSON.stringify([operation, body]);
    const stored = requests.current.get(signature);
    if (stored) return stored;
    const value = crypto.randomUUID();
    const oldest = requests.current.keys().next().value;
    if (oldest !== undefined && requests.current.size >= 32) requests.current.delete(oldest);
    requests.current.set(signature, value);
    return value;
  }
  function acknowledge(operation: string, body: object) {
    requests.current.delete(JSON.stringify([operation, body]));
  }
  function closePicker() {
    setPicker(null);
    if (initialSource) onCloseSource();
  }
  function openTab(next: Tab) {
    if (railBody.current) railBody.current.scrollTop = 0;
    document.getElementById(`${tabsId}-tab-${next}`)?.focus({ preventScroll: true });
    setTab(next);
  }
  function openCategory(id: string) {
    const revision = revisions.get(id);
    if (!revision) return;
    setView(null);
    setFilter(categoryGroup(revision.category));
    openTab("closet");
  }
  function updateItems(items: FittingDraft["items"], keepLayering = draft.layeringConfirmed) {
    setView(null);
    setDraft(current => ({ ...current, items: orderFittingItems(items), layeringConfirmed: keepLayering, tryOnId: undefined }));
  }
  function addToDraft(revision: WardrobeRevisionView, replace: string[], layered = false) {
    const items = draft.items.filter(entry => !replace.includes(entry.revisionId));
    if (items.length >= 12) {
      setNotice({ error: true, text: "一套搭配最多选择 12 件单品。" });
      return;
    }
    updateItems([...items, { revisionId: revision.id, layer: items.length, wearNote: "" }], layered || draft.layeringConfirmed);
    setLayering(null);
  }
  function pickItem(revision: WardrobeRevisionView) {
    if (draft.items.some(item => item.revisionId === revision.id)) {
      updateItems(draft.items.filter(item => item.revisionId !== revision.id));
      return;
    }
    const replace = selected.filter(item => categoriesConflict(item.revision.category, revision.category)).map(item => item.entry.revisionId);
    if (replace.length && revision.category !== "accessory") setLayering({ item: revision, replace });
    else addToDraft(revision, []);
  }
  function moveItem(index: number, delta: number) {
    const items = [...draft.items];
    const target = index + delta;
    const current = items[index];
    const neighbor = items[target];
    if (!current || !neighbor) return;
    [items[index], items[target]] = [neighbor, current];
    updateItems(items);
  }
  function pickSet(outfit: OutfitView) {
    const items = outfit.currentSnapshot.items.map(item => ({ revisionId: item.id, layer: item.layer, wearNote: item.wearNote }));
    setView(null);
    setDraft(current => ({ ...current, name: outfit.name, outfit: { id: outfit.id, version: outfit.version },
      layeringConfirmed: outfit.currentSnapshot.layeringConfirmed,
      items, tryOnId: fittingSelection(items) === fittingSelection(current.items) ? current.tryOnId : undefined }));
    openTab("outfit");
  }
  function addSource(source: FittingProjectImage, name: string, category: WardrobeCategory, region?: CropRegion) {
    return exclusive("add", async () => {
      const body = { source, name, category, ...(region ? { region } : {}) };
      await fittingRoomApi.add(projectId, { ...body, requestKey: key("add", body) });
      acknowledge("add", body);
      closePicker();
      setFilter(categoryGroup(category));
      setTab("closet");
      await queryClient.invalidateQueries({ queryKey: summaryKey });
      setNotice({ error: false, text: "已加入项目衣橱" });
    });
  }
  async function bindSelectedModel(selection: FittingModelBind["model"]) {
    const body = { model: selection };
    const bound = await fittingRoomApi.bindModel(projectId, { ...body, requestKey: key("bind", body) });
    queryClient.setQueryData(boundKey(bound.id), bound);
    setView(null);
    setDraft(current => ({ ...current, modelId: bound.id, tryOnId: current.modelId === bound.id ? current.tryOnId : undefined }));
    if (selection.kind === "account") void queryClient.invalidateQueries({ queryKey: ["fitting-models", accountId] });
    setTab("outfit");
    closePicker();
  }
  function chooseModel(source: FittingModelBind["model"]) {
    return exclusive("model", () => bindSelectedModel(source));
  }
  function uploadModel(file: File) {
    report(exclusive("upload", async () => {
      const controller = new AbortController();
      upload.current?.abort();
      upload.current = controller;
      const source = await uploadFittingReference(projectId, file, "asset", controller.signal);
      await bindSelectedModel(source);
    }));
  }
  function saveModel() {
    const source = model?.source;
    if (!source) return;
    report(exclusive("save-model", async () => {
      const body = { projectId, source };
      await fittingRoomApi.saveModel({ ...body, requestKey: key("save-model", body) });
      await queryClient.invalidateQueries({ queryKey: ["fitting-models", accountId] });
      setNotice({ error: false, text: "已存入我的模特，可在其他项目使用" });
    }));
  }
  function saveOutfit() {
    const name = setName?.trim();
    if (!name) return;
    report(exclusive("save-set", async () => {
      const body = {
        name, items: draft.items, layeringConfirmed: draft.layeringConfirmed,
        ...(draft.outfit && !saveAsNew ? { outfitId: draft.outfit.id, expectedVersion: draft.outfit.version } : {}),
      };
      const saved = await fittingRoomApi.saveOutfit(projectId, { ...body, requestKey: key("save-set", body) });
      acknowledge("save-set", body);
      dispatch({ kind: "saved", name: saved.name, outfit: { id: saved.id, version: saved.version } });
      setSetName(null);
      await queryClient.invalidateQueries({ queryKey: summaryKey });
      setNotice({ error: false, text: "套装已保存" });
    }));
  }
  function closeOutfitSave() {
    if (busy) return;
    setSetName(null);
    setNotice(null);
  }
  function tryOn(retryOf?: string) {
    if (!model || !fullSelection || !selectionHash) return;
    report(exclusive("front", async () => {
      const latestFront = draft.tryOnId && retryOf ? await queryClient.fetchQuery({
        queryKey: combinationKey, staleTime: 0,
        queryFn: ({ signal }) => fittingRoomApi.front(projectId, { modelAssetId: model.id, selectionHash }, signal),
      }) : null;
      const previousId = latestFront?.id ?? retryOf;
      const body: Omit<FittingFrontCreate, "requestKey"> = {
        modelAssetId: model.id, name: draft.name, items: draft.items, layeringConfirmed: draft.layeringConfirmed,
        ...(previousId ? { retryOf: previousId } : {}),
      };
      const result = await fittingRoomApi.tryOn(projectId, { ...body, requestKey: key("front", body) });
      queryClient.setQueryData(combinationKey, result);
      if (draft.tryOnId) setDraft(current => current.tryOnId === draft.tryOnId ? { ...current, tryOnId: undefined } : current);
      void queryClient.invalidateQueries({ queryKey: combinationKey, exact: true });
    }));
  }
  function generateOrbit() {
    if (!asset || !front) return;
    report(exclusive("orbit", async () => {
      const retryOf = orbit?.status === "failed" || orbit?.status === "needs_attention" ? orbit.id : undefined;
      const body = { tryOnId: front.id, frontAssetId: asset.assetId, ...(retryOf ? { retryOf } : {}) };
      const created = await fittingRoomApi.orbit(projectId, { ...body, requestKey: key("orbit", body) });
      if (orbit?.status === "needs_attention") acknowledge("orbit", body);
      queryClient.setQueryData(frontKey, { ...front, orbit: created });
      void queryClient.invalidateQueries({ queryKey: frontKey });
    }));
  }
  const openAdd = () => setPicker({ usage: "garment" });
  const loadingCombination = Boolean(fullSelection && model && (signature.isPending || frontLookup.isPending));
  const failedFront = front?.status === "failed" || front?.status === "canceled";
  const orbitPending = isOrbitPending(orbit?.status);
  const unavailable = asset ? !room?.capabilities.orbit && orbit?.status !== "ready" : !room?.capabilities.front;
  const canRecheck = orbit?.status === "needs_attention" && orbit.canRefresh;
  const mainLabel = inOrbit ? "返回搭配"
    : !draft.items.length ? "从项目中添加单品"
    : isFitting(front) ? "正在试穿"
    : failedFront ? "重新试穿"
    : orbitPending ? "正在生成 360°"
    : orbit?.status === "ready" ? "查看 360° 展示"
    : canRecheck ? "重新查询 360°"
    : orbit?.status === "failed" ? "重试 360° 展示"
    : asset ? "生成 360° 展示" : "试穿这套";

  const status = inOrbit ? (player.data ? "左右拖动查看角度" : null)
    : front?.status === "queued" ? "正面试穿已排队，可继续搭配"
    : front?.status === "running" ? "正在生成正面试穿图"
    : orbit?.status === "queued" ? "360° 展示已排队"
    : orbit?.status === "submitting" ? "正在提交 360° 展示任务"
    : orbit?.status === "polling" ? "正在等待 360° 生成结果"
    : orbit?.status === "processing" ? "正在制作可拖动的转台"
    : showReference ? "正在查看模特参考图"
    : asset ? "正面试穿已完成" : null;

  function mainAction() {
    if (inOrbit) setView(null);
    else if (!draft.items.length) openAdd();
    else if (orbit?.status === "ready") setView({ kind: "orbit", id: orbit.id });
    else if (asset) generateOrbit();
    else tryOn(failedFront ? front.id : undefined);
  }

  function openSavedTryOn() {
    if (!savedTryOn) return;
    const { selection, tryOnId, orbitId } = savedTryOn;
    setDraft(current => ({
      ...current, ...selection, tryOnId,
      ...(fittingSelection(selection.items) === fittingSelection(current.items) ? {} : { outfit: null, name: emptyFittingDraft.name }),
    }));
    setView({ kind: "orbit", id: orbitId });
    setTab("outfit");
    setNotice(null);
  }

  const allowUndo = !busy && history.past.length > 0;
  const allowRedo = !busy && history.future.length > 0;
  const travel = useCallback((kind: "undo" | "redo") => {
    if (kind === "undo" ? !allowUndo : !allowRedo) return;
    setView(null);
    setNotice(null);
    dispatch({ kind });
  }, [allowUndo, allowRedo, dispatch]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.repeat ||
          picker || layering || setName !== null || document.querySelector('[role="dialog"]') ||
          (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"]'))) return;
      const letter = event.key.toLowerCase();
      if (letter !== "z" && letter !== "y") return;
      const kind = letter === "y" || event.shiftKey ? "redo" : "undo";
      if (kind === "undo" ? allowUndo : allowRedo) { event.preventDefault(); travel(kind); }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [allowRedo, allowUndo, layering, picker, setName, travel]);

  if (!room || !recovery.ready) return summary.isError
    ? <div className={styles.pageState}><Notice tone="error" action={<Button onClick={() => void summary.refetch()}>重试</Button>}>
      {userFacingError(summary.error, "试衣间暂时无法打开。")}
    </Notice></div> : <div className={styles.pageState}><Skeleton label="正在打开试衣间" /></div>;

  return <>
    <section className={styles.room} aria-label="试衣间" data-fitting-room data-grade={draft.grade}
      data-framing={inOrbit ? "full" : draft.framing} style={sceneGrade(draft.grade, zoom)}>
      <div className={styles.backdrop} aria-hidden="true" />
      <FittingSceneTint grade={draft.grade} />
      <section className={styles.stage} aria-label="模特展示">
        <div className={styles.contactShadow} aria-hidden="true" />
        {model && (!inOrbit || !player.data) ? <FittingFrontStage
          key={model.id + ":" + content} model={model} front={asset} fallbackUrl={front?.previousResult?.url}
          run={front ?? null} showReference={showReference} pins={inOrbit ? [] : pins} zoom={zoom} onPick={openCategory} /> : null}
        {inOrbit && player.data ? <FittingTurntable key={viewer} media={player.data} pins={pins} onPick={openCategory} />
          : inOrbit ? <div className={styles.orbitControls}>{player.isError
            ? <Button onClick={() => void player.refetch()}>重新读取转台</Button> : "正在读取转台画面…"}</div>
            : <FittingViewControls framing={draft.framing} canUndo={allowUndo} canRedo={allowRedo}
              undo={() => travel("undo")} redo={() => travel("redo")} frame={framing => setDraft(current => ({ ...current, framing }))}
              reset={() => setDraft(current => ({ ...current, grade: "daylight", framing: "full" }))} />}
        <FittingFilterControls grade={draft.grade} image={asset?.url ?? model?.url}
          onGrade={grade => setDraft(current => ({ ...current, grade }))} />
        {boundModel.isError && !model ? <div className={styles.imageError} role="alert">
          暂时无法读取这位模特。
          <button type="button" disabled={boundModel.isFetching || Boolean(busy)}
            onClick={() => void boundModel.refetch()}>重新读取</button>
          {canEdit && <button type="button" disabled={Boolean(busy)}
            onClick={() => report(chooseModel({ kind: "default" }))}>使用默认模特</button>}
        </div> : null}
      </section>
      <aside className={styles.rail} aria-label="搭配与试穿">
        <div className={styles.catalogPanel}>
        <Tabs id={tabsId} label="试衣间选项" value={tab} options={tabs} onChange={openTab} className={styles.tabs} />
        <div ref={railBody} className={styles.railBody}>
          <TabPanel tabsId={tabsId} value="outfit" activeValue={tab}>
            {model && <button type="button" className={styles.outfitModel} onClick={() => openTab("models")}>
              <span className={styles.modelPortrait}>
                <ImagePreview src={model.thumbnailUrl} alt="" retryable={false} revealOnLoad={false} />
              </span>
              <span><small>试衣模特</small><strong>{model.name}</strong></span>
              <span>{canEdit ? "更换" : "查看"}<FittingIcon name="down" size={15} /></span>
            </button>}
            {!draft.items.length && (catalog.length ? <>
              <div className={styles.quickHeading}>
                <h3>还没有选中单品</h3>
                <button type="button" onClick={() => { setFilter("all"); openTab("closet"); }}>
                  打开项目衣橱<FittingIcon name="down" size={15} />
                </button>
              </div>
              <div className={styles.closetGrid} role="group" aria-label="从项目衣橱快速搭配">
                {catalog.slice(0, 3).map(item => <GarmentTile key={item.id} revision={item.currentRevision}
                  disabled={!canEdit} onPick={revision => { openTab("outfit"); pickItem(revision); }} />)}
              </div>
            </> : <div className={styles.empty}>
              <span className={styles.emptyMark}><FittingIcon name="hanger" size={34} /></span>
              <h3>还没有选中单品</h3>
              {canEdit && <p className={styles.muted}>从项目中选图，或上传单品照片。</p>}
            </div>)}
            {selected.map(({ entry, revision, index }) => <article className={styles.line} key={entry.revisionId}>
              <button type="button" className={styles.lineButton} onClick={() => openCategory(revision.id)}
                aria-label={"更换 " + revision.name}>
                <ImagePreview src={revision.url} alt="" retryable={false} revealOnLoad={false} />
                <div><span>{String(index + 1).padStart(2, "0")} / {fittingCategories[revision.category]}</span><strong>{revision.name}</strong></div>
              </button>
              {canEdit ? <Menu label={"调整 " + revision.name} tooltip trigger={<span aria-hidden="true">···</span>}>
                <Button disabled={index === 0} onClick={() => moveItem(index, -1)}>向内一层</Button>
                <Button disabled={index === draft.items.length - 1} onClick={() => moveItem(index, 1)}>向外一层</Button>
                <Button onClick={() => updateItems(draft.items.filter(item => item.revisionId !== revision.id))}>移除单品</Button>
              </Menu> : null}
            </article>)}
            {draft.items.length !== selected.length ? <Notice action={canEdit && <Button onClick={() => updateItems(selected.map(item => item.entry))}>移除已失效单品</Button>}>
              有单品已不可用，请核对搭配。
            </Notice> : null}
            {selected.length ? <div className={styles.outfitActions}>
              <Button variant="ghost" onClick={() => { setFilter("all"); openTab("closet"); }}>
                <FittingIcon name="add" size={15} />打开项目衣橱
              </Button>
              <Button variant="ghost" disabled={!canEdit || Boolean(busy) || !fullSelection}
                onClick={() => { setNotice(null); setSaveAsNew(false); setSetName(draft.name); }}>保存套装</Button>
              {asset && front ? <Button variant="ghost" disabled={!canEdit || Boolean(busy) || !room.capabilities.front}
                onClick={() => tryOn(front.id)}>重新试穿</Button> : null}
            </div> : null}
          </TabPanel>
          <TabPanel tabsId={tabsId} value="closet" activeValue={tab}>
            <FittingCategoryBar value={filter} total={filter === "sets" ? room.outfits.length : visibleItems.length} onChange={setFilter} />
            <div className={styles.closetTools}>
              <button className={styles.setsToggle} type="button" aria-pressed={filter === "sets"}
                onClick={() => setFilter(filter === "sets" ? "all" : "sets")}>已存套装 <span>{room.outfits.length}</span></button>
              <Button variant="ghost" onClick={openAdd} disabled={!canEdit || Boolean(busy)}>
                <FittingIcon name="add" size={15} />添加单品
              </Button>
            </div>
            {filter === "sets" ? <div className={styles.sets}>
              {room.outfits.length ? room.outfits.map(outfit => <button type="button" key={outfit.id} className={styles.set}
                aria-pressed={draft.outfit?.id === outfit.id} disabled={!canEdit} onClick={() => pickSet(outfit)}>
                <strong>{outfit.name}</strong><span>{outfit.currentSnapshot.items.length} 件</span>
              </button>) : <p className={styles.muted}>还没有保存的套装。</p>}
            </div> : <div className={styles.closetGrid}>
              {visibleItems.map(item => <GarmentTile key={item.id} revision={item.currentRevision} disabled={!canEdit}
                selected={draft.items.some(entry => entry.revisionId === item.currentRevision.id)} onPick={pickItem} />)}
              {!visibleItems.length && <p className={styles.muted}>{filter === "all" ? "衣橱还没有单品" : "该品类暂无单品"}</p>}
            </div>}
          </TabPanel>
          <TabPanel tabsId={tabsId} value="models" activeValue={tab}>
            {model ? <FittingModelShelf accountId={accountId} defaultModel={room.defaultModel} presetModels={room.presetModels} model={model}
              canEdit={canEdit} busy={busy} onPick={next => report(chooseModel(next))}
              onChooseImage={() => setPicker({ usage: "model" })} onUpload={uploadModel} onSave={saveModel}
              onArchive={id => report(exclusive("archive-model", async () => {
                await fittingRoomApi.archiveModel(id, key("archive", { id }));
                await queryClient.invalidateQueries({ queryKey: ["fitting-models", accountId] });
              }))} /> : <Button disabled={!canEdit} onClick={() => report(chooseModel({ kind: "default" }))}>使用默认模特</Button>}
          </TabPanel>
        </div>
        </div>
        <div className={styles.actions}>
          <div className={styles.actionDetails}>
            {notice && setName === null ? <Notice tone={notice.error ? "error" : "success"} onClose={() => setNotice(null)}>{notice.text}</Notice> : null}
            {fullSelection && !status && !failedFront && !frontLookup.isError && model && !unavailable && (
              <div className={styles.selectionSummary} role="status">
                <span>{model.name}</span>
                <span>已选 {selected.length} 件单品</span>
              </div>
            )}
            {frontLookup.isError && fullSelection ? <Notice tone="error" action={<Button onClick={() => void frontLookup.refetch()}>重试读取</Button>}>
              {userFacingError(frontLookup.error, "试穿状态暂未读取。")}
            </Notice> : null}
            {failedFront ? <p className={styles.taskIssue} role="alert">{front.error ?? "正面试穿尚未完成，请重试。"}</p> : null}
            {orbit?.error && !inOrbit ? <p className={styles.taskIssue} role="alert">{orbit.error}</p> : null}
            {unavailable && fullSelection ? <p className={styles.muted}>
              {asset ? "360° 展示暂不可用。" : "正面试穿暂不可用。"}
            </p> : null}
            {status && <div className={styles.resultRow}>
              <span className={styles.status} role="status">{status}</span>
              {asset && !inOrbit && <button type="button" className={styles.compare} aria-pressed={showReference}
                onClick={() => setView(showReference ? null : { kind: "reference", id: asset.assetId })}>
                对比模特参考图
              </button>}
            </div>}
            {savedTryOn && !readyOrbitId && draft.tryOnId !== savedTryOn.tryOnId ? <button type="button"
              className={styles.compare} disabled={Boolean(busy)} onClick={openSavedTryOn}>
              查看已有 360° 展示
            </button> : null}
          </div>
          <Button variant="primary" className={styles.primary} onClick={mainAction}
            disabled={inOrbit || orbit?.status === "ready" && !isFitting(front) ? false
              : !canEdit || Boolean(busy) || Boolean(draft.items.length && (
                !fullSelection || !model || loadingCombination || frontLookup.isError || unavailable ||
                isFitting(front) || orbitPending || orbit?.status === "needs_attention" && !canRecheck
              ))}
            loading={busy === "front" || busy === "orbit" || isFitting(front) || orbitPending}>
            {!draft.items.length && !inOrbit ? <FittingIcon name="add" size={18} /> : null}
            {mainLabel}
          </Button>
        </div>
      </aside>
    </section>
    {picker && canEdit ? <FittingMediaPicker accountId={accountId} projectId={projectId} usage={picker.usage}
      initial={picker.initial} busy={Boolean(busy)} onClose={closePicker} onGarment={addSource} onModel={chooseModel} /> : null}
    {layering ? <Dialog label="如何加入这件单品" className={styles.compactDialog} onClose={() => setLayering(null)}>
      <DialogHeading title="如何加入这件单品" icon={<FittingIcon name="hanger" size={25} />} onClose={() => setLayering(null)} />
      <DialogBody><p className={styles.dialogText}>搭配中已有与「{layering.item.name}」同类的单品。</p></DialogBody>
      <DialogFooter><Button onClick={() => addToDraft(layering.item, [], true)}>保留并叠穿</Button>
        <Button variant="primary" onClick={() => addToDraft(layering.item, layering.replace)}>替换同类单品</Button></DialogFooter>
    </Dialog> : null}
    {setName !== null ? <Dialog label="保存套装" className={styles.compactDialog} busy={Boolean(busy)} onClose={closeOutfitSave}>
      <DialogHeading title="保存套装" icon={<FittingIcon name="hanger" size={25} />}
        busy={Boolean(busy)} onClose={closeOutfitSave} />
      <DialogBody>
        <Field label="套装名称"><Input value={setName} maxLength={120} disabled={Boolean(busy)} onChange={event => setSetName(event.target.value)} /></Field>
        {notice?.error ? <Notice tone="error">{notice.text}</Notice> : null}
      </DialogBody>
      <DialogFooter>{draft.outfit && !saveAsNew ? <Button disabled={Boolean(busy)}
        onClick={() => { setSaveAsNew(true); setNotice(null); }}>另存为新套装</Button> : null}
        <Button variant="primary" disabled={!canEdit || !setName.trim() || Boolean(busy)} loading={busy === "save-set"} onClick={saveOutfit}>
          {saveAsNew ? "保存新套装" : "保存"}
        </Button></DialogFooter>
    </Dialog> : null}
  </>;
}
