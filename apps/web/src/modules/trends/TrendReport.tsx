"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { AppHeader } from "../../components/AppHeader";
import { PageStatus } from "../../components/PageStatus";
import { StatusMark } from "../../components/StatusMark";
import { WorkspaceDirectoryToggle } from "../../components/WorkspaceDirectory";
import { Button, Skeleton } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { loginPathWithReturnTo } from "../auth/auth-return";
import { loadReport } from "./report-document";
import styles from "./trend-report.module.css";

export function TrendReport() {
  const { session, loading, error, refresh } = useAuth();
  const keyboardRetry = useRef(false);
  const restoreReadingFocus = useCallback((target: HTMLElement | null) => {
    if (!target || !keyboardRetry.current) return;
    keyboardRetry.current = false;
    // While waiting, the reader may have moved back into the directory.
    if (document.activeElement === document.body) target.focus({ preventScroll: true });
  }, []);
  const report = useQuery({
    queryKey: ["trend-report", session?.user.id],
    queryFn: ({ signal }) => loadReport(signal),
    enabled: Boolean(session),
    // Keep the reading position and the version stable throughout a visit.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    retry: false,
  });
  if (loading) return <Skeleton label="正在打开发现" />;
  if (!session && error)
    return (
      <PageStatus
        title="暂时无法打开发现"
        role="alert"
        description={error}
        action={<Button onClick={() => void refresh()}>重新加载</Button>}
      />
    );
  if (!session)
    return (
      <PageStatus
        title="登录后查看发现"
        returnLink={{
          label: "登录或注册",
          href: loginPathWithReturnTo("/trends"),
        }}
      />
    );

  return (
    <main className={styles.reader} aria-label="发现">
      <AppHeader current="trends" guideReady={false} />
      <div className={styles.toggle}>
        <WorkspaceDirectoryToggle />
      </div>
      {report.isError || report.isPending ? (
        <div className={styles.state}>
          <div className={styles.message} role={report.isError ? "alert" : "status"}>
            <StatusMark size={28} status={report.isError ? "failed" : "running"} decorative />
            <h1>{report.isError ? "年度趋势报告加载失败" : "正在加载年度趋势报告"}</h1>
            {report.isError && <p>{report.error.message}</p>}
          </div>
          {report.isError && (
            <Button
              ref={restoreReadingFocus}
              variant="primary"
              onClick={(event) => {
                keyboardRetry.current = event.detail === 0;
                void report.refetch();
              }}
            >
              重新加载
            </Button>
          )}
        </div>
      ) : (
        <iframe
          onLoad={(event) => restoreReadingFocus(event.currentTarget)}
          title={report.data.title}
          className={styles.frame}
          sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          srcDoc={report.data.html}
        />
      )}
    </main>
  );
}
