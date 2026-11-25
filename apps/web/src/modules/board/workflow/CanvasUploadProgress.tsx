import { Button } from "../../../components/ui";
import type { CanvasUploadBatch, CanvasUploadRow } from "./use-canvas-upload-batch";
import styles from "./node-entry.module.css";

function fileStatus(row: CanvasUploadRow, batch: CanvasUploadBatch) {
  if (row.done) return "已导入";
  if (row.skipped) return "已跳过";
  if (row.id === batch.active) {
    if (row.nodeId || row.command || row.fileId && !row.putPending || batch.percent === 100) return "正在确认…";
    return `已上传 ${batch.percent}%`;
  }
  if (row.nodeId) return "已放入画布，待确认";
  if (row.command) return "导入回执待确认";
  return row.error ? "待重试" : "待处理";
}

export function CanvasUploadProgress({ batch, disabled = false }: { batch: CanvasUploadBatch; disabled?: boolean }) {
  if (!batch.rows.length) return null;
  return <section aria-label="本次文件导入" className={styles.uploadProgress}>
    <p role="status">已导入 {batch.rows.filter(row => row.done).length} / {batch.rows.length} 个文件</p>
    <ul>{batch.rows.map(row => <li key={row.id}>
      <span>{row.name} · </span>
      {fileStatus(row, batch)}
      {row.error && !row.done && !row.skipped && !batch.active && <p role="alert">{row.error}</p>}
      {!batch.active && !row.done && !row.skipped && (!row.command || row.nodeId) &&
        <Button size="small" variant="ghost" disabled={disabled} onClick={() => batch.skip(row.id)} aria-label={`跳过 ${row.name}`}>
          {row.nodeId ? "保留已导入素材并跳过" : "跳过"}
        </Button>}
    </li>)}</ul>
    {!batch.active && <Button disabled={disabled} onClick={() => void batch.run()}>{batch.rows.length === 1 && (batch.rows[0]?.command || batch.rows[0]?.nodeId)
      ? "确认上次导入" : "继续导入剩余文件"}</Button>}
    {batch.missingFiles && <p>需要原文件时，请重新选择尚未完成的本机文件，或跳过该项。</p>}
    {batch.selectionError && <p role="alert">{batch.selectionError}</p>}
  </section>;
}
