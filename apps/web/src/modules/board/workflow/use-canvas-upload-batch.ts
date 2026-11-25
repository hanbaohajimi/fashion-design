"use client";

import { useEffect, useRef, useState } from "react";
import { canvasCommandSchema, type CanvasCommand } from "@fashion/shared";
import { privateRequestSignal } from "../../auth/private-fetch";

type UploadCommand = Extract<CanvasCommand, { type: "import_reference_image" | "import_reference_video" | "place_canvas_material" }>;

interface UploadCheckpoint {
  file?: File | undefined;
  fileId?: string | undefined;
  putPending?: boolean;
  command?: UploadCommand | undefined;
  nodeId?: string;
}
export interface CanvasUploadRow extends UploadCheckpoint {
  id: string;
  name: string;
  size: number;
  modified: number;
  mime: string;
  done?: boolean;
  skipped?: boolean;
  error?: string | undefined;
}
export interface CanvasUploadAttempt {
  row: CanvasUploadRow;
  signal: AbortSignal;
  progress: (percent: number) => void;
  save: (checkpoint: UploadCheckpoint) => void;
}
export type CanvasUploadCache = Map<string, CanvasUploadRow[]>;
export type CanvasUploadBatch = ReturnType<typeof useCanvasUploadBatch>;

const needsFile = (row: CanvasUploadRow) => !row.done && !row.skipped && !row.file && !row.nodeId &&
  (row.putPending || !row.fileId && !row.command);

function storedRows(key: string) {
  try {
    const rows: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows.filter((row): row is CanvasUploadRow => {
      if (!row || typeof row !== "object" || typeof row.id !== "string" || !row.id || typeof row.name !== "string" ||
        !Number.isSafeInteger(row.size) || row.size < 0 || !Number.isFinite(row.modified) || typeof row.mime !== "string" ||
        (row.done !== undefined && typeof row.done !== "boolean") || (row.skipped !== undefined && typeof row.skipped !== "boolean") ||
        (row.error !== undefined && typeof row.error !== "string") || (row.putPending !== undefined && typeof row.putPending !== "boolean") ||
        (row.fileId !== undefined && typeof row.fileId !== "string") || (row.nodeId !== undefined && typeof row.nodeId !== "string")) return false;
      if (row.command === undefined) return true;
      const parsed = canvasCommandSchema.safeParse(row.command);
      return parsed.success && ["import_reference_image", "import_reference_video", "place_canvas_material"].includes(parsed.data.type)
        && parsed.data.mutationId === row.id;
    }).map(row => ({ ...row, file: undefined }));
  } catch { return []; }
}

/** Files stay in the owning workspace. Only recovery metadata survives a tab refresh. */
export function useCanvasUploadBatch(key: string | null, cache: CanvasUploadCache | undefined,
  process: (attempt: CanvasUploadAttempt) => Promise<void>, complete?: () => void) {
  const [rows, setRows] = useState<CanvasUploadRow[]>(() => key ? cache?.get(key) ?? storedRows(key) : []);
  const current = useRef(rows);
  const flight = useRef<AbortController | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const [selectionError, setSelectionError] = useState("");
  useEffect(() => () => flight.current?.abort(), []);
  const store = (next: CanvasUploadRow[]) => {
    current.current = next;
    setRows(next);
    if (!key) return;
    if (next.length) cache?.set(key, next); else cache?.delete(key);
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify(next.map(row => ({ ...row, file: undefined }))));
      else sessionStorage.removeItem(key);
    } catch { /* Workspace memory still holds the original request identity. */ }
  };
  const update = (id: string, patch: Partial<CanvasUploadRow>) => {
    store(current.current.map(row => row.id === id ? { ...row, ...patch } : row));
  };
  const run = async () => {
    if (flight.current || !current.current.length) return;
    setSelectionError("");
    const controller = new AbortController();
    const signal = privateRequestSignal(controller.signal);
    flight.current = controller;
    try {
      for (const row of current.current) {
        if (row.done || row.skipped) continue;
        signal.throwIfAborted();
        setActive(row.id); setPercent(0);
        try {
          await process({ row, signal, progress: value => { if (!signal.aborted) setPercent(value); },
            save: checkpoint => { signal.throwIfAborted(); update(row.id, checkpoint); } });
          signal.throwIfAborted();
          update(row.id, { done: true, file: undefined, error: undefined });
        } catch (error) {
          if (!signal.aborted) update(row.id, { error: error instanceof Error ? error.message : "导入尚未完成" });
          return;
        }
      }
      store([]);
      complete?.();
    } finally {
      if (flight.current === controller) flight.current = null;
      if (!signal.aborted) setActive(null);
    }
  };
  const select = (files: readonly File[]) => {
    if (!files.length || flight.current) return;
    if (current.current.length) {
      const missing = current.current.filter(needsFile);
      const matches = new Map<string, File>();
      for (const file of files) {
        const candidates = missing.filter(item => !matches.has(item.id) && item.name === file.name && item.size === file.size);
        const row = missing.length === 1 && files.length === 1 && missing[0]?.fileId ? missing[0]
          : candidates.find(item => item.modified === file.lastModified) ?? (candidates.length === 1 && candidates[0]?.fileId ? candidates[0] : undefined);
        if (row) matches.set(row.id, file);
      }
      if (!matches.size) {
        setSelectionError(missing.length ? "所选文件与待恢复的文件不匹配，请核对名称和原文件。" : "请先继续或跳过本批次中的文件。");
        return;
      }
      store(current.current.map(row => matches.has(row.id) ? { ...row, file: matches.get(row.id) } : row));
    } else {
      store(files.map(file => ({ id: crypto.randomUUID(), file, name: file.name, size: file.size, modified: file.lastModified, mime: file.type })));
    }
    void run();
  };
  const skip = (id: string) => {
    if (flight.current) return;
    const row = current.current.find(item => item.id === id);
    if (!row || row.done || (row.command && !row.nodeId)) return;
    setSelectionError("");
    const remaining = current.current.map(item => item.id === id ? { ...item, skipped: true, file: undefined } : item);
    store(remaining.every(item => item.done || item.skipped) ? [] : remaining);
  };
  return { rows, active, percent, missingFiles: rows.some(needsFile), selectionError, select, run, skip };
}
