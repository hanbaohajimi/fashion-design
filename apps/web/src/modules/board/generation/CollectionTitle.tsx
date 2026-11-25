"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, IconButton, Input } from "../../../components/ui";
import { MotionReceipt } from "../../../components/motion/MotionReceipt";
import { userFacingError } from "../../../components/user-facing-error";
import { privateRequestSignal } from "../../auth/private-fetch";
import { CollectionApiError, fetchCollection, renameCollection } from "./collection-api";
import styles from "./collection-workbench.module.css";

type Edit = { value: string; expected: string; owner: AbortSignal; conflict: boolean; error: string };

export function CollectionTitle({ id, projectId, name, canEdit, onName, children }: {
  id: string; projectId: string; name: string; canEdit: boolean; onName: (name: string) => void; children?: ReactNode;
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const restore = useRef(false);
  const composing = useRef(false);
  const compositionEnd = useRef(-Infinity);
  const errorId = useId();
  const editing = Boolean(edit);
  const owner = edit?.owner;
  useLayoutEffect(() => {
    if (editing) { input.current?.focus(); input.current?.select(); }
    else if (restore.current) { restore.current = false; trigger.current?.focus({ preventScroll: true }); }
  }, [editing]);
  useLayoutEffect(() => {
    if (!owner) return;
    const reset = () => { request.current?.abort(); request.current = null; setBusy(false); setEdit(null); };
    owner.addEventListener("abort", reset);
    return () => { owner.removeEventListener("abort", reset); request.current?.abort(); request.current = null; };
  }, [owner]);
  const close = () => { restore.current = true; composing.current = false; setEdit(null); };
  const target = edit?.value.trim() ?? "";
  const invalid = !target ? "请输入系列名称。" : target.length > 80 ? `系列名称最多 80 个字符，当前 ${target.length} 个。` : "";
  const save = async () => {
    if (!canEdit || !edit || invalid || composing.current || request.current || edit.owner.aborted) return;
    if (edit.value === edit.expected || target === edit.expected) { close(); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, edit.owner]);
    request.current = controller;
    setBusy(true);
    setEdit({ ...edit, error: "" });
    try {
      let confirmed = target;
      try {
        const saved = await renameCollection(id, target, edit.expected, signal);
        if (saved.id !== id || saved.projectId !== projectId) throw new Error("未取得当前项目的系列名称。");
        confirmed = saved.name;
      } catch (cause) {
        if (!(cause instanceof CollectionApiError) || cause.code !== "COLLECTION_NAME_CONFLICT") throw cause;
        if (signal.aborted) return;
        if (cause.currentName !== undefined) confirmed = cause.currentName;
        else {
          const latest = await fetchCollection(id, signal);
          if (latest.id !== id || latest.projectId !== projectId || typeof latest.name !== "string")
            throw new Error("未取得当前系列的最新名称。");
          confirmed = latest.name;
        }
      }
      if (signal.aborted) return;
      onName(confirmed);
      if (confirmed === target) close();
      else setEdit({ ...edit, expected: confirmed, conflict: true, error: "" });
    } catch (cause) {
      if (!signal.aborted) setEdit({ ...edit, error: cause instanceof CollectionApiError && cause.code === "COLLECTION_NAME_TAKEN"
        ? "此项目已有同名系列，请换一个名称。" : userFacingError(cause, "系列名称尚未确认保存，请重试。") });
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  };
  if (!edit || !canEdit) return <>
    <h3 title={name}><MotionReceipt receiptKey={`collection:${id}`}>{name}</MotionReceipt></h3>
    {canEdit && <IconButton ref={trigger} size="small" variant="ghost" label="重命名系列" type="button"
      onClick={() => { composing.current = false; compositionEnd.current = -Infinity;
        setEdit({ expected: name, value: name, owner: privateRequestSignal(), conflict: false, error: "" }); }}>
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m3.5 13.5-.7 3.7 3.7-.7 9.3-9.3-3-3-9.3 9.3ZM11.5 5.5l3 3"/>
      </svg>
    </IconButton>}
    {children}
  </>;
  const message = invalid || edit.error;
  return <div className={styles.nameEditor} role="group" aria-label="编辑系列名称" aria-busy={busy}>
    <div className={styles.nameControls}>
      <Input ref={input} aria-label="系列名称" readOnly={busy} value={edit.value}
        aria-invalid={Boolean(message) || undefined} aria-describedby={message || edit.conflict ? errorId : undefined}
        onChange={event => setEdit({ ...edit, value: event.currentTarget.value, error: "" })}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; compositionEnd.current = performance.now(); }}
        onKeyDown={event => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          event.stopPropagation();
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (busy) return;
          if (event.key === "Escape") close();
          else if (!edit.conflict && performance.now() - compositionEnd.current >= 32) void save();
        }} />
      <Button size="small" type="button" variant="primary" disabled={Boolean(invalid) || busy} loading={busy}
        onClick={() => void save()}>{edit.conflict ? "用本页名称更新" : "保存名称"}</Button>
      <Button size="small" type="button" variant="ghost" disabled={busy} onClick={close}>
        {edit.conflict ? "保留服务器名称" : "取消"}
      </Button>
    </div>
    {(edit.conflict || message) && <div id={errorId} className={styles.nameMessage}>
      {edit.conflict && <p role="status">其他窗口已将系列名称改为「{edit.expected}」。本页输入已保留。</p>}
      {message && <p role="alert">{message}</p>}
    </div>}
  </div>;
}
