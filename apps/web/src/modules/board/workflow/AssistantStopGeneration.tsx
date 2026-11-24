"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui";
import { privateFetch } from "../../auth/private-fetch";

export function AssistantStopGeneration({ taskIds, onRefresh, disabled = false }: {
  readonly taskIds: readonly string[];
  readonly onRefresh: () => void;
  readonly disabled?: boolean;
}) {
  const flight = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => flight.current?.abort(), []);

  const stop = async () => {
    if (flight.current || disabled || !taskIds.length) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setError(null);

    const results = await Promise.allSettled(taskIds.map(async id => {
      const response = await privateFetch(`/api/generations/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "include",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("停止生成失败");
    }));

    if (controller.signal.aborted) return;
    flight.current = null;
    setBusy(false);
    if (results.some(result => result.status === "rejected"))
      setError("未能确认停止结果，可以再试一次。");
    onRefresh();
  };

  if (!taskIds.length) return null;
  return (
    <div>
      <Button type="button" size="small" variant="ghost" disabled={disabled || busy} onClick={() => void stop()}>
        停止生成
      </Button>
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
