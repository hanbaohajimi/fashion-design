import { runwayCreateShowSchema, type RunwayDraft, type RunwayShowView } from "@fashion/shared";
import { DraftConflict, draftRepository, serializeDraft, type DraftRecord } from "../../components/drafts/draft-repository";
import type { DraftScope } from "../../components/drafts/use-persistent-draft";
import { privateRequestSignal } from "../auth/private-fetch";

export type ShowDraft = { title: string; draft: RunwayDraft };
type CreateInput = ShowDraft & { requestKey: string };
interface BoundDraft { show: RunwayShowView; value: ShowDraft; conflict: boolean }
interface PageReceipts { pending?: CreateReceipt; bound?: BoundDraft; resolved: Set<string> }
export type CreateReceipt = { input: CreateInput; record?: DraftRecord<CreateInput>; page?: PageReceipts; writeUncertain?: boolean };
const pageReceipts = new WeakMap<AbortSignal, Map<string, PageReceipts>>();
type Role = RunwayDraft["inputs"][number]["kind"];
const roles = ["model", "cloth", "background"] as const;
export const draftLabels = {
  title: "服装秀名称", prompt: "秀场需求", modelCount: "出场人数",
  model: "模特参考", cloth: "服装参考", background: "秀场背景",
} as const;
export type DraftField = keyof typeof draftLabels;
export type MergeChoices = Partial<Record<DraftField, "local" | "server">>;
const fieldKeys = Object.keys(draftLabels) as DraftField[];

export const showDraft = (show: ShowDraft): ShowDraft => ({ title: show.title, draft: show.draft });
function fields(value: ShowDraft) {
  const refs = (role: Role) => value.draft.inputs.filter(item => item.kind === role);
  return { title: value.title, prompt: value.draft.prompt, modelCount: value.draft.modelCount,
    model: refs("model"), cloth: refs("cloth"), background: refs("background") };
}
function signature(value: ReturnType<typeof fields>[DraftField]) {
  return JSON.stringify(Array.isArray(value) ? value.map(ref => [ref.kind, ref.sourceType, ref.sourceId]) : value);
}

export function mergeShowDraft(base: ShowDraft, local: ShowDraft, server: ShowDraft, choices: MergeChoices) {
  const before = fields(base), ours = fields(local), theirs = fields(server);
  const conflicts: DraftField[] = [], updated: DraftField[] = [];
  function pick<K extends DraftField>(key: K): ReturnType<typeof fields>[K] {
    const a = signature(before[key]), b = signature(ours[key]), c = signature(theirs[key]);
    if (c !== a && b !== c) updated.push(key);
    if (b === a || b === c) return theirs[key];
    if (c !== a) {
      conflicts.push(key);
      if (choices[key] === "server") return theirs[key];
    }
    return ours[key];
  }
  const title = pick("title"), prompt = pick("prompt"), modelCount = pick("modelCount");
  const withMusic = local.draft.withMusic === base.draft.withMusic ? server.draft.withMusic : local.draft.withMusic;
  const chosen = { model: pick("model"), cloth: pick("cloth"), background: pick("background") };
  // Preserve the exact input order when one source owns all selected groups.
  // On a mixed merge, preserve the selected order within each role.
  const matches = (side: typeof ours) => roles.every(role => signature(side[role]) === signature(chosen[role]));
  const inputs = matches(ours) ? local.draft.inputs : matches(theirs) ? server.draft.inputs
    : [...new Set([...server.draft.inputs, ...local.draft.inputs].map(item => item.kind))].flatMap(role => chosen[role]);
  return { value: { title, draft: { prompt, modelCount, withMusic, inputs } }, conflicts, updated, ours, theirs };
}

export function sameDraft(a: ShowDraft, b: ShowDraft) {
  const left = fields(a), right = fields(b);
  return a.draft.withMusic === b.draft.withMusic && fieldKeys.every(key => signature(left[key]) === signature(right[key]));
}

