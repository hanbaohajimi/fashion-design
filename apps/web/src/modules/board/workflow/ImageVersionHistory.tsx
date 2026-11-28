"use client";

import { useEffect } from "react";
import controls from "../../../components/ui.module.css";
import { VersionTimeline } from "../generation/VersionTimeline";
import { EmbeddedEditor } from "./EmbeddedEditor";
import { useAssetRestore, type AssetRestoreResult } from "./use-asset-restore";
import type { WorkflowGraph } from "./workflow-api";
import { useWorkspaceDraft } from "./workspace-drafts";
import styles from "./workflow-asset-workspace.module.css";

export function ImageVersionHistory({
  open, projectId, assetId, title, readOnly, onClose, onBusyChange, onGraphRefresh, onRestoredAsset,
}: {
  open: boolean;
  projectId: string;
  assetId: string;
  title: string;
  readOnly: boolean;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
  onGraphRefresh: (graph: WorkflowGraph) => void;
  onRestoredAsset: ((result: AssetRestoreResult) => void) | undefined;
}) {
  const versionRestore = useAssetRestore(projectId, assetId);
  const { pending, busy, error, ready } = versionRestore;
  useWorkspaceDraft("asset-restore", pending, Boolean(pending), busy);
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);

  const restoreVersion = async (targetAssetId?: string) => {
    if (readOnly) return;
    const result = await versionRestore.restore(targetAssetId);
    if (onRestoredAsset) onRestoredAsset(result);
    else {
      onGraphRefresh(result.graph);
      onClose();
    }
  };

  if (!open) return null;
  return (
    <EmbeddedEditor embedded label="图片资产工作台" className={`${styles.assetDialog} ${controls.controlSurface}`} onClose={onClose}>
      <section>
        <header className={styles.header}>
          <div><span>设计方案</span><h2>{title}</h2></div>
          <button aria-label="关闭图片工作台" disabled={busy || Boolean(pending)} onClick={onClose} type="button">关闭</button>
        </header>
        <div className={styles.historyBody}>
          {error ? (
            <p className={styles.notice} role="alert">
              {error}
              {!ready ? <button onClick={() => void versionRestore.reload()} type="button">重新读取恢复记录</button> : null}
            </p>
          ) : null}
          {pending ? (
            <p className={styles.notice} role="status">
              上一次版本恢复尚未确认，继续会沿用原操作。
              <button disabled={readOnly || busy} onClick={() => void restoreVersion().catch(() => undefined)} type="button">
                {busy ? "正在恢复…" : "继续恢复版本"}
              </button>
            </p>
          ) : (
            <VersionTimeline assetId={assetId} readOnly={readOnly} disabled={!ready || busy} onRestoreRequest={asset => restoreVersion(asset.id)} />
          )}
        </div>
      </section>
    </EmbeddedEditor>
  );
}
