import type { TLShape } from "tldraw";
import { readErrorMessage } from "../auth/auth-api";

export async function bindSketchReference(
  projectId: string,
  shapeId: string,
  input: {
    readonly fileId: string;
    readonly fingerprint: string;
    readonly record: TLShape;
  },
): Promise<void> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/board-elements/${encodeURIComponent(shapeId)}/sketch-reference`,
    {
      method: "POST",
      body: JSON.stringify(input),
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    },
  );
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, "草图 AI 引用保存失败"));
  }
}
