"use client";

import * as Sentry from "@sentry/nextjs";
import "../styles/design-system.css";
import { useEffect } from "react";
import { PageStatus } from "../components/PageStatus";

export default function GlobalError({
  error,
  reset,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body>
        <PageStatus
          title="工作室暂时无法打开"
          description="重新载入以恢复工作区。"
          role="alert"
          action={<button onClick={reset} type="button">重新载入</button>}
          returnLink={{ href: "/projects", label: "返回项目库" }}
        />
      </body>
    </html>
  );
}
