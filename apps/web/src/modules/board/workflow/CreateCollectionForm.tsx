"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, ImagePreview, Input, Notice } from "../../../components/ui";
import { UploadFeedbackPreview, useUploadFeedback } from "../../../components/interactions/use-upload-feedback";
import { PicturePreview } from "../../../components/interactions/picture-preview";
import { userFacingError } from "../../../components/user-facing-error";
import { privateRequestSignal } from "../../auth/private-fetch";
import { AssetPicker, type StudioAsset } from "../../studio/studio-ui";
import { clearSeriesIntent, pendingSeriesIntent, submittedSeriesName, submitSeriesIntent, type SeriesIntent } from "../../studio/collection-view-preference";
import { completeUpload, imageMimeType, putOriginal, signImageUpload, validateImage, waitForThumbnail } from "../file-upload-api";
import { collectionForHero, CollectionApiError, createCollection, importDesignAsset, type HeroSeries } from "../generation/collection-api";
import type { CollectionDetail } from "../generation/collection-types";
import styles from "./workflow-project-panels.module.css";

type Owner = { hero: string; series: HeroSeries | null };
type LocalImage = { file: File; url: string | undefined };

type CreateCollectionProps = {
  projectId: string; accountId: string | undefined; assets: readonly StudioAsset[]; initialHero?: string | undefined;
  active: boolean; onOpen: (id: string, admission?: CollectionDetail) => void; onBack: () => void;
};
export function CreateCollectionForm(props: CreateCollectionProps) {
  return <CollectionFormSession key={JSON.stringify([props.accountId, props.projectId, props.initialHero])} {...props} />;
}

