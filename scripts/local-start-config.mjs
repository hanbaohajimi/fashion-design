import { pathToFileURL } from "node:url";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function resolveLocalStartConfig(env) {
  const appOrigin = (env.APP_ORIGIN ?? "http://localhost:3000").trim();
  const web = URL.parse(appOrigin);
  if (!web || !/^http:\/\//iu.test(appOrigin) || !loopbackHosts.has(web.hostname)
    || web.username || web.password || web.href !== `${web.origin}/`) {
    throw new Error("APP_ORIGIN 必须是本机 HTTP 地址，例如 http://localhost:3000。");
  }

  const webPort = Number(web.port || 80);
  const apiPortValue = (env.API_PORT ?? "3001").trim();
  const apiPort = Number(apiPortValue);
  if (!/^\d+$/u.test(apiPortValue) || apiPort < 1 || apiPort > 65535) {
    throw new Error("API_PORT 必须是 1–65535 的整数。");
  }
  if (webPort < 1 || webPort === apiPort) {
    throw new Error("APP_ORIGIN 必须使用有效端口，且不能与 API_PORT 相同。");
  }

  const apiInternalUrl = env.API_INTERNAL_URL ?? `http://127.0.0.1:${apiPort}`;
  const proxy = URL.parse(apiInternalUrl);
  if (!proxy || !["http:", "https:"].includes(proxy.protocol)) {
    throw new Error("API_INTERNAL_URL 必须是有效的 HTTP 或 HTTPS 地址。");
  }
  const proxyPort = Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80));
  if (loopbackHosts.has(proxy.hostname) && proxyPort !== apiPort) {
    throw new Error("本机 API_INTERNAL_URL 的端口必须与 API_PORT 一致。");
  }

  return { webUrl: web.origin, webPort, apiPort, apiInternalUrl };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(resolveLocalStartConfig(process.env)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
