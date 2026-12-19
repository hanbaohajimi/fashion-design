import { SseDecoder } from "@fashion/shared";
import { rootStringFields } from "./stream-json";
export type AmuxClaudeImageDetail = "auto" | "high" | "low";

export interface AmuxClaudeImageInput {
  readonly detail?: AmuxClaudeImageDetail;
  readonly url: string;
}

export interface AmuxClaudeJsonRequest<T> {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly images?: readonly AmuxClaudeImageInput[];
  readonly instructions: string;
  readonly jsonSchema: Record<string, unknown>;
  readonly maxTokens: number;
  readonly parse: (value: unknown) => T;
  readonly prompt: string;
  readonly schemaName: string;
}

export interface AmuxClaudeJsonClient {
  generateJson<T>(request: AmuxClaudeJsonRequest<T>): Promise<T>;
  streamJson?<T>(request: AmuxClaudeJsonRequest<T>, onDelta: (update: { text: string; kind: string | null }) => Promise<void>): Promise<T>;
}

export interface AmuxClaudeClientConfig {
  readonly apiKey: () => string | undefined;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs: number;
}

export interface AmuxClaudeTransportRequest {
  readonly signal?: AbortSignal;
  readonly apiKey: string;
  readonly body: Record<string, unknown>;
  readonly timeoutMs: number;
}

export type AmuxClaudeTransport = (
  url: string,
  request: AmuxClaudeTransportRequest,
) => Promise<unknown>;

export class AmuxClaudeClient implements AmuxClaudeJsonClient {
  constructor(
    private readonly config: AmuxClaudeClientConfig,
    private readonly transport: AmuxClaudeTransport = defaultTransport,
  ) {}

  async generateJson<T>(request: AmuxClaudeJsonRequest<T>): Promise<T> {
    return this.request(request);
  }

  async streamJson<T>(request: AmuxClaudeJsonRequest<T>, onDelta: (update: { text: string; kind: string | null }) => Promise<void>): Promise<T> {
    return this.request(request, onDelta);
  }

  private async request<T>(request: AmuxClaudeJsonRequest<T>, onDelta?: (update: { text: string; kind: string | null }) => Promise<void>): Promise<T> {
    const apiKey = this.config.apiKey()?.trim();
    if (!apiKey) {
      throw new Error("缺少 AMUX_API_KEY，无法调用 Claude");
    }

    const content: Array<Record<string, unknown>> = [
      { text: request.prompt, type: "text" },
      ...(request.images ?? []).map((image) => ({
        source: anthropicImageSource(image.url),
        type: "image",
      })),
    ];
    const usesAdaptiveThinking = /^(?:anthropic\/)?claude-(?:opus|sonnet)-5-5(?:-\d+)?$/u.test(this.config.model.split(":")[0] ?? "");
    const instructions = usesAdaptiveThinking
      ? `${request.instructions}\nReturn the result using the ${request.schemaName} tool.`
      : request.instructions;
    const body = {
      max_tokens: request.maxTokens,
      messages: [{ content, role: "user" }],
      model: this.config.model,
      stream: Boolean(onDelta),
      system: onDelta ? `${instructions}\n请先输出根级 kind（如有），再输出 message 字段，便于增量展示。` : instructions,
      ...(usesAdaptiveThinking ? { output_config: { effort: "low" } } : { temperature: 0 }),
      tool_choice: usesAdaptiveThinking ? { type: "auto", disable_parallel_tool_use: true } : {
        disable_parallel_tool_use: true,
        name: request.schemaName,
        type: "tool",
      },
      tools: [
        {
          description: "Submit the final structured result for this request.",
          input_schema: toolInputSchema(request.jsonSchema),
          name: request.schemaName,
          strict: true,
          ...(onDelta ? { eager_input_streaming: true } : {}),
        },
      ],
    };
    const transportRequest = { apiKey, body, timeoutMs: Math.min(this.config.timeoutMs, request.timeoutMs ?? this.config.timeoutMs), ...(request.signal ? { signal: request.signal } : {}) };
    const response = onDelta ? await streamingTransport(`${this.config.baseUrl.replace(/\/$/, "")}/messages`, transportRequest, request.schemaName, onDelta) : await this.transport(
      `${this.config.baseUrl.replace(/\/$/, "")}/messages`,
      transportRequest,
    );
    if (isRecord(response)) assertUsableStopReason(response.stop_reason);
    const parse = (value: unknown) => request.parse(decodeSchemaContainers(value, request.jsonSchema));
    const toolInput = responseToolInput(response, request.schemaName);
    if (toolInput !== undefined) {
      return parse(toolInput);
    }
    return parseStructuredJson(responseText(response), parse);
  }
}

