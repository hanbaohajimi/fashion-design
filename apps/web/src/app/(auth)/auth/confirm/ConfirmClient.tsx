"use client";

import { MIN_PASSWORD_LENGTH, newPasswordError, passwordLinkSchema, type PasswordLinkPurpose } from "@fashion/shared";
import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { PageStatus } from "../../../../components/PageStatus";
import { Button, StatusIcon } from "../../../../components/ui";
import { readErrorMessage, submitAuth } from "../../../../modules/auth/auth-api";
import { consumeAuthReturnTo, loginPathWithReturnTo } from "../../../../modules/auth/auth-return";
import { AuthPageLayout } from "../../AuthPageLayout";
import { PasswordField } from "../../PasswordField";
import styles from "../../login/forest-login.module.css";

type PasswordLink = { purpose: PasswordLinkPurpose; tokenHash: string };
type PasswordError = { message: string; field?: "new-password" | "confirm-password" };

export function ConfirmClient() {
  const [link, setLink] = useState<PasswordLink | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<PasswordError | null>(null);
  const [loginHref, setLoginHref] = useState<string | null>(null);
  const flight = useRef(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const parsed = passwordLinkSchema.safeParse({
        purpose: fragment.get("type"),
        tokenHash: fragment.get("token_hash"),
      });
      if (window.location.hash || window.location.search) {
        window.history.replaceState(window.history.state, "", window.location.pathname);
      }
      setLink(parsed.success ? parsed.data : null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function savePassword(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!link || flight.current) return;
    const validation = newPasswordError(password);
    if (validation || password !== confirmation) {
      const field = validation ? "new-password" : "confirm-password";
      setError({ field, message: validation ?? "两次输入的密码不一致。" });
      const input = event.currentTarget.elements.namedItem(field);
      if (input instanceof HTMLInputElement) input.focus();
      return;
    }

    flight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await submitAuth({ action: "set-password", ...link, password });
      if (!response.ok) {
        setError({ message: await readErrorMessage(response, "暂时无法保存密码，请稍后重试。") });
        if (response.status === 400 || response.status === 401) {
          setPassword("");
          setConfirmation("");
          setLink(null);
        }
        return;
      }
      const returnTo = consumeAuthReturnTo();
      setLoginHref(returnTo ? loginPathWithReturnTo(returnTo) : "/login");
      setPassword("");
      setConfirmation("");
      setLink(null);
    } catch {
      setError({ message: "无法连接认证服务，请检查网络后重试。" });
    } finally {
      flight.current = false;
      setPending(false);
    }
  }

  if (loginHref) {
    return <PageStatus title="密码已设置" description="现在可以使用邮箱和新密码登录。" role="status"
      returnLink={{ href: loginHref, label: "去登录" }} />;
  }
  if (link === undefined) return <PageStatus title="正在读取设密链接" role="status" />;
  if (!link) {
    return <PageStatus title="链接未能确认" description={error?.message ?? "请回到登录页重新申请设密链接。"} role="alert"
      returnLink={{ href: "/login", label: "返回登录" }} />;
  }

  return (
    <AuthPageLayout title={link.purpose === "signup" ? "设置登录密码" : "设置新密码"}
      intro="保存后，使用这个邮箱和新密码登录。">
      <form aria-busy={pending} className={styles.form} method="post" onSubmit={savePassword}>
        <PasswordField id="new-password" name="new-password" label="新密码" autoComplete="new-password"
          aria-describedby={error?.field === "new-password" ? "password-error" : "password-hint"}
          aria-invalid={error?.field === "new-password" || undefined} required disabled={pending} value={password}
          onChange={(event) => { setPassword(event.target.value); setError(null); }} />
        <small id="password-hint" className={styles.hint}>至少 {MIN_PASSWORD_LENGTH} 个字符。</small>
        <PasswordField id="confirm-password" name="confirm-password" label="确认新密码" autoComplete="new-password"
          aria-describedby={error?.field === "confirm-password" ? "password-error" : undefined}
          aria-invalid={error?.field === "confirm-password" || undefined}
          required disabled={pending} value={confirmation}
          onChange={(event) => { setConfirmation(event.target.value); if (error?.field !== "new-password") setError(null); }} />
        <Button type="submit" variant="primary" loading={pending} disabled={pending}>
          {pending ? "正在保存…" : "保存密码"}
        </Button>
      </form>
      {error ? (
        <p id="password-error" className={`${styles.message} ${styles.error}`} role="alert">
          <StatusIcon tone="error" />
          <span>{error.message}</span>
        </p>
      ) : null}
      <div className={styles.messageActions}><Link href="/login">返回登录</Link></div>
    </AuthPageLayout>
  );
}
