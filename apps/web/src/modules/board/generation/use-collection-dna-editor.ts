"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushWorkspaceDrafts, registerDraftFlush } from "../../../components/drafts/draft-repository";
import { privateRequestSignal } from "../../auth/private-fetch";
import { saveBlob } from "../workflow/image-workspace-api";
import { fetchCollection, updateCollectionDna } from "./collection-api";
import { mergeCollectionDna, rememberUnconfirmedDna, type DnaChoices } from "./collection-dna-merge";
import { validateCollectionDnaTerms } from "./collection-dna-validation";
import type { CollectionDna } from "./collection-types";

export type DnaSaveState = "error" | "saved" | "saving" | "unsaved";
type Review = { base: CollectionDna; server: CollectionDna; uncertain: CollectionDna | undefined };
const readOnlyMessage = "当前系列已转为只读，本页修改仍可下载为副本。";
const SAVE_REQUEST_TIMEOUT_MS = 20_000;

function signature(dna: CollectionDna | null) {
  if (!dna) return "";
  return JSON.stringify([
    dna.fabrics, dna.locks.fabrics, dna.locks.moodWords, dna.locks.palette, dna.locks.silhouettes,
    dna.moodWords, dna.palette.map(color => [color.hex.toUpperCase(), color.name]),
    dna.referenceFileIds, dna.signatureDetails, dna.silhouettes,
  ]);
}

function isOlder(snapshot: CollectionDna, known: CollectionDna) {
  const previous = Date.parse(known.updatedAt), next = Date.parse(snapshot.updatedAt);
  if (!Number.isFinite(previous)) return false;
  if (!Number.isFinite(next) || next < previous) return true;
  // Expiration is computed on read. It can advance without a database write;
  // all other extraction transitions, including explicit retries, get a new version.
  return next === previous && snapshot.extractionStatus !== known.extractionStatus &&
    !(known.extractionStatus === "running" && snapshot.extractionStatus === "unconfirmed");
}

