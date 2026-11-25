"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudioDocumentView } from "@fashion/shared";
import { Button, Notice } from "../../components/ui";
import { draftRepository, serializeDraft, type DraftRecord } from "../../components/drafts/draft-repository";
import { userFacingError } from "../../components/user-facing-error";
import { sendStudioSave, StudioApiError } from "./studio-api";
import {
  acknowledgeRecoveredStudioSave, carryStudioSaveDraft, confirmStudioSave, pendingPlanningSaves,
  STUDIO_SAVES_CHANGED, studioSaveInFlight, studioSaveLabel, type PendingStudioSave,
} from "./studio-save-recovery";
import styles from "./studio.module.css";

type Receipt = DraftRecord<PendingStudioSave>;

export function PlanningSaveRecovery({ accountId, projectId, collectionId, canEdit, onConfirmed, onReload }: {
  accountId: string; projectId: string; collectionId: string; canEdit: boolean;
  onConfirmed: (document: StudioDocumentView, objectKey: string) => void;
  onReload: () => Promise<unknown>;
}) {
  const [records, setRecords] = useState<Receipt[]>([]);
  const [readError, setReadError] = useState(false);
  const [issue, setIssue] = useState<{ text: string; conflict: boolean } | null>(null);
  const [confirmedName, setConfirmedName] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const flight = useRef(false);
  const active = useRef(false);
  const latest = useRef({ canEdit, onConfirmed, onReload });
  useLayoutEffect(() => { latest.current = { canEdit, onConfirmed, onReload }; }, [canEdit, onConfirmed, onReload]);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const serial = ++generation.current;
    return pendingPlanningSaves(accountId, projectId, collectionId).then(current => {
      if (!active.current || serial !== generation.current) return;
      setRecords(current);
      setReadError(false);
    }, () => {
      if (active.current && serial === generation.current) setReadError(true);
    });
  }, [accountId, projectId, collectionId]);
  useEffect(() => {
    void refresh();
    window.addEventListener(STUDIO_SAVES_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(STUDIO_SAVES_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const confirm = async (record: Receipt) => {
    if (flight.current || !latest.current.canEdit) return;
    flight.current = true;
    setBusy(record.key);
    setIssue(null);
    setConfirmedName(null);
    try {
      const stored = await draftRepository.read(record.key);
      if (!active.current || !latest.current.canEdit || stored?.revision !== record.revision ||
          serializeDraft(stored.value) !== serializeDraft(record.value)) return;
      const saved = await confirmStudioSave(record, operation => sendStudioSave(projectId, operation));
      if (!active.current) return;
      await carryStudioSaveDraft(record, saved);
      acknowledgeRecoveredStudioSave(record);
      if (active.current) {
        setConfirmedName(studioSaveLabel(record.value.operation));
        latest.current.onConfirmed(saved, record.value.objectKey);
        await latest.current.onReload();
      }
    } catch (cause) {
      if (!active.current) return;
      const conflict = cause instanceof StudioApiError && cause.status === 409;
      setIssue({ conflict, text: conflict ? "项目中已有更新的款式修订。本机草稿已保留，可读取最新规划后核对。"
        : userFacingError(cause, "尚未确认保存结果，请重试。") });
    } finally {
      flight.current = false;
      if (active.current) { setBusy(null); void refresh(); }
    }
  };
  const visible = records.filter(record => busy === record.key || !studioSaveInFlight(record.key));
  if (!readError && !issue && !confirmedName && !visible.length) return null;
  return <section className={styles.stack} aria-label="款式规划保存回执">
    {readError && <Notice tone="error" action={<Button onClick={() => void refresh()}>重试读取</Button>}>
      无法读取本机保存记录。
    </Notice>}
    {confirmedName && <Notice tone="success" onClose={() => setConfirmedName(null)}>已确认保存「{confirmedName}」。</Notice>}
    {issue && <Notice tone="error" action={issue.conflict ? <Button onClick={() => void onReload()}>读取最新规划</Button> : undefined}>
      {issue.text}
    </Notice>}
    {visible.map(record => <Notice key={record.key} tone="warning" action={canEdit && <Button
      disabled={Boolean(busy) || readError} loading={busy === record.key} onClick={() => void confirm(record)}>继续确认保存</Button>}>
      「{studioSaveLabel(record.value.operation)}」的保存回执待确认。
    </Notice>)}
  </section>;
}