function receiptKey(scope: DraftScope) {
  return JSON.stringify([scope.accountId, scope.projectId, scope.editor, "runway:create-receipt"]);
}
function pageFor(scope: DraftScope): PageReceipts {
  const lifetime = privateRequestSignal();
  let editors = pageReceipts.get(lifetime);
  if (!editors) { editors = new Map(); pageReceipts.set(lifetime, editors); }
  const key = receiptKey(scope);
  const current = editors.get(key);
  if (current) return current;
  const page: PageReceipts = { resolved: new Set() };
  editors.set(key, page);
  return page;
}
export function boundDraft(scope: DraftScope) { return pageFor(scope).bound; }
export function keepBoundDraft(scope: DraftScope, draft: BoundDraft) { pageFor(scope).bound = draft; }
export function finishBoundDraft(scope: DraftScope | null, id: string) {
  if (!scope) return;
  const page = pageFor(scope);
  if (page.bound?.show.id === id) delete page.bound;
}
function checkedReceipt(record: DraftRecord, scope: DraftScope, page: PageReceipts): CreateReceipt {
  const parsed = runwayCreateShowSchema.safeParse(record.value);
  if (!parsed.success || record.accountId !== scope.accountId || record.key !== receiptKey(scope)) {
    throw new Error("本机的创建记录无法核对，未发送新的请求。");
  }
  return { input: parsed.data, record: record as DraftRecord<CreateInput>, page };
}
export async function readCreateReceipt(scope: DraftScope) {
  const key = receiptKey(scope);
  const page = pageFor(scope);
  const stored = await draftRepository.read(key).catch(() => draftRepository.memory(key));
  if (stored) {
    const receipt = checkedReceipt(stored, scope, page);
    if (!page.resolved.has(receipt.input.requestKey)) return receipt;
    // A confirmed response outlives a failed local delete. Never erase a newer request.
    const removed = await draftRepository.remove(key, stored.revision, stored.value).catch(() => null);
    if (removed) page.resolved.delete(receipt.input.requestKey);
    if (removed === false) {
      const replacement = await draftRepository.read(key).catch(() => draftRepository.memory(key));
      if (replacement) {
        const next = checkedReceipt(replacement, scope, page);
        if (!page.resolved.has(next.input.requestKey)) return next;
      }
    }
  }
  return page.pending ?? null;
}
export async function beginCreate(scope: DraftScope | null, input: CreateInput): Promise<CreateReceipt> {
  if (!scope) return { input };
  const previous = await readCreateReceipt(scope);
  if (previous) return previous;
  const page = pageFor(scope);
  const inPage = (writeUncertain: boolean) => page.pending ??= { input, page, writeUncertain };
  if (serializeDraft(input) !== JSON.stringify(input)) return inPage(false);
  let record: DraftRecord<CreateInput>;
  try {
    record = await draftRepository.write({ key: receiptKey(scope), accountId: scope.accountId, baseline: "null", value: input },
      0, { preserveConflict: false });
  } catch (error) {
    if (error instanceof DraftConflict) {
      const concurrent = checkedReceipt(error.current, scope, page);
      return page.resolved.has(concurrent.input.requestKey) ? inPage(false) : concurrent;
    }
    return await readCreateReceipt(scope) ?? inPage(true);
  }
  return checkedReceipt(record, scope, page);
}
export async function clearCreate(receipt: CreateReceipt) {
  const { record, page, input } = receipt;
  if (page?.pending?.input.requestKey === input.requestKey) delete page.pending;
  if (receipt.writeUncertain || (record && !await draftRepository.remove(record.key, record.revision, record.value).catch(() => false))) {
    page?.resolved.add(input.requestKey);
  }
}
export async function retainLaterEdits(scope: DraftScope, receipt: CreateReceipt, current: ShowDraft, saved: RunwayShowView) {
  const key = JSON.stringify([scope.accountId, scope.projectId, scope.editor, saved.id]);
  if (serializeDraft(current) !== JSON.stringify(current)) return "unavailable";
  try {
    const stored = await draftRepository.read<ShowDraft>(key);
    if (stored) return sameDraft(stored.value, current) ? "retained" : "conflict";
    await draftRepository.write({ key, accountId: scope.accountId, baseline: serializeDraft(showDraft(receipt.input)), value: current },
      0, { preserveConflict: false });
    return "retained";
  } catch (error) { return error instanceof DraftConflict ? "conflict" : "unavailable"; }
}
