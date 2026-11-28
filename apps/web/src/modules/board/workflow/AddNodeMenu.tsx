"use client";
import { Menu } from "../../../components/ui";
import { WorkspaceIcon } from "./WorkspaceIcon";
import styles from "./node-entry.module.css";

export function AddNodeMenu({ disabled, creationReady, creationUnavailable, onCreate, onUpload, onExisting }: {
  disabled: boolean;
  creationReady: boolean;
  creationUnavailable: boolean;
  onCreate: (kind: "image" | "text" | "video") => void;
  onUpload: () => void;
  onExisting: () => void;
}) {
  return <Menu className={styles.addMenu} popupClassName={styles.nodeMenuPopup} label="添加节点" tooltip disabled={disabled} trigger={<WorkspaceIcon name="add" />} align="start" guideAnchor="workspace-materials">
    <span className={styles.menuLabel}>添加节点</span>
    <button className={styles.menuEntry} disabled={disabled || !creationReady} onClick={() => onCreate("text")}><WorkspaceIcon name="text_edit" />文本</button>
    <button className={styles.menuEntry} disabled={disabled || !creationReady} onClick={() => onCreate("image")}><WorkspaceIcon name="image" />图片</button>
    <button className={styles.menuEntry} disabled={disabled || !creationReady} onClick={() => onCreate("video")}><WorkspaceIcon name="video" />视频</button>
    {creationUnavailable ? <p className={styles.menuNotice} role="status">暂时无法添加创作节点。可以先添加素材。</p> : null}
    <div className={styles.menuDivider} />
    <span className={styles.menuLabel}>添加资源</span>
    <button className={styles.menuEntry} disabled={disabled} onClick={onUpload}><WorkspaceIcon name="share" />上传</button>
    <button className={styles.menuEntry} disabled={disabled} onClick={onExisting}><WorkspaceIcon name="history" />从已有资源选择</button>
  </Menu>;
}
