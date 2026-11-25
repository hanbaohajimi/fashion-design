import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui";
import { privateRequestSignal } from "../../auth/private-fetch";
import { CollectionApiError, retryCollectionLookAnalysis } from "./collection-api";
import type { CollectionLook, CollectionLookSummary } from "./collection-types";
import styles from "./collection-workbench.module.css";

const REQUEST_TIMEOUT_MS = 20_000;

type RetryState =
  | { phase: "idle" | "submitting" | "reading" | "unknown" }
  | { phase: "verified"; version: string }
  | { phase: "denied"; message: string };

export function LookSimilarityRetry({ collectionId, assetId, expectedUpdatedAt, onRefresh, onReceived }: {
  collectionId: string;
  assetId: string;
  expectedUpdatedAt: string;
  onRefresh: (signal: AbortSignal, reportError: boolean) => Promise<CollectionLookSummary>;
  onReceived: (look: CollectionLook) => void;
}) {
  const [state, setState] = useState<RetryState>({ phase: "idle" });
  const flight = useRef<AbortController | null>(null);
  useEffect(() => () => flight.current?.abort(), []);

  function receive(look: CollectionLook) {
    onReceived(look);
    setState(look.analysisStatus === "failed" && look.analysisUpdatedAt
      ? { phase: "verified", version: look.analysisUpdatedAt }
      : { phase: "idle" });
  }

  async function retry() {
    if (flight.current || state.phase === "denied") return;
    const controller = new AbortController();
    const signal = privateRequestSignal(controller.signal);
    flight.current = controller;
    try {
      if (state.phase !== "unknown") {
        setState({ phase: "submitting" });
        try {
          const submitSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
          const look = await retryCollectionLookAnalysis(collectionId, assetId, expectedUpdatedAt, submitSignal);
          submitSignal.throwIfAborted();
          receive(look);
          return;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof CollectionApiError && [400, 401, 403, 404].includes(error.status ?? 0)) {
            setState({ phase: "denied", message: error.message });
            return;
          }
        }
      }
      // A lost response can follow a committed retry. Read before offering another submission.
      setState({ phase: "reading" });
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
      const summary = await onRefresh(readSignal, false);
      readSignal.throwIfAborted();
      const look = summary.looks.find(item => item.assetId === assetId);
      if (!look) {
        setState({ phase: "denied", message: "这款服装已移出系列。" });
      } else if (look.analysisUpdatedAt && Date.parse(look.analysisUpdatedAt) >= Date.parse(expectedUpdatedAt)) {
        receive(look);
      } else {
        setState({ phase: "unknown" });
      }
    } catch {
      if (!signal.aborted) setState({ phase: "unknown" });
    } finally {
      flight.current = null;
    }
  }

  const busy = state.phase === "submitting" || state.phase === "reading";
  return <div className={styles.lookAnalysis} aria-live="polite">
    {state.phase === "unknown" && <span>暂时无法确认分析状态，请恢复连接后重新读取。</span>}
    {state.phase === "verified" && state.version === expectedUpdatedAt && <span>已核对最新状态，这款仍需重新分析。</span>}
    {state.phase === "denied" ? state.message : <Button size="small" variant="ghost"
      loading={busy} type="button" onClick={() => void retry()}>
      {state.phase === "submitting" ? "提交中" : state.phase === "reading" ? "核对中"
        : state.phase === "unknown" ? "重新读取状态" : "重新分析"}
    </Button>}
  </div>;
}
