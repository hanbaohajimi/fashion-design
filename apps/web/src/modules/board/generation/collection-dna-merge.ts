import type { CollectionDna, PaletteColor } from "./collection-types";
import { PALETTE_LIMIT, isPaletteHex } from "../../palette/color-exploration";

const dnaFields = ["palette", "fabrics", "moodWords", "silhouettes", "referenceFileIds", "signatureDetails"] as const;
export type DnaField = typeof dnaFields[number];
export type DnaChoices = Partial<Record<DnaField, "local" | "server">>;

export function dnaFieldLock(dna: CollectionDna, field: DnaField) {
  return field === "referenceFileIds" || field === "signatureDetails" ? undefined : dna.locks[field];
}

export function dnaFieldSignature(dna: CollectionDna, field: DnaField) {
  const values = field === "palette" ? dna.palette.map(color => [color.hex.toLowerCase(), color.name.trim()]) : dna[field];
  return JSON.stringify([values, dnaFieldLock(dna, field)]);
}

function applyField(target: CollectionDna, source: CollectionDna, field: DnaField): CollectionDna {
  const lock = dnaFieldLock(source, field);
  return { ...target, [field]: source[field], locks: lock === undefined ? target.locks : { ...target.locks, [field]: lock } };
}

/** A later attempted rollback may never reach the server. Keep each earlier outstanding change until acknowledged. */
export function rememberUnconfirmedDna(base: CollectionDna, previous: CollectionDna | undefined, attempted: CollectionDna): CollectionDna {
  if (!previous) return attempted;
  let remembered = attempted;
  for (const field of dnaFields) {
    const baseline = dnaFieldSignature(base, field);
    if (dnaFieldSignature(attempted, field) === baseline && dnaFieldSignature(previous, field) !== baseline) {
      remembered = applyField(remembered, previous, field);
    }
  }
  return remembered;
}

/** Merge append-only palettes around shared additions, preserving the relative order of both lists. */
function mergeAdditions(base: CollectionDna, local: CollectionDna, server: CollectionDna): PaletteColor[] | null {
  if (base.locks.palette !== local.locks.palette || base.locks.palette !== server.locks.palette) return null;
  const hex = (color: PaletteColor) => color.hex.toLowerCase();
  const keepsBase = (palette: readonly PaletteColor[]) => palette.length > base.palette.length &&
    base.palette.every((color, i) => {
      const next = palette[i];
      return next && hex(color) === hex(next) && color.name.trim() === next.name.trim();
    });
  if (!keepsBase(local.palette) || !keepsBase(server.palette)) return null;
  const ours = local.palette.slice(base.palette.length);
  const theirs = server.palette.slice(base.palette.length);
  if ([...base.palette, ...ours, ...theirs].some(color => !isPaletteHex(color.hex) || !color.name.trim())) return null;
  const ourHexes = new Set(ours.map(hex));
  const theirHexes = new Set(theirs.map(hex));
  const ourShared = ours.filter(color => theirHexes.has(hex(color)));
  const theirShared = theirs.filter(color => ourHexes.has(hex(color)));
  // A repeated common HEX has no durable occurrence ID. Different names or orders need human review.
  if (ourShared.length !== theirShared.length || new Set(ourShared.map(hex)).size !== ourShared.length ||
      ourShared.some((color, i) => {
        const other = theirShared[i];
        return !other || hex(color) !== hex(other) || color.name.trim() !== other.name.trim();
      })) return null;
  const merged = server.palette.slice(0, base.palette.length);
  let ourStart = 0, theirStart = 0;
  for (const anchor of theirShared) {
    const theirPosition = theirs.findIndex(color => hex(color) === hex(anchor));
    const ourPosition = ours.findIndex(color => hex(color) === hex(anchor));
    merged.push(...theirs.slice(theirStart, theirPosition), ...ours.slice(ourStart, ourPosition), anchor);
    ourStart = ourPosition + 1;
    theirStart = theirPosition + 1;
  }
  merged.push(...theirs.slice(theirStart), ...ours.slice(ourStart));
  return merged.length <= PALETTE_LIMIT ? merged : null;
}

/** An unacknowledged append followed by a local removal must not reappear through a later server append. */
function revivesRemovedColor(sent: readonly PaletteColor[], local: readonly PaletteColor[], joined: readonly PaletteColor[]) {
  const occurrences = (colors: readonly PaletteColor[], hex: string) => colors.filter(color => color.hex.toLowerCase() === hex).length;
  return sent.some(color => {
    const hex = color.hex.toLowerCase();
    const localCount = occurrences(local, hex);
    return occurrences(sent, hex) > localCount && occurrences(joined, hex) > localCount;
  });
}

export function mergeCollectionDna(base: CollectionDna, local: CollectionDna, server: CollectionDna,
  choices: DnaChoices = {}, uncertain?: CollectionDna): { value: CollectionDna; conflicts: DnaField[] } {
  let value = server;
  const conflicts: DnaField[] = [];
  for (const field of dnaFields) {
    const initial = dnaFieldSignature(base, field);
    const ours = dnaFieldSignature(local, field);
    const theirs = dnaFieldSignature(server, field);
    if (ours === theirs) continue;
    const sent = uncertain && dnaFieldSignature(uncertain, field);
    if (theirs === initial || (sent !== undefined && theirs === sent)) {
      value = applyField(value, local, field);
      continue;
    }
    // A local return to the baseline after sending a different value is still an edit.
    if (ours === initial && (sent === undefined || sent === initial)) continue;
    if (field === "palette") {
      const joined = mergeAdditions(base, local, server);
      if (joined && (!uncertain || sent === initial || !revivesRemovedColor(uncertain.palette, local.palette, joined))) {
        value = { ...value, palette: joined };
        continue;
      }
    }
    if (!choices[field]) conflicts.push(field);
    if (choices[field] !== "server") value = applyField(value, local, field);
  }
  return { value, conflicts };
}