export function useCollectionDnaEditor(collectionId: string, canEdit: boolean) {
  const [draft, setDraft] = useState<CollectionDna | null>(null);
  const [serverDna, setServerDna] = useState<CollectionDna | null>(null);
  const [saveState, setSaveState] = useState<DnaSaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveDenied, setSaveDenied] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const current = useRef<CollectionDna | null>(null);
  const accepted = useRef<CollectionDna | null>(null);
  const observed = useRef<CollectionDna | null>(null);
  const submitted = useRef<CollectionDna | undefined>(undefined);
  const lastSaved = useRef<string | null>(null);
  const uncertain = useRef<CollectionDna | undefined>(undefined);
  const pendingReview = useRef<Review | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const flight = useRef<Promise<void> | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const writable = useRef(canEdit);
  useLayoutEffect(() => { writable.current = canEdit; }, [canEdit]);
  useLayoutEffect(() => {
    const owner = new AbortController();
    lifetime.current = owner;
    return () => {
      owner.abort(); window.clearTimeout(timer.current);
      flight.current = null; lifetime.current = null;
      current.current = null; accepted.current = null; observed.current = null;
      submitted.current = undefined; uncertain.current = undefined; pendingReview.current = null;
    };
  }, [collectionId]);

  // An unresolved review also advances the newest known server version even
  // though the merge baseline must stay at the designer's last accepted edit.
  const observe = useCallback((value: CollectionDna) => {
    if (observed.current && isOlder(value, observed.current)) return false;
    observed.current = value;
    setServerDna(value);
    return true;
  }, []);

  const loadDna = useCallback((value: CollectionDna) => {
    if (!observe(value)) return;
    accepted.current = value; lastSaved.current = signature(value); current.current = value;
    uncertain.current = undefined; pendingReview.current = null;
    setDraft(value); setReview(null); setSaveDenied(false); setSaveError(null); setSaveState("saved");
  }, [observe]);

  /** Merge a polled extraction result without replacing edits made in this tab. */
  const receiveServerDna = useCallback((server: CollectionDna) => {
    const local = current.current;
    const base = accepted.current;
    if (!local || !base) return false;
    const known = observed.current;
    if (known && server.updatedAt === known.updatedAt && server.extractionStatus === known.extractionStatus) return false;
    if (!observe(server)) return false;
    const possibleWrite = submitted.current ? rememberUnconfirmedDna(base, uncertain.current, submitted.current) : uncertain.current;
    const merged = mergeCollectionDna(base, local, server, {}, possibleWrite);
    if (merged.conflicts.length) {
      pendingReview.current = { base, server, uncertain: possibleWrite };
      setReview(pendingReview.current);
      setSaveState("error");
      setSaveError("自动提取结果已到达。请核对服务器结果与本页修改后再保存。");
      return false;
    }
    accepted.current = server;
    lastSaved.current = signature(server);
    current.current = merged.value;
    pendingReview.current = null;
    setDraft(merged.value);
    setReview(null);
    setSaveError(null);
    setSaveState(signature(merged.value) === signature(server) ? "saved" : "unsaved");
    return true;
  }, [observe]);

  const flushDna = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current);
    if (flight.current) return flight.current;
    if (pendingReview.current) return Promise.reject(new Error("请先核对系列 DNA 的并发修改。"));
    if (!current.current || signature(current.current) === lastSaved.current || !lifetime.current) return Promise.resolve();
    if (!writable.current) {
      setSaveState("error"); setSaveError(readOnlyMessage);
      return Promise.reject(new Error(readOnlyMessage));
    }
    setSaveState("saving"); setSaveError(null);
    const signal = privateRequestSignal(lifetime.current.signal);
    const saveLatest = async () => {
      let rebased = false;
      try {
        let snapshot = current.current;
        while (snapshot && signature(snapshot) !== lastSaved.current) {
          signal.throwIfAborted();
          if (!writable.current) throw new Error(readOnlyMessage);
          const base = accepted.current;
          if (!base) return;
          const fieldError = Object.values(validateCollectionDnaTerms(snapshot))[0];
          if (fieldError) throw new Error(fieldError);
          let saved: CollectionDna;
          try {
            submitted.current = snapshot;
            const write = AbortSignal.any([signal, AbortSignal.timeout(SAVE_REQUEST_TIMEOUT_MS)]);
            saved = await updateCollectionDna(collectionId, {
              ...(base.updatedAt ? { expectedUpdatedAt: base.updatedAt } : {}),
              fabrics: snapshot.fabrics, locks: snapshot.locks, moodWords: snapshot.moodWords,
              palette: snapshot.palette, referenceFileIds: snapshot.referenceFileIds,
              signatureDetails: snapshot.signatureDetails, silhouettes: snapshot.silhouettes,
            }, write);
            write.throwIfAborted();
          } catch (cause) {
            signal.throwIfAborted();
            if (!(cause instanceof Error && "code" in cause && cause.code === "COLLECTION_DNA_VERSION_CONFLICT")) {
              const status = cause instanceof Error && "status" in cause ? cause.status : undefined;
              if (status === 403) setSaveDenied(true);
              if (typeof status !== "number" || status >= 500) {
                uncertain.current = rememberUnconfirmedDna(base, uncertain.current, snapshot);
                lastSaved.current = null;
              }
              throw cause;
            }
            submitted.current = undefined; // A 409 confirms this write was rejected.
            lastSaved.current = null;
            const read = AbortSignal.any([signal, AbortSignal.timeout(SAVE_REQUEST_TIMEOUT_MS)]);
            const latest = await fetchCollection(collectionId, read);
            read.throwIfAborted();
            if (latest.id !== collectionId || !current.current || !latest.dna.updatedAt) throw new Error("未能核对当前系列的保存版本，请重试。");
            const server = observe(latest.dna) ? latest.dna : observed.current;
            if (!server || !accepted.current) throw new Error("未取得系列的最新保存版本。");
            const mergeBase = accepted.current;
            const merged = mergeCollectionDna(mergeBase, current.current, server, {}, uncertain.current);
            if (merged.conflicts.length) {
              pendingReview.current = { base: mergeBase, server, uncertain: uncertain.current };
              setReview(pendingReview.current);
              throw new Error("本页与已保存版本修改了相同的设计要点，请核对后保存。");
            }
            accepted.current = server; lastSaved.current = signature(server); uncertain.current = undefined;
            pendingReview.current = null; setReview(null);
            snapshot = merged.value; current.current = snapshot; setDraft(snapshot);
            if (rebased && signature(snapshot) !== lastSaved.current) throw new Error("系列仍在更新，本页修改已保留，请重试保存。");
            rebased = true;
            continue;
          } finally {
            submitted.current = undefined;
          }
          signal.throwIfAborted();
          if (observe(saved)) {
            accepted.current = saved; uncertain.current = undefined; lastSaved.current = signature(saved);
            pendingReview.current = null; setReview(null);
            if (signature(current.current) === signature(snapshot)) { current.current = saved; setDraft(saved); }
          } else if (pendingReview.current) {
            throw new Error("已有更新的服务器版本，请先核对本页修改。");
          } else if (base === accepted.current && signature(current.current) !== lastSaved.current) {
            // No newer baseline to retry against. Replaying the same PATCH would loop.
            throw new Error("保存回执早于当前版本，本页修改已保留，请重试保存。");
          }
          snapshot = current.current;
        }
        setSaveDenied(false); setSaveState("saved");
      } catch (cause) {
        const error = cause && typeof cause === "object" && "name" in cause && cause.name === "TimeoutError"
          ? new Error("系列资料保存状态仍待确认，本页修改已保留，请重试。") : cause;
        if (!signal.aborted) {
          setSaveState("error"); setSaveError(error instanceof Error ? error.message : "DNA 自动保存失败");
        }
        throw error;
      }
    };
    const work = saveLatest().finally(() => { if (flight.current === work) flight.current = null; });
    flight.current = work;
    return work;
  }, [collectionId, observe]);

  const scheduleSave = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!writable.current || !current.current || flight.current || pendingReview.current) return;
    if (signature(current.current) === lastSaved.current) { setSaveState("saved"); return; }
    setSaveState("unsaved");
    timer.current = window.setTimeout(() => { void flushDna().catch(() => undefined); }, 350);
  }, [flushDna]);
  useEffect(() => { if (canEdit) scheduleSave(); else window.clearTimeout(timer.current); }, [canEdit, scheduleSave]);
  useEffect(() => registerDraftFlush(flushDna), [flushDna]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (current.current && signature(current.current) !== lastSaved.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // Only an actual edit schedules autosave. Applying a server response or rebasing
  // after a conflict cannot silently restart an exhausted automatic retry.
  const changeDna = (edit: CollectionDna | ((value: CollectionDna) => CollectionDna | null)) => {
    if (!writable.current || !current.current) return false;
    const next = typeof edit === "function" ? edit(current.current) : edit;
    if (!next) return false;
    current.current = next; setDraft(next); setSaveError(null);
    if (pendingReview.current && !flight.current) setSaveState("unsaved");
    scheduleSave();
    return true;
  };
  const resolveDna = (choices: DnaChoices) => {
    const pending = pendingReview.current;
    if (!pending || !current.current || !writable.current) return;
    const merged = mergeCollectionDna(pending.base, current.current, pending.server, choices, pending.uncertain);
    if (merged.conflicts.length) return;
    loadDna(pending.server);
    current.current = merged.value; setDraft(merged.value);
    void flushDna().catch(() => undefined);
  };
  const discardDna = () => {
    const known = pendingReview.current?.server ?? accepted.current;
    if (known) loadDna(known);
  };
  const backupDna = (collectionName: string) => {
    if (!current.current) return;
    const contents = { collectionId, collectionName, dna: current.current };
    saveBlob(new Blob([JSON.stringify(contents, null, 2)], { type: "application/json" }), `系列设计要点-${collectionId}.json`);
  };
  const flushForExit = async () => {
    try { await flushDna(); await flushWorkspaceDrafts(); return true; }
    catch { if (lifetime.current) setSaveError("当前修改尚未保存，请重试关闭或切换系列。"); return false; }
  };
  return { draft, serverDna, saveState, saveError, review, readOnlyPending: (!canEdit || saveDenied) && saveState !== "saved",
    loadDna, receiveServerDna, changeDna, flushDna, flushForExit, resolveDna, discardDna, backupDna };
}
