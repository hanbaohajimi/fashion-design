"use client";

import { useQuery } from "@tanstack/react-query";
import { AppHeader } from "../../components/AppHeader";
import { PageStatus } from "../../components/PageStatus";
import { WorkspaceDirectoryToggle } from "../../components/WorkspaceDirectory";
import { Button, Skeleton } from "../../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { loginPathWithReturnTo } from "../auth/auth-return";
import { loadReport } from "./report-document";
import styles from "./trend-report.module.css";

export function TrendReport() {
  const { session, loading, error, refresh } = useAuth();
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
      {report.isError ? (
        <div className={styles.state} role="alert">
          <p>{report.error.message}</p>
          <Button onClick={() => void report.refetch()}>重新加载</Button>
        </div>
      ) : report.isPending ? (
        <Skeleton label="正在加载年度趋势报告" />
      ) : (
        <iframe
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
