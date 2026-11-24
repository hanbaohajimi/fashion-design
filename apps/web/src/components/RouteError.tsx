"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
import { PageStatus } from "./PageStatus";
import styles from "./feedback.module.css";

export function RouteError({
  error,
  retry,
  title = "页面暂时无法打开",
  description = "项目数据仍会保留，可以重新载入继续工作。",
  returnHref = "/",
  returnLabel = "返回主页",
}: {
  readonly error: Error & { digest?: string };
  readonly retry: () => void;
  readonly title?: string;
  readonly description?: string;
  readonly returnHref?: string;
  readonly returnLabel?: string;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <PageStatus
      title={title}
      description={description}
      role="alert"
      details={error.digest ? <small className={styles.errorMeta}>错误编号：{error.digest}</small> : null}
      action={<button onClick={retry} type="button">重新载入</button>}
      returnLink={{ href: returnHref, label: returnLabel }}
    />
  );
}
