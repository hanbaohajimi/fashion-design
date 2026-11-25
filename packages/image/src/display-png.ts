import { Worker } from "node:worker_threads";
import { isHeifImage } from "./heif-format";

export class HeifDisplayDecodeError extends Error {}

/** The fallback decoder runs synchronous WASM. Keep it off the HTTP server's event loop. */
export async function renderHeifDisplayPng(input: Buffer, timeoutMs = 60_000, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  if (!isHeifImage(input)) throw new HeifDisplayDecodeError("无法识别 HEIF 原图");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError("图片转换时限无效");
  // A Buffer can be a slice of a pool containing other requests. Transfer only this file's bytes.
  const bytes = Uint8Array.from(input);
  const worker = new Worker(require.resolve("./display-worker"), {
    execArgv: [], workerData: bytes, transferList: [bytes.buffer],
  });
  return new Promise<Buffer>((resolve, reject) => {
    let body: Buffer | undefined;
    let failure: unknown;
    const stop = (reason: unknown) => {
      failure ??= reason;
      void worker.terminate().catch(reject);
    };
    const abort = () => stop(signal?.reason ?? new Error("图像转换已取消"));
    const timer = setTimeout(() => stop(new Error("HEIF 原图预览转换超时")), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (result: Uint8Array | { error: string }) => {
      if ("error" in result) failure ??= new HeifDisplayDecodeError(result.error);
      else body = Buffer.from(result.buffer, result.byteOffset, result.byteLength);
    });
    worker.once("error", (error: Error) => { failure ??= error; });
    worker.once("exit", code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else if (code !== 0 || !body?.length) reject(new Error("HEIF 原图预览转换中断"));
      else resolve(body);
    });
  });
}
