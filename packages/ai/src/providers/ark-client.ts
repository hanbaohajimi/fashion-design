export const ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";
export const ARK_IMAGE_MODEL = "doubao-seedream-5-5-261028";
export const ARK_VIDEO_MODEL = "doubao-seedance-2-5-flash-261115";

export function arkConfigured(): boolean {
  return Boolean(process.env.ARK_API_KEY?.trim());
}

export class ArkHttpError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`火山方舟请求失败（HTTP ${status}）`);
    this.name = "ArkHttpError";
  }
}

export class ArkClient {
  constructor(
    private readonly transport: typeof fetch = fetch,
    private readonly apiKey = () => process.env.ARK_API_KEY?.trim(),
  ) {}

  async request(path: string, signal: AbortSignal, payload?: object): Promise<unknown> {
    const key = this.apiKey();
    if (!key) throw new ArkHttpError(401);
    const response = await this.transport(ARK_BASE_URL + path, {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(payload ? { "Content-Type": "application/json" } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      signal,
      redirect: "error",
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const code = (body as { error?: { code?: unknown } } | undefined)?.error?.code;
      throw new ArkHttpError(response.status, typeof code === "string" && /^[a-z0-9_.-]{1,96}$/iu.test(code) ? code : undefined);
    }
    return body;
  }
}
