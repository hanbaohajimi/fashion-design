import type { CanvasCreationDraft, CreationInputBinding } from "./canvas-creations";

/** The key is the number the designer sees; its value identifies the same input after edits. */
export type ReferenceNumbers = Readonly<Record<string, string>>;
export const missingReferenceMark = "【待补引用】";
const numberedToken = /(?:图|素材)[1-9]\d*/gu;

export function isNumberedImage(input: CreationInputBinding, payload: Record<string, unknown>, module?: string) {
  return Boolean(input.assetId || module === "image" || (payload.mediaKind !== "audio" && payload.mediaKind !== "video" && (
    payload.assetId || payload.fileAssetId || [payload.imageUrl, payload.thumbnailUrl, payload.url].some(url => typeof url === "string" && /^(https?:\/\/|\/)/u.test(url))
  )));
}

export function renumberDiscussion(prompt: string, before: readonly string[], after: readonly string[]) {
  const labels = (ids: readonly string[]) => Object.fromEntries(ids.map((id, index) => [`图${index + 1}`, id]));
  return rewriteReferenceNumbers(prompt, labels(before), labels(after));
}

export function creationReferenceNumbers(inputs: readonly CreationInputBinding[], isImage: (input: CreationInputBinding) => boolean): ReferenceNumbers {
  let images = 0;
  return Object.fromEntries(inputs.map((input, index) => [
    isImage(input) ? `图${++images}` : `素材${index + 1}`, input.id,
  ]));
}

export function rewriteReferenceNumbers(prompt: string, before: ReferenceNumbers, after: ReferenceNumbers): string {
  const labels = new Map(Object.entries(after).map(([label, id]) => [id, label]));
  return prompt.replace(numberedToken, token => {
    const id = before[token];
    return id === undefined ? token : labels.get(id) ?? missingReferenceMark;
  });
}

export function numberCreationDraft(draft: CanvasCreationDraft, numbers: ReferenceNumbers, previous: ReferenceNumbers = draft.promptReferences ?? {}): CanvasCreationDraft {
  const prompt = rewriteReferenceNumbers(draft.prompt, previous, numbers);
  const used = new Set(prompt.match(numberedToken));
  const references = Object.entries(numbers).filter(([token]) => used.has(token));
  const result = { ...draft, prompt };
  if (references.length) result.promptReferences = Object.fromEntries(references);
  else delete result.promptReferences;
  return result;
}