function CollectionFormSession({ projectId, accountId, assets, active, initialHero, onOpen, onBack }: CreateCollectionProps) {
  const [initialIntent] = useState(() => {
    const previous = pendingSeriesIntent(accountId, projectId);
    return initialHero && previous?.hero !== initialHero ? null : previous;
  });
  const [pending, setPending] = useState(initialIntent);
  const [hero, setHero] = useState(initialHero || pending?.hero || assets[0]?.id || "");
  const [name, setName] = useState("");
  const [nameReady, setNameReady] = useState(!initialIntent?.receipt);
  const [missingName, setMissingName] = useState(false);
  const editedName = useRef(false);
  const [local, setLocal] = useState<LocalImage | null>(null);
  const [importedName, setImportedName] = useState("");
  const [owner, setOwner] = useState<Owner | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [lookupError, setLookupError] = useState("");
  const [denied, setDenied] = useState(false);
  const [zoom, setZoom] = useState<{ element: HTMLButtonElement; keyboard: boolean } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const flight = useRef(false);
  const visible = useRef(active);
  useLayoutEffect(() => { visible.current = active; }, [active]);
  const uploader = useUploadFeedback();
  const fileInput = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const compositionEnd = useRef(-Infinity);
  const known = owner?.hero === hero && !local ? owner : null;
  const chosen = assets.find(asset => asset.id === hero);
  const original = local ? local.url : chosen?.url ?? (hero && (importedName || known) && !denied ? `/api/design-assets/${encodeURIComponent(hero)}/content` : undefined);
  const preview = local ? local.url : chosen?.thumbnailUrl ?? original;
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); };
  }, []);
  useEffect(() => () => { if (local?.url) URL.revokeObjectURL(local.url); }, [local]);
  useEffect(() => {
    if (!initialIntent?.receipt) return;
    const controller = new AbortController();
    const signal = privateRequestSignal(controller.signal);
    void submittedSeriesName(accountId, projectId, initialIntent).then(submitted => {
      if (signal.aborted) return;
      if (!editedName.current) {
        if (submitted === null) setMissingName(true);
        else setName(submitted);
      }
      setNameReady(true);
    });
    return () => controller.abort();
  }, [accountId, projectId, initialIntent]);
  useEffect(() => {
    if (!active || !hero || local) return;
    const controller = new AbortController();
    void collectionForHero(projectId, hero, AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])).then(series => {
      if (!controller.signal.aborted) { setOwner({ hero, series }); setLookupError(""); setDenied(false); }
    }, cause => {
      if (!controller.signal.aborted) {
        setOwner(null);
        setDenied(cause instanceof CollectionApiError && [401, 403, 404].includes(cause.status ?? 0));
        setLookupError(userFacingError(cause, "暂时无法核对这张核心款是否已有系列。"));
      }
    });
    return () => controller.abort();
  }, [projectId, hero, local, attempt, active]);

  function select(id: string, file: LocalImage | null) {
    if (id === hero && !local && !file) return;
    if (pending) clearSeriesIntent(accountId, projectId, pending.hero, pending.receipt);
    editedName.current = true; setNameReady(true); setMissingName(false);
    setPending(null); setOwner(null); setError(""); setLookupError(""); setDenied(false); uploader.clear();
    setHero(id); setLocal(file); setImportedName("");
  }
  async function submit() {
    if (!lifetime.current || flight.current || denied || (!local && !hero)) return;
    if (known?.series) {
      if (pending) clearSeriesIntent(accountId, projectId, hero, pending.receipt);
      onOpen(known.series.id);
      return;
    }
    if (!nameReady) return;
    const signal = privateRequestSignal(lifetime.current.signal);
    flight.current = true; setBusy(true); setError("");
    const upload = local ? uploader.start(local.file) : null;
    let id = hero, requested = false;
    let submitted: SeriesIntent | null = null;
    try {
      if (upload && local) {
        const transport = AbortSignal.any([upload.signal, signal]);
        const signed = await signImageUpload(projectId, local.file, transport);
        upload.stage(signed.upload ? "uploading" : "processing");
        let processing = signed.file;
        if (signed.upload) {
          await putOriginal(signed.upload, local.file, { signal: transport, onProgress: upload.onProgress });
          upload.stage("processing");
          processing = await completeUpload(signed.file.id, transport);
        }
        const ready = await waitForThumbnail(signed.file.id, processing, 60_000, transport);
        upload.stage("adding");
        const asset = await importDesignAsset(projectId, ready.id, transport);
        transport.throwIfAborted();
        id = asset.id; setImportedName(local.file.name); setHero(id); setLocal(null);
        upload.done(ready.thumbnail256Url ?? ready.thumbnail1024Url);
      }
      signal.throwIfAborted();
      submitted = await submitSeriesIntent(accountId, projectId, id, name.trim());
      signal.throwIfAborted();
      setPending(submitted); requested = true;
      const series = await createCollection(id, undefined, { projectId, name: name.trim(), signal, deferExtraction: true });
      signal.throwIfAborted();
      if (!series.id || series.projectId !== projectId || series.hero.assetId !== id) throw new Error("未取得当前核心款的建立回执，请核对原系列。");
      clearSeriesIntent(accountId, projectId, id, submitted.receipt);
      if (visible.current) onOpen(series.id, series);
      else { setPending(null); setOwner({ hero: id, series: { id: series.id, name: series.name, projectId, heroAssetId: id } }); }
    } catch (cause) {
      if (!requested) upload?.fail();
      if (signal.aborted || upload?.signal.aborted) return;
      if (requested && cause instanceof CollectionApiError && [400, 403, 404, 409, 422].includes(cause.status ?? 0)) {
        if (submitted) clearSeriesIntent(accountId, projectId, id, submitted.receipt);
        setPending(null);
      }
      if (requested) { setOwner(null); setAttempt(value => value + 1); }
      setError(userFacingError(cause, requested ? "建立结果尚未确认，请先核对原核心款。" : "核心款图片暂时无法导入，请重试。"));
    } finally {
      flight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const label = local?.file.name || importedName || chosen?.name || (chosen ? `设计图片 ${assets.indexOf(chosen) + 1}` : "所选设计图");
  return <section className={styles.create} aria-label="建立系列">
    <header className={styles.heading}><h2 tabIndex={-1} data-series-create-heading>建立系列</h2><Button size="small" variant="ghost" onClick={onBack}>返回系列列表</Button></header>
      <div className={styles.heroChoice}>
        <div className={styles.heroStage}>{preview && !denied ? <button type="button" aria-label="放大核心款" onClick={event => {
          setZoom({ element: event.currentTarget, keyboard: event.detail === 0 });
        }}><ImagePreview src={preview} alt={`核心款：${label}`} fit="contain" retryable={false} /></button> :
          <span>{local ? "上传后生成预览" : "待选择核心款"}</span>}</div>
        <div className={styles.heroInfo}><span className={styles.meta}>核心款</span><strong>{hero || local ? label : "选择核心款图片"}</strong>
          <div className={styles.actions}>
            {assets.length > 0 && <AssetPicker label="选择系列核心款" max={1} assets={assets} disabled={busy}
              selected={chosen && !local ? [chosen.id] : []} onChange={ids => select(ids[0] ?? "", null)}
              renderControl={({ openPicker }) => <Button type="button" size="small" disabled={busy} onClick={openPicker}>选择项目设计图</Button>} />}
            <Button type="button" size="small" disabled={busy} onClick={() => fileInput.current?.click()}>选择本机图片</Button>
            <input hidden ref={fileInput} aria-label="本机核心款图片" type="file" accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
              onChange={event => {
                const file = event.target.files?.[0]; event.target.value = "";
                if (!file) return;
                const problem = validateImage(file);
                if (problem) { setError(problem); return; }
                const url = ["image/heic", "image/heif"].includes(imageMimeType(file)) ? undefined : URL.createObjectURL(file);
                select("", { file, url });
              }} />
          </div>
        </div>
      </div>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      {known?.series ? <p className={styles.meta}>这张核心款已用于《{known.series.name}》。</p> :
        <label className={styles.nameField}>系列名称（选填）
          <Input value={name} maxLength={80} disabled={busy} placeholder="例如 春夏城市通勤" onChange={event => {
            editedName.current = true; setName(event.target.value); setNameReady(true); setMissingName(false);
          }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; compositionEnd.current = performance.now(); }}
            onKeyDown={event => {
              if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
                performance.now() - compositionEnd.current < 200)) event.preventDefault();
            }} />
        </label>}
      {lookupError && <Notice tone="warning" action={<Button type="button" size="small" onClick={() => { setLookupError(""); setAttempt(value => value + 1); }}>重新核对</Button>}>{lookupError} {denied ? "请选择可访问的项目设计图。" : "若已有系列，建立时会打开原系列。"}</Notice>}
      {pending && !known?.series && !busy && <Notice tone="info">{missingName
        ? "未能读回上次提交的系列名称。请核对名称后重试，留空将使用项目默认名称。"
        : "上次建立请求尚待核对。若已受理，将打开原系列；若未受理，确认后按当前名称建立。"}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <UploadFeedbackPreview preview={uploader.preview} onCancel={uploader.preview?.stage === "adding" ? undefined : uploader.cancel} />
      <div className={styles.actions}><Button type="submit" variant="primary" loading={busy}
        disabled={denied || !known?.series && !nameReady || !hero && !local || Boolean(hero && !local && !known && !lookupError)}>{busy ? "正在建立…" : hero && !local && !known && !lookupError ? "正在核对核心款…" : known?.series ? "打开已有系列" : pending ? "确认原建立请求" : "建立系列"}</Button></div>
    </form>
    {zoom && original && !denied && <PicturePreview pictures={[{ id: hero || "local", name: label, src: original }]} initialIndex={0}
      sourceElement={zoom.element} keyboardOpened={zoom.keyboard} onClose={() => setZoom(null)} />}
  </section>;
}
