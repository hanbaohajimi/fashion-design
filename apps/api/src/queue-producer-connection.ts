export function queueConnection() {
  return { url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" };
}

export function queueProducerConnection() {
  return {
    ...queueConnection(),
    commandTimeout: 5_000,
    maxRetriesPerRequest: 1,
  };
}
