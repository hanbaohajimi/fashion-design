import { createHmac, timingSafeEqual } from "node:crypto";
import { FITTING_ROOM_PROVIDER_LINK_SECONDS } from "@fashion/shared";

type OrbitInput = { id: string; frontAssetId: string; submittedAt: Date | null };

export function fittingOrbitSourceConfig(env = process.env) {
  const origin = env.FITTING_ROOM_PROVIDER_MEDIA_ORIGIN?.trim();
  const secret = env.FITTING_ROOM_PROVIDER_MEDIA_SECRET?.trim();
  if (!origin || !secret || secret.length < 32) return null;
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

export function fittingOrbitInputUrl(input: OrbitInput): string {
  const config = fittingOrbitSourceConfig();
  if (!config || !input.submittedAt) throw new Error("转台签名素材入口尚未配置");
  const url = new URL(`/api/fitting-room/provider-input/${input.id}`, config.origin);
  url.searchParams.set("key", sign(input, config.secret));
  return url.toString();
}

export function verifyFittingOrbitInput(input: OrbitInput, token: unknown, now = Date.now()): boolean {
  const config = fittingOrbitSourceConfig();
  const started = input.submittedAt?.getTime();
  if (!config || typeof token !== "string" || !/^[a-f0-9]{64}$/u.test(token) ||
      started === undefined || now < started || now - started >= FITTING_ROOM_PROVIDER_LINK_SECONDS * 1000) return false;
  return timingSafeEqual(Buffer.from(token, "hex"), Buffer.from(sign(input, config.secret), "hex"));
}
