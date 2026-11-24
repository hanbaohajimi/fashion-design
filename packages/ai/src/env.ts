import { AiRuntimeService, type AiServiceOptions } from "./ai.service";
import {
  AmuxClaudeClient,
  type AmuxClaudeClientConfig,
} from "./amux-claude.client";
import type { AiProvider } from "./provider.interface";
import { AmuxAdapter, type AmuxAdapterConfig } from "./providers/amux.adapter";
import { ArkSeedream } from "./providers/ark-seedream";
import { createReferenceImageLoader } from "./reference-image.loader";

const DEFAULT_IMAGE_MODEL = "openai/gpt-image-2.5-sunburst";
const DEFAULT_AMUX_BASE_URL = "https://gateway.amux.ai/v1";
const DEFAULT_TEXT_MODEL = "anthropic/claude-opus-5-5";
const TEN_MINUTES_MS = 10 * 60 * 1_000;

function numberFromEnv(value: string | undefined, fallback: number): number {
  if (!value?.trim()) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function imageQualityFromEnv(
  value: string | undefined,
): "auto" | "high" | "low" | "medium" {
  return value === "auto" ||
    value === "high" ||
    value === "low" ||
    value === "medium"
    ? value
    : "high";
}

export function amuxAdapterConfigFromEnv(): AmuxAdapterConfig {
  return {
    apiKey: () => process.env.AMUX_API_KEY?.trim() || undefined,
    baseUrl: process.env.AMUX_BASE_URL?.trim() || DEFAULT_AMUX_BASE_URL,
    imageModel: process.env.AMUX_IMAGE_MODEL?.trim() || DEFAULT_IMAGE_MODEL,
    quality: imageQualityFromEnv(process.env.AMUX_IMAGE_QUALITY?.trim()),
  };
}

export function amuxClaudeClientConfigFromEnv(): AmuxClaudeClientConfig {
  return {
    apiKey: () => process.env.AMUX_API_KEY?.trim() || undefined,
    baseUrl: process.env.AMUX_BASE_URL?.trim() || DEFAULT_AMUX_BASE_URL,
    model: process.env.AMUX_CLAUDE_MODEL?.trim() || DEFAULT_TEXT_MODEL,
    timeoutMs: numberFromEnv(
      process.env.AMUX_CLAUDE_TIMEOUT_MS,
      TEN_MINUTES_MS,
    ),
  };
}

export function createAmuxClaudeClientFromEnv(): AmuxClaudeClient {
  return new AmuxClaudeClient(amuxClaudeClientConfigFromEnv());
}

export function aiServiceOptionsFromEnv(): AiServiceOptions {
  return {
    primaryProvider: "ark",
    timeoutMs: numberFromEnv(
      process.env.AI_PROVIDER_TIMEOUT_MS,
      TEN_MINUTES_MS,
    ),
    retryBaseMs: numberFromEnv(process.env.AI_PROVIDER_RETRY_BASE_MS, 250),
    // BullMQ 已在任务层重试一次，Provider 内不再叠加重试，避免重复提交同步生图请求。
    maxRetries: 0,
  };
}

export function createAiProvidersFromEnv(): AiProvider[] {
  const loadReferenceImage = createReferenceImageLoader({
    allowedOrigins: referenceImageOriginsFromEnv(),
  });
  return [
    new ArkSeedream(loadReferenceImage),
    // Already submitted Amux jobs still use their recorded provider for recovery.
    new AmuxAdapter(amuxAdapterConfigFromEnv(), undefined, loadReferenceImage),
  ];
}

export function createAiRuntimeFromEnv(): AiRuntimeService {
  return new AiRuntimeService(
    createAiProvidersFromEnv(),
    aiServiceOptionsFromEnv(),
  );
}

function referenceImageOriginsFromEnv(): string[] {
  const configured =
    process.env.AI_REFERENCE_IMAGE_ALLOWED_ORIGINS?.split(",")
      .map((value) => value.trim())
      .filter(Boolean) ?? [];
  const storageOrigins = [process.env.S3_ENDPOINT, process.env.ASSET_CDN_ORIGIN]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return [...new Set([...configured, ...storageOrigins])];
}
