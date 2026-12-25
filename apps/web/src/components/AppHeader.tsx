"use client";

import { useState, useSyncExternalStore } from "react";
import { useAuth } from "../modules/auth/AuthProvider";
import { Button, Menu } from "./ui";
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
  const displayName = session.user.name || session.user.email;
  return (
    <Menu
      label={session.user.email}
      trigger={
        <>
          <span className={styles.avatar} aria-hidden="true">
            {Array.from(displayName.trim())[0]?.toUpperCase()}
          </span>
          <span className={styles.accountName}>{displayName}</span>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m5 6 3-3 3 3m-6 4 3 3 3-3" />
          </svg>
        </>
      }
    >
      {guideReady && guide.available ? <Button onClick={() => {
        if (compact) setOpen(false);
        guide.startGuide();
      }}>功能指引</Button> : null}
        <Button
          style={{ minHeight: 44 }}
          loading={pending}
          onClick={() => {
            setPending(true);
            setError(null);
            void logout().catch(() => {
              setPending(false);
              setError("退出失败，请重试");
            });
          }}
        >
          退出登录
        </Button>
      {error ? <small role="alert">{error}</small> : null}
    </Menu>
  );
}
