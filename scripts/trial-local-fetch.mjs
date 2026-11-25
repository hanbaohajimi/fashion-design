// Loaded only into the isolated API and Worker by run-trial-e2e.mjs.
if (process.env.TRIAL_E2E !== "1" || process.env.ARK_API_KEY !== "trial-local-only") {
  throw new Error("本地模型传输仅用于隔离验收");
}
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "https://ark.cn-beijing.volces.com" && url.pathname === "/api/v3/images/generations") {
    const local = "http://127.0.0.1:4302/v1/images/generations";
    return send(input instanceof Request ? new Request(local, input) : local, init);
  }
  if (["http:", "https:"].includes(url.protocol) && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("隔离验收中的外部网络请求未发送");
  }
  return send(input, init);
};
