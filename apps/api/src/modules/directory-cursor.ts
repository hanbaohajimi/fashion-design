import { z } from "zod";

const position = z.strictObject({ scope: z.string(), date: z.iso.datetime(), id: z.string().min(1).max(256) });

/** Seek by the last record's values so its removal cannot invalidate the following page. */
export function readDirectoryCursor(value: string | undefined, scope: string, invalid: () => Error) {
  if (value === undefined) return null;
  if (value.length > 2000 || !/^[\w-]+$/u.test(value)) throw invalid();
  try {
    const point = position.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    if (point.scope === scope) return { updatedAt: new Date(point.date), id: point.id };
  } catch { /* Report the directory's own recovery action. */ }
  throw invalid();
}

export function writeDirectoryCursor(scope: string, last: { id: string; updatedAt: string }) {
  return Buffer.from(JSON.stringify({ scope, date: last.updatedAt, id: last.id })).toString("base64url");
}
