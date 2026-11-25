import { draftRepository, draftWriter, serializeDraft } from "../../components/drafts/draft-repository";
import { privateRequestSignal } from "../auth/private-fetch";

// Only identities enter view preferences. The submitted name belongs to the account's draft store.
function key(account: string, project: string, kind: "opened" | "creating") {
  return JSON.stringify(["collection-workbench", account, project, kind]);
}
export type SeriesIntent = { hero: string; receipt: string | null };
type PageIntent = { intent: SeriesIntent; name: string; writing: Promise<void> };
const sessions = new WeakMap<AbortSignal, Map<string, PageIntent>>();
let sequence = 0;
function page() {
  const lifetime = privateRequestSignal();
  let records = sessions.get(lifetime);
  if (!records) { records = new Map(); sessions.set(lifetime, records); }
  return records;
}
function draftKey(account: string, project: string, intent: SeriesIntent) {
  return JSON.stringify([account, project, "collection:create", intent.hero, intent.receipt]);
}
const validId = (id: unknown): id is string => typeof id === "string" && !!id && id.trim() === id && id.length <= 128;
function storedIntent(account: string, project: string): SeriesIntent | null {
  try {
    const raw = sessionStorage.getItem(key(account, project, "creating"));
    if (!raw) return null;
    if (!raw.startsWith("[")) return validId(raw) ? { hero: raw, receipt: null } : null;
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids) && ids.length === 2 && validId(ids[0]) && validId(ids[1]) ? { hero: ids[0], receipt: ids[1] } : null;
  } catch { return null; }
}
export function pendingSeriesIntent(account: string | undefined, project: string): SeriesIntent | null {
  return account ? page().get(key(account, project, "creating"))?.intent ?? storedIntent(account, project) : null;
}
export function rememberedSeries(account: string | undefined, project: string, kind: "opened" | "creating") {
  if (!account) return null;
  if (kind === "creating") return pendingSeriesIntent(account, project)?.hero ?? null;
  try {
    const saved = localStorage.getItem(key(account, project, kind));
    return validId(saved) ? saved : null;
  }
  catch { return null; }
}
export function rememberSeries(account: string | undefined, project: string, kind: "opened" | "creating", id: string) {
  if (!account) return;
  try { (kind === "opened" ? localStorage : sessionStorage).setItem(key(account, project, kind), id); }
  catch { /* Editing and in-page retry remain available. */ }
}
// Slow or unavailable local storage must not prevent an explicit server request.
function bounded<T>(operation: Promise<T>, fallback: T) {
  return new Promise<T>(resolve => {
    const timer = window.setTimeout(() => resolve(fallback), 800);
    void operation.then(resolve, () => resolve(fallback)).finally(() => window.clearTimeout(timer));
  });
}

export async function submitSeriesIntent(account: string | undefined, project: string, hero: string, name: string): Promise<SeriesIntent> {
  const intent = { hero, receipt: `${draftWriter}:${++sequence}` };
  if (!account) return intent;
  const previous = pendingSeriesIntent(account, project);
  if (previous) clearSeriesIntent(account, project, previous.hero, previous.receipt);
  const storageKey = key(account, project, "creating");
  try { sessionStorage.setItem(storageKey, JSON.stringify([hero, intent.receipt])); } catch { /* In-page retry still works. */ }
  const value = { name };
  const writing = serializeDraft(value) === JSON.stringify(value)
    ? draftRepository.write({ key: draftKey(account, project, intent), accountId: account, baseline: "null", value }, 0, { preserveConflict: false })
      .then(() => undefined, () => undefined)
    : Promise.resolve();
  page().set(storageKey, { intent, name, writing });
  await bounded(writing, undefined);
  return intent;
}

export async function submittedSeriesName(account: string | undefined, project: string, intent: SeriesIntent): Promise<string | null> {
  if (!account || !intent.receipt) return null;
  const inPage = page().get(key(account, project, "creating"));
  if (inPage?.intent.receipt === intent.receipt && inPage.intent.hero === intent.hero) return inPage.name;
  const record = await bounded(draftRepository.read<{ name: string }>(draftKey(account, project, intent)), undefined);
  return record?.accountId === account && typeof record.value?.name === "string" && record.value.name.length <= 80 ? record.value.name : null;
}

export function clearSeriesIntent(account: string | undefined, project: string, hero: string, receipt?: string | null) {
  if (!account) return;
  const storageKey = key(account, project, "creating");
  const current = pendingSeriesIntent(account, project);
  if (!current || current.hero !== hero || (receipt !== undefined && current.receipt !== receipt)) return;
  const records = page(), writing = records.get(storageKey)?.writing;
  records.delete(storageKey);
  try {
    const stored = storedIntent(account, project);
    if (stored?.hero === hero && stored.receipt === current.receipt) sessionStorage.removeItem(storageKey);
  } catch { /* Optional tab-level recovery. */ }
  if (current.receipt) {
    const recordKey = draftKey(account, project, current);
    void Promise.resolve(writing).then(async () => {
      const saved = await draftRepository.read(recordKey);
      if (saved) await draftRepository.remove(recordKey, saved.revision, saved.value);
    }).catch(() => undefined);
  }
}
