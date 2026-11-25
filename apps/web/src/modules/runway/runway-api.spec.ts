import { afterEach, expect, it, vi } from "vitest";
import { watchRunway } from "./runway-api";

afterEach(() => vi.unstubAllGlobals());

it("resumes from the last confirmed event and reads CRLF split across network chunks", async () => {
  const controller = new AbortController();
  const checkpoint = { lastEventId: "17" };
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      for (const piece of [": heartbeat\r", "\n\r", "\nid: 18\r", "\nevent: runway\r", "\ndata: {}\r", "\n\r", "\n"]) {
        stream.enqueue(encoder.encode(piece));
      }
      stream.close();
    },
  });
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body));
  vi.stubGlobal("fetch", fetch);
  const changed = vi.fn(() => controller.abort());
  await watchRunway("project", "run", controller.signal, changed, undefined, checkpoint);
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Last-Event-ID")).toBe("17");
  expect(changed).toHaveBeenCalledTimes(1);
  expect(checkpoint.lastEventId).toBe("18");
});
