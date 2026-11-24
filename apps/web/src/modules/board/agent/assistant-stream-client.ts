import { compareAssistantEventIds, SseDecoder, type AssistantStreamEvent, type AssistantTurnView } from "@fashion/shared";
import { privateFetch, privateRequestSignal } from "../../auth/private-fetch";
import { abortableDelay } from "../../abortable-delay";

export type AssistantEventHandler = (event: AssistantStreamEvent) => void;
const MAX_RECONNECTS = 8;

export async function sendAssistantTurn<T extends AssistantTurnView>(url: string, conversationId: string, input: { readonly clientRequestId: string }, onEvent?: AssistantEventHandler, requestSignal?: AbortSignal): Promise<T> {
  const signal = privateRequestSignal(requestSignal);
  let cursor = ""; let final: T | null = null;
  const seen = new Set<string>();
  const retiredAttempts = new Set<string>();
  let attempt = "";
  let response = await privateFetch(url, { method: "POST", credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify(input), signal });
  for (let reconnect = 0; reconnect <= MAX_RECONNECTS; reconnect++) {
    if (reconnect > 0) {
      await abortableDelay(Math.min(2000, 250 * 2 ** (reconnect - 1)), signal);
      // A disconnected stream may already have generated a reply. Resume by GET only.
      const eventsUrl = `/api/agent-conversations/${encodeURIComponent(conversationId)}/message-streams/${encodeURIComponent(input.clientRequestId)}/events`;
      try {
        response = await privateFetch(`${eventsUrl}${cursor ? `?after=${encodeURIComponent(cursor)}` : ""}`, {
          credentials: "include", cache: "no-store", headers: { Accept: "text/event-stream" }, signal,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof TypeError && reconnect < MAX_RECONNECTS) continue;
        throw error;
      }
      if (reconnect < MAX_RECONNECTS && [502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        continue;
      }
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: unknown } | null;
      throw new Error(typeof body?.message === "string" ? body.message : "设计消息发送或恢复失败，请读取消息状态后重试");
    }
    if (!response.headers.get("content-type")?.includes("text/event-stream")) return await response.json() as T;
    if (!response.body) throw new Error("助手响应流不可用");
    const reader = response.body.getReader(); const decoder = new TextDecoder(); const sse = new SseDecoder();
    try {
      while (true) {
        const chunk = await reader.read();
        for (const frame of sse.push(decoder.decode(chunk.value, { stream: !chunk.done }))) {
          if (frame.event === "error") continue; // Recover the authoritative stored state below.
          const event = JSON.parse(frame.data) as AssistantStreamEvent;
          if (final || retiredAttempts.has(event.attemptId)) continue;
          if (event.attemptId !== attempt) {
            if (event.type !== "accepted" && event.type !== "snapshot") continue;
            if (attempt) retiredAttempts.add(attempt);
            attempt = event.attemptId;
          }
          if (cursor && event.type !== "snapshot" && compareAssistantEventIds(event.eventId, cursor) < 0) continue;
          const identity = `${event.attemptId}:${event.eventId}`;
          if (seen.has(identity) && event.type !== "snapshot") continue;
          seen.add(identity);
          cursor = event.eventId;
          onEvent?.(event);
          if (event.type === "message.completed" || event.type === "message.failed" || event.type === "message.canceled" || event.type === "snapshot" && event.terminal) final = event.turn as T;
        }
        if (final || chunk.done) break;
      }
    } catch (error) { signal.throwIfAborted(); if (reconnect === MAX_RECONNECTS) throw error; }
    finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    if (final) return final;
  }
  throw new Error("连接暂时中断，请从消息历史恢复本轮结果");
}
