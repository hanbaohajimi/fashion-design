"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../components/ui";
import { privateFetch, privateRequestSignal } from "../../auth/private-fetch";

const STOP_TIMEOUT_MS = 12_000;
const READ_TIMEOUT_MS = 5_000;
const terminal = new Set(["succeeded", "failed", "moderation_failed", "canceled"]);

async function checkStatus(id: string, method: "DELETE" | "GET", signal: AbortSignal) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), method === "DELETE" ? STOP_TIMEOUT_MS : READ_TIMEOUT_MS);
  const requestSignal = AbortSignal.any([signal, timeout.signal]);
  try {
    const response = await privateFetch(`/api/generations/${encodeURIComponent(id)}`, {
      method, credentials: "include", cache: "no-store", signal: requestSignal,
    });
    requestSignal.throwIfAborted();
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      return false;
    }
    if (response.status === 204 && method === "DELETE") return true;
    const receipt: { id?: string; status?: string } | null = await response.json();
    requestSignal.throwIfAborted();
    return receipt?.id === id && terminal.has(receipt.status ?? "");
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function AssistantStopGeneration({ taskIds, onRefresh, disabled = false, icon }: {
  readonly taskIds: readonly string[];
  readonly onRefresh: () => void;
  readonly disabled?: boolean;
  readonly icon?: ReactNode;
}) {
  const flight = useRef<AbortController | null>(null);
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remaining = [...new Set(taskIds)].filter(id => !confirmed.has(id));

  useEffect(() => () => flight.current?.abort(), []);

  const stop = async () => {
    if (flight.current || disabled || !remaining.length) return;
    const controller = new AbortController();
    const signal = privateRequestSignal(controller.signal);
    flight.current = controller;
    setBusy(true);
    setError(null);

    const results = await Promise.all(remaining.map(async id => {
      const acknowledged = await checkStatus(id, "DELETE", signal);
      return acknowledged || (!signal.aborted && await checkStatus(id, "GET", signal)) ? id : null;
    }));

    flight.current = null;
    if (controller.signal.aborted) return;
    setBusy(false);
    if (signal.aborted) return;
    setConfirmed(current => new Set([...current, ...results.filter(id => id !== null)]));
    if (results.includes(null))
      setError("未能确认停止结果，可以再试一次。");
    onRefresh();
  };

  if (!taskIds.length) return null;
  return (
    <div>
      <Button type="button" size="small" variant="ghost" aria-label="停止生成" title={icon ? "停止生成" : undefined} disabled={disabled || busy || !remaining.length} aria-busy={busy} onClick={() => void stop()}>
        {icon ?? "停止生成"}
      </Button>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
