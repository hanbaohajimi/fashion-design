import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  aiServiceOptionsFromEnv,
  amuxAdapterConfigFromEnv,
  amuxClaudeClientConfigFromEnv,
  createAiRuntimeFromEnv,
  type AiProviderJob,
} from "@fashion/ai";

describe("AI Provider 环境配置", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("新生图请求使用方舟 Seedream，旧 Amux 模型配置不改变新任务路由", async () => {
    vi.stubEnv("AI_PROVIDER_TIMEOUT_MS", "");
    vi.stubEnv("AMUX_IMAGE_MODEL", " legacy/image-model ");
    vi.stubEnv("ARK_API_KEY", "test-ark-key");
    const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: "white" } }).png().toBuffer();
    const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ b64_json: image.toString("base64") }],
    }));
    vi.stubGlobal("fetch", transport);

    expect(aiServiceOptionsFromEnv()).toMatchObject({
      maxRetries: 0,
      primaryProvider: "ark",
      timeoutMs: 600_000,
    });
    const job = await createAiRuntimeFromEnv().submit({ taskType: "t2i", prompt: "linen dress", width: 1024, height: 1024 });
    expect(job).toMatchObject({ provider: "ark", model: "doubao-seedream-5-5-261028" });
    expect(JSON.parse(String(transport.mock.calls[0]?.[1]?.body))).toMatchObject({ model: job.model });
    expect(amuxAdapterConfigFromEnv().imageModel).toBe("legacy/image-model");
  });

  it("历史 Amux 同步任务沿用已保存的模型和图片，无需重新提交", async () => {
    const transport = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", transport);
    const saved: AiProviderJob = {
      provider: "amux", providerJobId: "legacy-1", model: "openai/gpt-image-2.5-sunburst",
      taskType: "t2i", submittedAt: "2026-01-01T00:00:00.000Z",
      completedResult: { images: [{ url: "https://storage.test/legacy.png" }] },
    };
    const runtime = createAiRuntimeFromEnv();
    await expect(runtime.getStatus(saved)).resolves.toEqual({ status: "completed" });
    await expect(runtime.getResult(saved)).resolves.toMatchObject({
      job: { provider: "amux", model: saved.model }, images: saved.completedResult?.images,
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("允许通过环境变量覆盖十分钟的 Provider 默认超时", () => {
    vi.stubEnv("AI_PROVIDER_TIMEOUT_MS", "900000");

    expect(aiServiceOptionsFromEnv().timeoutMs).toBe(900_000);
  });

  it("Claude 推理默认允许等待十分钟", () => {
    vi.stubEnv("AMUX_CLAUDE_TIMEOUT_MS", "");

    expect(amuxClaudeClientConfigFromEnv().timeoutMs).toBe(600_000);
  });

  it("只从环境变量读取密钥，不在代码中提供默认密钥", () => {
    vi.stubEnv("AMUX_API_KEY", "");

    expect(amuxAdapterConfigFromEnv().apiKey()).toBeUndefined();
  });

  it("理解任务默认使用 Amux 上的 Claude Opus，旧图片适配器保留原配置", () => {
    vi.stubEnv("AMUX_CLAUDE_MODEL", "");
    vi.stubEnv("AMUX_IMAGE_MODEL", " ");
    vi.stubEnv("AMUX_BASE_URL", "");
    expect(amuxClaudeClientConfigFromEnv().model).toBe(
      "anthropic/claude-opus-5-5",
    );
    expect(amuxAdapterConfigFromEnv().imageModel).toBe(
      "openai/gpt-image-2.5-sunburst",
    );
    expect(amuxClaudeClientConfigFromEnv().baseUrl).toBe(
      "https://gateway.amux.ai/v1",
    );
    expect(amuxAdapterConfigFromEnv().baseUrl).toBe(
      "https://gateway.amux.ai/v1",
    );
  });

  it("Claude 与旧 Amux 图片适配器共用配置的网关和动态密钥", () => {
    vi.stubEnv("AMUX_BASE_URL", " https://gateway.amux.ai/v1 ");
    vi.stubEnv("AMUX_CLAUDE_MODEL", " anthropic/claude-haiku-5-5 ");
    vi.stubEnv("AMUX_API_KEY", " test-key ");
    const image = amuxAdapterConfigFromEnv();
    const text = amuxClaudeClientConfigFromEnv();
    expect(image.baseUrl).toBe(text.baseUrl);
    expect(text.model).toBe("anthropic/claude-haiku-5-5");
    expect(image.apiKey()).toBe("test-key");
    expect(text.apiKey()).toBe("test-key");
    vi.stubEnv("AMUX_API_KEY", "rotated-key");
    expect(image.apiKey()).toBe("rotated-key");
    expect(text.apiKey()).toBe("rotated-key");
  });

  it("拒绝把无效的 Amux 图片质量值传给 GPT Image 2", () => {
    vi.stubEnv("AMUX_IMAGE_QUALITY", "ultra");

    expect(amuxAdapterConfigFromEnv().quality).toBe("high");
  });
});
