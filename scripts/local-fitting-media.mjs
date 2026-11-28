import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import { open, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createConnection, createServer as createPipe } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { resolveLocalStartConfig } from "./local-start-config.mjs";

const scriptPath = fileURLToPath(import.meta.url);
const root = resolve(dirname(scriptPath), "..");
const runtime = join(root, "output", "local-start");
const cloudflaredVersion = "2026.11.1";
const windowsAmd64Digest = "341deda3db5ec498a0482254d6c38c0b7cf01a30c37bb5dd95d2216d08955e35";
const signedMediaPath = /^\/api\/fitting-room\/provider-input\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\?key=[a-f0-9]{64}$/u;

// The public listener can only reach the API route that checks the task and its signature.
export function createFittingMediaProxy(apiPort) {
  return createServer((incoming, outgoing) => {
    outgoing.setHeader("Cache-Control", "private, no-store");
    outgoing.setHeader("X-Content-Type-Options", "nosniff");
    if ((incoming.method !== "GET" && incoming.method !== "HEAD") || !signedMediaPath.test(incoming.url ?? "")) {
      outgoing.writeHead(404).end();
      return;
    }
    const upstream = request({
      hostname: "127.0.0.1",
      port: apiPort,
      method: incoming.method,
      path: incoming.url.slice("/api".length),
      timeout: 10_000,
    }, (reply) => {
      const type = reply.headers["content-type"];
      if (reply.statusCode !== 200 || typeof type !== "string" || !/^image\/(?:png|jpeg|webp)$/iu.test(type)) {
        reply.resume();
        outgoing.writeHead(reply.statusCode === 404 ? 404 : 502).end();
        return;
      }
      outgoing.setHeader("Content-Type", type);
      if (reply.headers["content-length"]) outgoing.setHeader("Content-Length", reply.headers["content-length"]);
      reply.on("error", () => outgoing.destroy());
      reply.pipe(outgoing);
    });
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(502).end();
    });
    outgoing.once("close", () => upstream.destroy());
    upstream.end();
  });
}

function statePath(apiPort) {
  return join(runtime, "fitting-media-" + apiPort + ".json");
}

function controlPath(apiPort) {
  const workspace = createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0, 16);
  return "\\\\.\\pipe\\fitting-media-" + workspace + "-" + apiPort;
}

function relayStatus(apiPort) {
  return new Promise(resolve => {
    const socket = createConnection(controlPath(apiPort)).setEncoding("utf8");
    let status = "";
    socket.on("data", chunk => { status += chunk; });
    socket.once("end", () => resolve(status === "ready" ? "ready" : "connecting"));
    socket.once("close", () => resolve(null));
    socket.once("error", () => resolve(null));
    socket.setTimeout(1000, () => socket.destroy());
  });
}

async function publishRelayState(apiPort, origin) {
  const path = statePath(apiPort);
  const pending = path + "." + process.pid + ".tmp";
  await writeFile(pending, JSON.stringify({ apiPort, origin, pid: process.pid }) + "\n", "utf8");
  await rename(pending, path);
}

function listen(server, ...address) {
  return new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(...address, () => {
      server.off("error", fail);
      ready();
    });
  });
}

function sameCloudflared(bytes) {
  return createHash("sha256").update(bytes).digest("hex") === windowsAmd64Digest;
}

async function resolveCloudflared() {
  if (process.arch !== "x64") return "cloudflared.exe";
  const executable = join(runtime, "cloudflared-" + cloudflaredVersion + ".exe");
  const existing = await readFile(executable).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing && sameCloudflared(existing)) return executable;

  const url = "https://github.com/cloudflare/cloudflared/releases/download/" +
    cloudflaredVersion + "/cloudflared-windows-amd64.exe";
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error("cloudflared 下载失败（HTTP " + response.status + "）");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!sameCloudflared(bytes)) throw new Error("cloudflared 的 SHA-256 校验失败");
  const pending = executable + "." + process.pid + ".tmp";
  try {
    await writeFile(pending, bytes);
    await rename(pending, executable);
  } finally {
    await unlink(pending).catch(() => undefined);
  }
  return executable;
}

function launchTunnel(executable, proxyUrl) {
  const child = spawn(executable,
    ["tunnel", "--no-autoupdate", "--protocol", "http2", "--edge-ip-version", "4", "--url", proxyUrl],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let capture = "";
  let resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const closed = new Promise(resolve => {
    child.once("error", error => {
      console.warn("[试衣间素材] cloudflared 无法启动：" + error.message);
      resolve();
    });
    child.once("close", resolve);
  });
  function observe(chunk) {
    capture = (capture + chunk.toString("utf8")).slice(-16_000);
    const origin = capture.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/u)?.[0];
    if (origin && capture.includes("Registered tunnel connection")) resolveReady(origin);
  }
  child.stdout.on("data", observe);
  child.stderr.on("data", observe);
  return { child, ready, closed };
}

