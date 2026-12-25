"use client";

import { BrandLockup } from "../../components/BrandLockup";
import { Button } from "../../components/ui";
import { WorkspaceToolIcon } from "../projects/WorkspaceToolIcon";
import { useGuardedRouter } from "../use-guarded-router";
import styles from "./canvas-license.module.css";

export function CanvasLicenseRequired({ compact = false }: { readonly compact?: boolean }) {
  const router = useGuardedRouter();
  return (
    <section
      aria-label="画布授权配置"
      className={`${styles.surface} ${compact ? styles.compact : ""}`}
      data-canvas-license-required
    >
      <div className={styles.card}>
        <BrandLockup size={40} />
        <div role="alert">
          <h1>画布授权尚未配置</h1>
          <p>设计资料仍保留在项目中。请联系管理员配置画布授权，完成后即可继续编辑。</p>
        </div>
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => void router.push("/projects")}>
            <WorkspaceToolIcon name="projects" size={18} />
            返回项目库
          </Button>
          <Button onClick={() => void router.push("/assets")}>
            <WorkspaceToolIcon name="assets" size={18} />
            查看资产库
          </Button>
        </div>
        <details>
          <summary>管理员配置说明</summary>
          <p>
            在部署环境中为 <code>NEXT_PUBLIC_TLDRAW_LICENSE_KEY</code> 设置有效的 tldraw 授权密钥，重新构建并部署前端。
          </p>
        </details>
      </div>
    </section>
  );
}
