"use client";

import { useState, useSyncExternalStore } from "react";
import { useAuth } from "../modules/auth/AuthProvider";
import { Menu } from "./ui";
import { ArchiveNavigation, type ArchiveSection } from "./WorkspaceDirectory";
import { useFeatureGuide } from "./feature-guide/FeatureGuideProvider";
import { useWorkspaceChromeActions } from "./WorkspaceChrome";
import styles from "./archive-navigation.module.css";

export function AppHeader({ current, guideReady }: {
  readonly current: ArchiveSection;
  readonly guideReady: boolean;
}) {
  return (
    <ArchiveNavigation current={current} account={<Account guideReady={guideReady} />} />
  );
}

const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

function Account({ guideReady }: { guideReady: boolean }) {
  const guide = useFeatureGuide();
  const { compact, setOpen } = useWorkspaceChromeActions();
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  const { session, logout } = useAuth();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!session || !hydrated) return null;
  const displayName = session.user.name?.trim() || session.user.email;
  return (
    <Menu
      label={session.user.email}
      align="start"
      popupClassName={styles.accountMenu}
      trigger={
        <>
          <span className={styles.avatar} aria-hidden="true">
            {Array.from(displayName)[0]?.toUpperCase()}
          </span>
          <span className={styles.accountName}>{displayName}</span>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m5 6 3-3 3 3m-6 4 3 3 3-3" />
          </svg>
        </>
      }
    >
      <div className={styles.accountInfo}>
        <strong>{displayName}</strong>
        {displayName !== session.user.email && <span>{session.user.email}</span>}
      </div>
      {guideReady && guide.available ? (
        <button
          type="button"
          disabled={pending}
          onClick={() => {
            if (compact) setOpen(false);
            guide.startGuide();
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M9.3 9a2.7 2.7 0 1 1 4.4 2.1c-1 .8-1.7 1.1-1.7 2.4M12 17h.01" />
          </svg>
          功能指引
        </button>
      ) : null}
      <button
        type="button"
        data-menu-keep-open
        aria-busy={pending || undefined}
        aria-disabled={pending || undefined}
        onClick={() => {
          if (pending) return;
          setPending(true);
          setError(null);
          void logout().catch(() => {
            setPending(false);
            setError("退出失败，请重试");
          });
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h6m-1-8h11m-4-4 4 4-4 4" />
        </svg>
        {pending ? "正在退出…" : "退出登录"}
      </button>
      {error ? <small role="alert">{error}</small> : null}
    </Menu>
  );
}
