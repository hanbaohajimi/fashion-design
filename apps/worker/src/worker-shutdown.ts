interface Closeable {
  close(): Promise<void>;
}

export function createWorkerShutdown(
  workers: readonly Closeable[],
  queues: readonly Closeable[],
  finish: () => Promise<void>,
): () => Promise<void> {
  let closing: Promise<void> | undefined;
  async function drain() {
    // Active processors can enqueue follow-up jobs until their worker has drained.
    const workersClosed = await Promise.allSettled(workers.map(worker => worker.close()));
    const queuesClosed = await Promise.allSettled(queues.map(queue => queue.close()));
    await finish();
    const errors = [...workersClosed, ...queuesClosed]
      .flatMap(result => result.status === "rejected" ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, "关闭 Worker 资源失败");
  }
  return () => closing ??= drain();
}