async function streamingTransport(url: string, request: AmuxClaudeTransportRequest, schemaName: string, onDelta: (update: { text: string; kind: string | null }) => Promise<void>): Promise<unknown> {
  const response = await fetch(url, {
    body: JSON.stringify(request.body), method: "POST", redirect: "error",
    headers: { "anthropic-version": "2023-06-01", "Content-Type": "application/json", "x-api-key": request.apiKey, Accept: "text/event-stream" },
    signal: AbortSignal.any([AbortSignal.timeout(request.timeoutMs), ...(request.signal ? [request.signal] : [])]),
  });
  if (!response.ok) throw new Error(`Amux Claude 流式请求失败（HTTP ${response.status}）`);
  if (!response.headers.get("content-type")?.includes("text/event-stream")) throw new Error("Amux 网关未返回流式响应");
  if (!response.body) throw new Error("Amux Claude 缺少响应流");
  const reader = response.body.getReader(); const decoder = new TextDecoder(); const sse = new SseDecoder();
  const blocks = new Map<number, { name: string; type: string; json: string; text: string; input: unknown }>();
  let stopped = false; let previous = "";
  try {
    while (true) {
      const chunk = await reader.read();
      const frames = sse.push(decoder.decode(chunk.value, { stream: !chunk.done }));
      for (const frame of frames) {
        const event = parseStreamJson(frame.data);
        if (!isRecord(event)) continue;
        if (event.type === "error") throw new Error("Amux Claude 流式生成失败");
        if (event.type === "content_block_start" && isRecord(event.content_block) && typeof event.index === "number") {
          const block = event.content_block;
          blocks.set(event.index, { name: String(block.name ?? ""), type: String(block.type), json: "", text: typeof block.text === "string" ? block.text : "", input: block.input });
        }
        if (event.type === "content_block_delta" && typeof event.index === "number" && isRecord(event.delta)) {
          const block = blocks.get(event.index);
          if (!block) continue;
          if (event.delta.type === "input_json_delta" && typeof event.delta.partial_json === "string") block.json += event.delta.partial_json;
          if (event.delta.type === "text_delta" && typeof event.delta.text === "string") block.text += event.delta.text;
          if ((block.type === "tool_use" && block.name === schemaName) || block.type === "text") {
            const fields = rootStringFields(block.type === "tool_use" ? block.json : block.text);
            if (fields.message !== undefined) {
              const key = JSON.stringify([fields.message, fields.kind ?? null]);
              if (key !== previous) { previous = key; await onDelta({ text: fields.message, kind: fields.kind ?? null }); }
            }
          }
        }
        // A refused or truncated tool call may end in the middle of its JSON input.
        if (event.type === "message_delta" && isRecord(event.delta)) {
          assertUsableStopReason(event.delta.stop_reason);
        }
        if (event.type === "message_stop") stopped = true;
      }
      if (chunk.done || stopped) break;
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  if (!stopped) throw new Error("Amux Claude 响应流意外中断");
  return {
    content: [...blocks.values()].map((block) => block.type === "tool_use"
      ? { type: block.type, name: block.name, input: block.json ? parseStreamJson(block.json) : block.input }
      : { type: block.type, text: block.text }),
  };
}

function parseStreamJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error("Amux Claude 返回的内容不是有效 JSON");
  }
}

/** The strict tool gateway rejects maxItems. Keep the original schema for local decoding and validation. */
export function toolInputSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toolInputSchema);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== "maxItems" || value.type !== "array")
    .map(([key, child]) => [key, toolInputSchema(child)]));
}

/** Some gateways serialize nested containers. Decode only where the declared schema requires one. */
function decodeSchemaContainers(value: unknown, rawSchema: unknown, root: unknown = rawSchema, depth = 0): unknown {
  if (depth > 24 || !isRecord(rawSchema)) return value;
  let schema = rawSchema;
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
    const resolved = schema.$ref.slice(2).split("/").reduce<unknown>((current, key) => isRecord(current) ? current[key.replace(/~1/gu, "/").replace(/~0/gu, "~")] : undefined, root);
    if (!isRecord(resolved)) return value;
    schema = resolved;
  }
  const alternatives = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(alternatives) && !alternatives.some((item) => isRecord(item) && item.type === "string")) {
    const container = alternatives.find((item) => isRecord(item) && (item.type === "object" || item.type === "array"));
    if (isRecord(container)) schema = container;
  }
  if (typeof value === "string" && (schema.type === "object" || schema.type === "array")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (schema.type === "array" && Array.isArray(parsed) || schema.type === "object" && isRecord(parsed) && !Array.isArray(parsed)) value = parsed;
    } catch { /* Non-JSON text remains invalid and is rejected by the original validator. */ }
  }
  if (Array.isArray(value) && schema.type === "array") return value.map((item) => decodeSchemaContainers(item, schema.items, root, depth + 1));
  if (isRecord(value) && !Array.isArray(value) && schema.type === "object" && isRecord(schema.properties)) {
    const properties = schema.properties;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeSchemaContainers(item, properties[key], root, depth + 1)]));
  }
  return value;
}

