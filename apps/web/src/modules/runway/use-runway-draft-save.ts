"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { runwayEditableDraftSchema, type RunwayShowView } from "@fashion/shared";
import { useDraftScope } from "../../components/drafts/use-persistent-draft";
import { privateRequestSignal } from "../auth/private-fetch";
import { StudioApiError } from "../studio/studio-api";
import type { useStudioForm } from "../studio/use-studio-form";
import { fetchRunwayShow, saveRunwayShow } from "./runway-api";
import { RUNWAY_NEW_SHOW_WITH_MUSIC } from "./runway-ui";
import {
  beginCreate, boundDraft, clearCreate, finishBoundDraft, keepBoundDraft, mergeShowDraft, readCreateReceipt, retainLaterEdits, sameDraft, showDraft,
  type CreateReceipt, type MergeChoices, type ShowDraft,
} from "./runway-draft-recovery";

export function useRunwayDraftSave(projectId: string, existing: RunwayShowView | undefined,
  form: ReturnType<typeof useStudioForm<ShowDraft>>, onSavedShow: (value: RunwayShowView) => void) {
  const draftScope = useDraftScope();
  const { accountId, editor, projectId: ownerProjectId } = draftScope ?? {};
  const scope = useMemo(() => accountId && editor && projectId === ownerProjectId ? {
    projectId, accountId, editor,
  } : null, [projectId, accountId, editor, ownerProjectId]);
  const existingId = existing?.id;
  const [base, setBase] = useState(existing);
  const [retainedHere, setRetainedHere] = useState<{ id: string; title: string; conflict: boolean } | null>(null);
  const [pending, setPending] = useState<CreateReceipt | null>(null);
  const [ready, setReady] = useState(!scope || Boolean(existing));
  const [stale, setStale] = useState(false);
  const [latest, setLatest] = useState<RunwayShowView | null>(null);
  const [choices, setChoices] = useState<MergeChoices>({});
  const [reading, setReading] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const { setError } = form;
  const restoreBound = useEffectEvent((held: NonNullable<ReturnType<typeof boundDraft>>) => {
    form.reset(showDraft(held.show));
    form.setDraft(held.value);
    setBase(held.show);
    setRetainedHere({ id: held.show.id, title: held.show.title, conflict: held.conflict });
  });
  useEffect(() => {
    let active = true;
    if (!existingId && scope && form.recovery.ready) {
      const held = boundDraft(scope);
      void (held ? Promise.resolve(null) : readCreateReceipt(scope)).then(result => {
        if (!active) return;
        if (held) restoreBound(held);
        setPending(result);
      })
        .catch(error => { if (active) setError(error instanceof Error ? error.message : "本机的创建记录无法核对。"); })
        .finally(() => { if (active) setReady(true); });
    }
    return () => { active = false; controller.current?.abort(); };
  }, [existingId, scope, setError, form.recovery.ready]);

  // A locally restored draft may omit temporary URL text. The original in-page
  // request still contains the exact fields the user explicitly submitted.
  const prior = pending?.input ?? base;
  const raw = form.draft;
  const withMusic = base ? raw.draft.withMusic : pending?.input.draft.withMusic ?? RUNWAY_NEW_SHOW_WITH_MUSIC;
  const value = useMemo<ShowDraft>(() => ({
    title: raw.title ?? prior?.title ?? "",
    draft: { ...raw.draft, prompt: raw.draft.prompt ?? prior?.draft.prompt ?? "", withMusic },
  }), [raw, prior, withMusic]);
  useLayoutEffect(() => {
    if (scope && retainedHere && base) keepBoundDraft(scope, { show: base, value, conflict: retainedHere.conflict });
  }, [scope, retainedHere, base, value]);
  const merge = base && latest ? mergeShowDraft(base, value, latest, choices) : null;
  async function reload() {
    if (!base || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setReading(true);
    try {
      const show = await fetchRunwayShow(projectId, base.id, request.signal);
      request.signal.throwIfAborted();
      if (show.id !== base.id || show.projectId !== projectId || show.version < base.version) throw new Error("未取得当前作品的最新版本，请重新核对。");
      if (show.archived) throw new Error("该服装秀已归档，请恢复作品后重新核对。本页修改已保留。");
      setError(null); setLatest(show); setChoices({});
    } catch (error) {
      if (!request.signal.aborted) setError(error instanceof Error ? error.message : "最新版本读取失败，请重试。");
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setReading(false);
    }
  }
  function apply() {
    if (!latest || !merge || merge.conflicts.some(key => !choices[key])) return;
    const baseline = showDraft(latest);
    void form.recovery.checkpoint(merge.value, JSON.stringify(baseline));
    form.reset(baseline);
    form.setDraft(merge.value);
    setBase(latest); setLatest(null); setStale(false);
    if (sameDraft(merge.value, baseline)) {
      if (retainedHere) finishBoundDraft(scope, latest.id);
      setRetainedHere(null); onSavedShow(latest);
    }
  }

  async function save() {
    if (stale || !ready || !form.recovery.ready || reading || base?.archived) return;
    if (draftScope && !scope) { setError("工作区已切换，请回到原作品继续保存。"); return; }
    const parsed = runwayEditableDraftSchema.safeParse(value.draft);
    if (!pending && (!value.title.trim() || !parsed.success)) {
      setError(!value.title.trim() ? "请填写服装秀名称" : parsed.error?.issues[0]?.message ?? "请检查需求资料");
      return;
    }
    let rebound: RunwayShowView | undefined;
    let localConflict = false;
    const account = privateRequestSignal();
    const confirmed = await form.submit(async (key, isActive) => {
      let receipt = pending;
      const current = { title: value.title.trim(), draft: parsed.data ?? value.draft };
      if (!base && !receipt) {
        const newKey = crypto.randomUUID();
        receipt = await beginCreate(scope, { ...current, requestKey: newKey });
        if (form.isMounted()) setPending(receipt);
        if (receipt.input.requestKey !== newKey) throw new Error("有一条尚未核实的创建请求，请先确认原创建请求。");
      }
      account.throwIfAborted();
      if (!isActive()) throw new Error("已离开当前作品。");
      let saved: RunwayShowView;
      try {
        saved = await saveRunwayShow(projectId, receipt ? showDraft(receipt.input) : current, receipt?.input.requestKey ?? key, base);
      } catch (error) {
        if (error instanceof StudioApiError && base && error.status === 409 && form.isMounted()) setStale(true);
        if (receipt && error instanceof StudioApiError && [400, 404, 409, 422].includes(error.status)) {
          await clearCreate(receipt);
          if (form.isMounted()) setPending(null);
        }
        throw error;
      }
      account.throwIfAborted();
      if (!isActive()) throw new Error("已离开当前作品。");
      if (!saved.id || saved.projectId !== projectId || (base && saved.id !== base.id)) throw new Error("未取得当前作品的保存回执，请重试原请求。");
      if (receipt) {
        if (form.dirty && !sameDraft(receipt.input, current)) {
          const handoff = scope ? await retainLaterEdits(scope, receipt, value, saved) : "unavailable";
          if (handoff !== "retained") { rebound = saved; localConflict = handoff === "conflict"; }
        }
        await clearCreate(receipt);
      }
      if (form.isMounted()) {
        setPending(null); setBase(saved);
        if (!rebound) {
          if (retainedHere) finishBoundDraft(scope, saved.id);
          setRetainedHere(null); onSavedShow(saved);
        }
      }
    }, base ? `runway-save-${base.version}` : "runway-create");
    if (confirmed && rebound && form.isMounted()) {
      form.reset(showDraft(rebound));
      form.setDraft(value);
      setRetainedHere({ id: rebound.id, title: rebound.title, conflict: localConflict });
    }
  }
  return { value, ready, pending, retainedHere, archived: base?.archived, merge, choices, setChoices, latest, stale, reading, apply, reload, save };
}