async function waitForPublicRelay(origin, closed) {
  const stopped = new AbortController();
  void closed.then(() => stopped.abort());
  const deadline = AbortSignal.any([stopped.signal, AbortSignal.timeout(30_000)]);
  while (!deadline.aborted) {
    // A rejected unsigned request still proves that the public hostname reaches this relay.
    const result = await fetch(origin + "/health/ready", {
      method: "HEAD", redirect: "error",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
    }).catch(() => null);
    if (result?.status === 404 && result.headers.get("cache-control") === "private, no-store" &&
      result.headers.get("x-content-type-options") === "nosniff") return true;
    await delay(1500, undefined, { signal: deadline }).catch(() => undefined);
  }
  return false;
}

async function serve(apiPort) {
  await mkdir(runtime, { recursive: true });
  let ready = false;
  const control = createPipe(socket => {
    socket.on("error", () => socket.destroy());
    socket.end(ready ? "ready" : "connecting");
  });
  try {
    await listen(control, controlPath(apiPort));
  } catch (error) {
    if (error.code === "EADDRINUSE") return;
    throw error;
  }

  const proxy = createFittingMediaProxy(apiPort);
  let tunnel;
  let stopping = false;
  const stop = () => {
    stopping = true;
    tunnel?.child.kill();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  let lastApiContact = Date.now();
  const checkApi = setInterval(async () => {
    try {
      await fetch("http://127.0.0.1:" + apiPort + "/health/ready", { method: "HEAD", signal: AbortSignal.timeout(3000) });
      lastApiContact = Date.now();
    } catch {
      if (Date.now() - lastApiContact >= 180_000) stop();
    }
  }, 15_000);
  try {
    await listen(proxy, 0, "127.0.0.1");
    const proxyUrl = "http://127.0.0.1:" + proxy.address().port;
    await publishRelayState(apiPort, null);
    while (!stopping) {
      try {
        const executable = await resolveCloudflared();
        if (stopping) break;
        tunnel = launchTunnel(executable, proxyUrl);
        let timeout;
        const origin = await Promise.race([
          tunnel.ready,
          tunnel.closed.then(() => null),
          new Promise(resolve => { timeout = setTimeout(() => resolve(null), 40_000); }),
        ]);
        clearTimeout(timeout);
        const reachable = origin && !stopping && await waitForPublicRelay(origin, tunnel.closed);
        if (reachable && !stopping) {
          await publishRelayState(apiPort, origin);
          ready = true;
          console.log("[试衣间素材] HTTPS 入口已接通");
        } else {
          tunnel.child.kill();
          if (origin && !stopping) console.warn("[试衣间素材] 公网探测未通过，将重新连接");
        }
        await tunnel.closed;
      } catch (error) {
        tunnel?.child.kill();
        console.warn("[试衣间素材] HTTPS 入口将重试：" + error.message);
      } finally {
        ready = false;
        if (!stopping) await publishRelayState(apiPort, null);
      }
      if (!stopping) await delay(5000);
    }
  } finally {
    clearInterval(checkApi);
    tunnel?.child.kill();
    proxy.closeAllConnections();
    proxy.close();
    await unlink(statePath(apiPort)).catch(() => undefined);
    control.close();
  }
}

async function ensureRelay() {
  if (process.env.FITTING_ROOM_PROVIDER_MEDIA_ORIGIN?.trim() !== "auto" || process.platform !== "win32") return;
  if (!process.env.AMUX_API_KEY?.trim() || (process.env.FITTING_ROOM_PROVIDER_MEDIA_SECRET?.trim().length ?? 0) < 32) {
    console.warn("[试衣间素材] 自动入口需要 AMUX_API_KEY 和至少 32 字符的素材签名密钥");
    return;
  }
  const { apiPort } = resolveLocalStartConfig(process.env);
  if (!(await relayStatus(apiPort))) {
    await mkdir(runtime, { recursive: true });
    const log = await open(join(runtime, "fitting-media-" + apiPort + ".log"), "a");
    try {
      // The relay only forwards signed requests. It does not need model or database credentials.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
        /^(SystemRoot|SystemDrive|ProgramData|WINDIR|PATH|PATHEXT|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)$/iu.test(name)));
      const child = spawn(process.execPath, [scriptPath, "--serve", String(apiPort)], {
        cwd: root, env, detached: true, windowsHide: true, stdio: ["ignore", log.fd, log.fd],
      });
      child.once("error", error => console.warn("[试衣间素材] 无法启动自动入口：" + error.message));
      child.unref();
    } finally {
      await log.close();
    }
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await relayStatus(apiPort) === "ready") {
      console.log("[试衣间素材] 签名 HTTPS 入口已就绪");
      return;
    }
    await delay(500);
  }
  console.log("[试衣间素材] HTTPS 入口正在后台连接");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--serve") {
    const apiPort = Number(process.argv[3]);
    if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new Error("无效的本地 API 端口");
    await serve(apiPort);
  } else {
    try {
      await ensureRelay();
    } catch (error) {
      console.warn("[试衣间素材] 无法启动自动入口：" + error.message);
    }
  }
}
