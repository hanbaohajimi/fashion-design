import type { CollectionDna } from "./collection-types";

const fields = {
  silhouettes: "廓形关键词", fabrics: "面料关键词", moodWords: "情绪关键词", signatureDetails: "标志性细节",
} as const;
export type DnaTermField = keyof typeof fields;
// Matches updateDnaSchema: optional lists may be empty; nonempty entries use trimmed UTF-16 lengths.
const maxItems = 12;
const maxLength = 64;

export function parseDnaTerms(text: string): string[] {
  return text.split(/[，,\n]/u).map(item => item.trim()).filter(Boolean);
}

export function validateDnaTermField(field: DnaTermField, values: readonly string[]): string | undefined {
  const errors: string[] = [];
  if (values.length > maxItems) errors.push(`${fields[field]}最多 ${maxItems} 项，当前 ${values.length} 项。`);
  const invalid = values.findIndex(value => !value.trim() || value.trim().length > maxLength);
  if (invalid >= 0) {
    const length = values[invalid]?.trim().length ?? 0;
    errors.push(length ? `${fields[field]}第 ${invalid + 1} 项最多 ${maxLength} 个字符，当前 ${length} 个。`
      : `${fields[field]}第 ${invalid + 1} 项为空，请填写或移除。`);
  }
  return errors.length ? errors.join(" ") : undefined;
}

export function validateCollectionDnaTerms(dna: Pick<CollectionDna, DnaTermField>): Partial<Record<DnaTermField, string>> {
  const errors: Partial<Record<DnaTermField, string>> = {};
  for (const field of Object.keys(fields) as DnaTermField[]) {
    const message = validateDnaTermField(field, dna[field]);
    if (message) errors[field] = message;
  }
  return errors;
}
