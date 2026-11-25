"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useSerialPolling } from "../../use-serial-polling";
import { createExport, fetchExportJob, invalidateExport, type ExportAspect, type ExportFormat, type ExportJob, type ExportQuality, type ExportSource } from "./export-api";
import { userFacingError } from "../../../components/user-facing-error";

export const EXPORT_ASPECTS = [
  { value: "original", label: "原图比例" }, { value: "square", label: "1:1" },
  { value: "landscape", label: "16:9" }, { value: "portrait", label: "9:16" },
] as const;

interface BatchItem {
  aspect: ExportAspect;
  key: string;
  id?: string;
  job?: ExportJob;
  sending?: boolean;
  error?: string;
}
interface ExportBatch { format: ExportFormat; quality: ExportQuality; items: BatchItem[] }

function restore(key: string): ExportBatch | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as ExportBatch | null;
    if (!saved || !["png", "jpg", "webp", "pdf"].includes(saved.format) ||
        !["standard", "high"].includes(saved.quality) || saved.items.length !== EXPORT_ASPECTS.length) return null;
    const items = EXPORT_ASPECTS.map(({ value }, index) => {
      const item = saved.items[index];
      if (item?.aspect !== value || typeof item.key !== "string" || !item.key ||
          (item.id !== undefined && typeof item.id !== "string")) throw new Error();
      return { aspect: value, key: item.key, ...(item.id ? { id: item.id } : {}) };
    });
    return { format: saved.format, quality: saved.quality, items };
  } catch { return null; }
}

const needsStatus = (item: BatchItem): item is BatchItem & { id: string } =>
  typeof item.id === "string" && (!item.job || item.job.status === "queued" || item.job.status === "running");

function storeBatch(storageKey: string, batch: ExportBatch | null) {
  try {
    if (batch) sessionStorage.setItem(storageKey, JSON.stringify({
      format: batch.format, quality: batch.quality,
      items: batch.items.map(({ aspect, key, id }) => ({ aspect, key, id })),
    }));
    else sessionStorage.removeItem(storageKey);
  } catch { /* Mounted views retain request identities in memory. */ }
}
const RECEIPT = "fashion:export-batch-receipt";
type Receipt = { scope: string; key: string; job: ExportJob };

export function useExportBatch(scope: string, source: ExportSource) {
  const storageKey = `fashion:export-batch:${scope}`;
  const [batch, setBatch] = useState<ExportBatch | null>(() => source.type === "asset" ? restore(storageKey) : null);
  const current = useRef(batch);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  function publish(next: ExportBatch | null, persist: boolean) {
    if (!live.current) return;
    current.current = next;
    setBatch(next);
    if (persist) storeBatch(storageKey, next);
  }
  function update(key: string, patch: Partial<BatchItem>, persist = false) {
    const active = current.current;
    if (active?.items.some(item => item.key === key)) {
      publish({ ...active, items: active.items.map(item => item.key === key ? { ...item, ...patch } : item) }, persist);
    }
  }
  const receive = useEffectEvent((event: Event) => {
    const receipt = (event as CustomEvent<Receipt>).detail;
    if (receipt.scope === scope) update(receipt.key, { id: receipt.job.id, job: receipt.job, sending: false, error: "" }, true);
  });
  useEffect(() => {
    window.addEventListener(RECEIPT, receive);
    return () => window.removeEventListener(RECEIPT, receive);
  }, []);
  async function send(batch: ExportBatch, item: BatchItem) {
    update(item.key, { sending: true, error: "" });
    try {
      const job = await createExport(source, batch.format, batch.quality, item.aspect, item.key);
      if (live.current) update(item.key, { id: job.id, job, sending: false }, true);
      else {
        // Closing the panel leaves admitted work running. Merge the late ID into
        // the matching intent, without recreating an explicitly discarded batch.
        const saved = restore(storageKey);
        const row = saved?.items.find(row => row.key === item.key);
        if (saved && row) { row.id = job.id; storeBatch(storageKey, saved); }
        window.dispatchEvent(new CustomEvent<Receipt>(RECEIPT, { detail: { scope, key: item.key, job } }));
      }
    } catch (reason) {
      if (!current.current?.items.find(row => row.key === item.key)?.id)
        update(item.key, { sending: false, error: userFacingError(reason, "未收到提交回执，请重试确认。") });
    }
  }
  function start(format: ExportFormat, quality: ExportQuality) {
    if (source.type !== "asset" || current.current) return;
    const items = EXPORT_ASPECTS.map(({ value }) => ({ aspect: value, key: crypto.randomUUID() }));
    const next = { format, quality, items };
    publish(next, true);
    for (const item of items) void send(next, item);
  }
  function retry(aspect: ExportAspect) {
    const active = current.current;
    let item = active?.items.find(item => item.aspect === aspect);
    if (!active || !item || item.sending) return;
    if (item.id) {
      if (item.job?.status !== "failed" && item.job?.status !== "expired") return;
      const replacement = { aspect, key: crypto.randomUUID() };
      publish({ ...active, items: active.items.map(row => row === item ? replacement : row) }, true);
      item = replacement;
    }
    void send(active, item);
  }
  const poll = useSerialPolling(scope, Boolean(batch?.items.some(needsStatus)), 1000, async signal => {
    const pending = current.current?.items.filter(needsStatus) ?? [];
    const reads = await Promise.allSettled(pending.map(async item => {
      const job = await fetchExportJob(item.id, signal);
      signal.throwIfAborted();
      if (job.id !== item.id || job.aspect !== item.aspect) throw new Error("任务记录与当前比例不一致");
      update(item.key, { job, error: "" });
    }));
    signal.throwIfAborted();
    let incomplete = false;
    reads.forEach((result, index) => {
      const item = pending[index];
      if (result.status === "rejected" && item) {
        incomplete = true;
        update(item.key, { error: "进度暂时无法读取" });
      }
    });
    if (incomplete) throw new Error("部分任务进度暂时无法读取");
  });
  function expire(id: string, error: ExportJob["error"] = null) {
    const item = current.current?.items.find(row => row.id === id);
    if (item?.job) update(item.key, { job: invalidateExport(item.job, error) });
  }
  const awaitingConfirmation = Boolean(batch?.items.some(item => item.sending || (needsStatus(item) && !item.error)));
  return { batch, start, retry, expire, awaitingConfirmation, refresh: poll.retry, clear: () => publish(null, true) };
}
