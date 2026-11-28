import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { FITTING_ROOM_PROVIDER_LINK_SECONDS } from "@fashion/shared";

type OrbitInput = { id: string; frontAssetId: string; submittedAt: Date | null };

function configuredSecret(env: NodeJS.ProcessEnv): string | undefined {
  const secret = env.FITTING_ROOM_PROVIDER_MEDIA_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : undefined;
}

function localMediaOrigin(env: NodeJS.ProcessEnv): string | null {
  const port = (env.API_PORT ?? "3001").trim();
  if (!/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65535) return null;
  try {
    const path = resolve(__dirname, "../../../output/local-start", `fitting-media-${Number(port)}.json`);
    const state = JSON.parse(readFileSync(path, "utf8"));
    if (state.apiPort !== Number(port) || !Number.isSafeInteger(state.pid) || state.pid < 1 ||
        typeof state.origin !== "string" || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/u.test(state.origin)) return null;
    process.kill(state.pid, 0);
    return state.origin;
  } catch {
    return null;
  }
}

export function fittingOrbitSourceConfig(env = process.env) {
  const secret = configuredSecret(env);
  if (!secret) return null;
  const setting = env.FITTING_ROOM_PROVIDER_MEDIA_ORIGIN?.trim();
  const origin = setting === "auto" ? localMediaOrigin(env) : setting;
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin.replace(/\/$/u, "") ||
        !url.hostname.includes(".") || url.hostname === "127.0.0.1") return null;
    return { origin: url.origin, secret };
  } catch {
    return null;
  }
}

function sign(input: OrbitInput, secret: string): string {
  return createHmac("sha256", secret)
    .update(JSON.stringify([input.id, input.frontAssetId, input.submittedAt?.getTime()]))
    .digest("hex");
}

export function fittingOrbitInputUrl(input: OrbitInput, config = fittingOrbitSourceConfig()): string {
  if (!config || !input.submittedAt) throw new Error("转台签名素材入口尚未配置");
  const url = new URL(`/api/fitting-room/provider-input/${input.id}`, config.origin);
  url.searchParams.set("key", sign(input, config.secret));
  return url.toString();
}

export function verifyFittingOrbitInput(input: OrbitInput, token: unknown, now = Date.now()): boolean {
  const secret = process.env.FITTING_ROOM_PROVIDER_MEDIA_ORIGIN?.trim() === "auto"
    ? configuredSecret(process.env)
    : fittingOrbitSourceConfig()?.secret;
  const started = input.submittedAt?.getTime();
  if (!secret || typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token) ||
      started === undefined || now < started || now - started >= FITTING_ROOM_PROVIDER_LINK_SECONDS * 1000) return false;
  return timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(sign(input, secret), "hex"));
}
