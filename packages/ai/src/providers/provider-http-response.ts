export function safeBodyText(body: unknown): string {
  try {
    return (
      typeof body === "string" ? body : JSON.stringify(body)
    ).toLowerCase();
  } catch {
    return "";
  }
}

export async function parseJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 2_000) };
  }
}