function assertUsableStopReason(reason: unknown): void {
  if (reason === "refusal" || reason === "content_filter") {
    throw new Error("Amux Claude 拒绝了结构化请求");
  }
  if (reason === "max_tokens" || reason === "length") {
    throw new Error("Amux Claude 结构化响应被截断");
  }
}

function anthropicImageSource(url: string): Record<string, string> {
  const dataImage =
    /^data:(image\/(?:gif|jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/iu.exec(
      url,
    );
  if (dataImage) {
    return {
      data: dataImage[2] ?? "",
      media_type: (dataImage[1] ?? "image/png").toLowerCase(),
      type: "base64",
    };
  }
  if (url.startsWith("data:")) {
    throw new Error("Amux Claude 收到不支持的 data URL 图片格式");
  }
  return { type: "url", url };
}

async function defaultTransport(
  url: string,
  request: AmuxClaudeTransportRequest,
): Promise<unknown> {
  const response = await fetch(url, {
    body: JSON.stringify(request.body),
    headers: {
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
      "x-api-key": request.apiKey,
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(request.timeoutMs), ...(request.signal ? [request.signal] : [])]),
  });
  const payload: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  });
  if (!response.ok) {
    throw new Error(
      `Amux Claude 请求失败（HTTP ${response.status}）：${errorMessage(payload)}`,
    );
  }
  return payload;
}

function responseText(response: unknown): string {
  if (!isRecord(response)) {
    throw new Error("Amux Claude 响应格式无效");
  }
  if (Array.isArray(response.content)) {
    return textFromBlocks(response.content);
  }
  if (!Array.isArray(response.choices)) {
    throw new Error("Amux Claude 响应缺少 content");
  }
  const first = response.choices[0];
  if (isRecord(first)) assertUsableStopReason(first.finish_reason);
  if (!isRecord(first) || !isRecord(first.message)) {
    throw new Error("Amux Claude 响应缺少 message");
  }
  const content = first.message.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? textFromBlocks(content)
        : "";
  if (text.trim().length === 0) {
    throw new Error("Amux Claude 响应缺少文本内容");
  }
  return text;
}

function responseToolInput(
  response: unknown,
  expectedToolName: string,
): unknown | undefined {
  if (!isRecord(response) || !Array.isArray(response.content)) {
    return undefined;
  }
  const toolUse = response.content.find(
    (block) =>
      isRecord(block) &&
      block.type === "tool_use" &&
      block.name === expectedToolName &&
      "input" in block,
  );
  return isRecord(toolUse) ? toolUse.input : undefined;
}

function textFromBlocks(blocks: readonly unknown[]): string {
  const text = blocks
    .map((block) =>
      isRecord(block) && typeof block.text === "string" ? block.text : "",
    )
    .join("");
  if (text.trim().length === 0) {
    throw new Error("Amux Claude 响应缺少文本内容");
  }
  return text;
}

function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ?? trimmed;
}

function parseStructuredJson<T>(
  value: string,
  parse: (value: unknown) => T,
): T {
  let schemaError: unknown;
  for (const candidate of jsonCandidates(value)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    try {
      return parse(parsed);
    } catch (error) {
      schemaError = error;
    }
  }
  if (schemaError !== undefined) {
    throw schemaError;
  }
  throw new Error("Amux Claude 返回的内容不是有效 JSON");
}

function jsonCandidates(value: string): string[] {
  const candidates = new Set<string>();
  const trimmed = value.trim();
  if (trimmed) {
    candidates.add(stripCodeFence(trimmed));
  }
  for (const match of value.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)) {
    if (match[1]?.trim()) {
      candidates.add(match[1].trim());
    }
  }
  for (const candidate of balancedJsonValues(value)) {
    candidates.add(candidate);
  }
  return [...candidates];
}

function balancedJsonValues(value: string): string[] {
  const candidates: string[] = [];
  for (let start = 0; start < value.length; start += 1) {
    const opening = value[start];
    if (opening !== "{" && opening !== "[") continue;
    const stack: string[] = [opening];
    let inString = false;
    let escaped = false;
    for (let index = start + 1; index < value.length; index += 1) {
      const character = value[index];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (character === "\\") {
          escaped = true;
        } else if (character === '"') {
          inString = false;
        }
        continue;
      }
      if (character === '"') {
        inString = true;
      } else if (character === "{" || character === "[") {
        stack.push(character);
      } else if (character === "}" || character === "]") {
        const expected = character === "}" ? "{" : "[";
        if (stack.at(-1) !== expected) break;
        stack.pop();
        if (stack.length === 0) {
          candidates.push(value.slice(start, index + 1));
          start = index;
          break;
        }
      }
    }
  }
  return candidates;
}

function errorMessage(payload: unknown): string {
  if (isRecord(payload) && isRecord(payload.error)) {
    return typeof payload.error.message === "string"
      ? payload.error.message
      : "未知错误";
  }
  return "未知错误";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
