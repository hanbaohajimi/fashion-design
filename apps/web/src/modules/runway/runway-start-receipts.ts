import { runwayStartSchema, type RunwayRunView } from "@fashion/shared";

export interface RunwayStartIntent { requestKey: string; expectedVersion: number }

/** Only request identity is local; the server remains authoritative about admission. */
export function runwayStartReceipts(accountId: string | undefined, projectId: string) {
  const memory = new Map<string, RunwayStartIntent>();
  const key = (showId: string) => JSON.stringify(["runway-start", accountId, projectId, showId]);
  function read(showId: string): RunwayStartIntent | null {
    const local = memory.get(showId);
    if (local) return local;
    if (accountId) {
      try {
        const record = runwayStartSchema.safeParse(JSON.parse(sessionStorage.getItem(key(showId)) ?? "null"));
        if (record.success) return record.data;
      } catch { /* In-memory recovery still works in this view. */ }
    }
    return null;
  }
  function begin(showId: string, version: number) {
    const intent = read(showId) ?? { requestKey: crypto.randomUUID(), expectedVersion: version };
    memory.set(showId, intent);
    if (accountId) {
      try { sessionStorage.setItem(key(showId), JSON.stringify(intent)); } catch { /* The request can still be confirmed in this view. */ }
    }
    return intent;
  }
  function clear(showId: string, intent: RunwayStartIntent) {
    if (memory.get(showId)?.requestKey === intent.requestKey) memory.delete(showId);
    if (accountId) {
      try {
        const stored = JSON.parse(sessionStorage.getItem(key(showId)) ?? "null") as Partial<RunwayStartIntent> | null;
        if (stored?.requestKey === intent.requestKey) sessionStorage.removeItem(key(showId));
      } catch { /* Memory has been cleared. */ }
    }
  }
  return { read, begin, clear };
}

export function matchesRunwayStart(run: RunwayRunView, intent: RunwayStartIntent) {
  const request = run.modelSnapshot.startRequest;
  return !run.parentRunId && typeof request === "object" && request !== null &&
    "requestKey" in request && request.requestKey === intent.requestKey &&
    "expectedVersion" in request && request.expectedVersion === intent.expectedVersion;
}
