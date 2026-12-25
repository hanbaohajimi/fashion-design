"use client";

import { MAX_SIGN_IN_PASSWORD_LENGTH } from "@fashion/shared";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { Button, Input, StatusIcon } from "../../../components/ui";
import { motionEase, motionTime } from "../../../components/interactions/motion-policy";
import { useSubmitFeedback } from "../../../components/interactions/use-submit-feedback";
import { announceSessionChange } from "../../../modules/auth/AuthProvider";
import { readErrorMessage, submitAuth, type SignInResponse } from "../../../modules/auth/auth-api";
import { rememberAuthReturnTo, safeAuthReturnTo } from "../../../modules/auth/auth-return";
import { AuthPageLayout } from "../AuthPageLayout";
import { PasswordField } from "../PasswordField";
import { clearLoginGuide, rememberLoginGuide } from "../../../components/feature-guide/login-guide";
import styles from "./forest-login.module.css";

const forms = {
  password: { title: "登录", intro: undefined, submit: "登录", pending: "正在登录…" },
  register: { title: "创建账号", intro: "打开邮箱中的确认链接，即可设置密码。", submit: "发送注册邮件", pending: "正在发送…" },
  recover: { title: "设置或找回密码", intro: "输入原账号的邮箱，打开邮件中的链接设置密码。", submit: "发送设密邮件", pending: "正在发送…" },
} as const;
type Mode = keyof typeof forms;

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentEmail, setSentEmail] = useState<{ address: string; resent: boolean } | null>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const sentStatus = useRef<HTMLParagraphElement>(null);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const feedback = useSubmitFeedback();
  const flight = useRef(false);
  const form = forms[mode];
  const disabled = !ready || pending;

  useEffect(() => {
    // The server-rendered form waits for its submit handler before taking input.
    const timer = window.setTimeout(() => setReady(true), 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (ready) emailInputRef.current?.focus();
  }, [ready]);

  useEffect(() => {
    if (sentEmail) sentStatus.current?.focus();
  }, [sentEmail]);

  const validateEmail = () => {
    const valid = emailInputRef.current?.validity.valid ?? false;
    setFormatError(valid ? null : "请输入有效的邮箱地址。");
    return valid;
  };
  useEffect(() => {
    if (composing || !email.trim()) return;
    const timer = setTimeout(() => {
      const valid = emailInputRef.current?.validity.valid ?? false;
      setFormatError(valid ? null : "请输入有效的邮箱地址。");
    }, 400);
    return () => clearTimeout(timer);
  }, [email, composing]);

  async function submit(targetEmail: string): Promise<void> {
    if (flight.current) return;
    flight.current = true;
    let navigating = false;
    const normalizedEmail = targetEmail.trim().toLowerCase();
    const requested = new URLSearchParams(window.location.search).get("returnTo");
    const returnTo = requested ? safeAuthReturnTo(requested) : null;
    setError(null);
    setPending(true);
    const receipt = feedback.begin("login");

    try {
      const response = await submitAuth(mode === "password"
        ? { action: mode, email: normalizedEmail, password }
        : { action: mode, email: normalizedEmail });
      if (!response.ok) {
        setError(await readErrorMessage(response,
          mode === "password" ? "登录失败，请稍后重试。" : "邮件发送失败，请稍后重试。",
        ));
        receipt.fail();
        return;
      }

      if (mode === "password") {
        const body = (await response.json()) as SignInResponse;
        const guideAccount = body.showFeatureGuide ? body.user?.id : undefined;
        clearLoginGuide();
        if (guideAccount) rememberLoginGuide(guideAccount);
        const target = returnTo ?? (!guideAccount && body.projectId ? `/${encodeURIComponent(body.projectId)}` : "/");
        announceSessionChange();
        receipt.succeed();
        router.replace(target);
        router.refresh();
        navigating = true;
        return;
      }

      rememberAuthReturnTo(returnTo);
      setEmail(normalizedEmail);
      setSentEmail({ address: normalizedEmail, resent: sentEmail !== null });
      receipt.succeed();
    } catch {
      setError("无法连接认证服务，请检查网络后重试。");
      receipt.fail();
    } finally {
      if (!navigating) {
        flight.current = false;
        setPending(false);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sentEmail && validateEmail()) void submit(email);
  }

  function switchForm(next: Mode): void {
    setMode(next);
    setPassword("");
    setError(null);
    setSentEmail(null);
    setFormatError(null);
    feedback.reset();
    window.setTimeout(() => emailInputRef.current?.focus(), 0);
  }

  return (
    <AuthPageLayout title={sentEmail ? "请查收邮件" : form.title} intro={sentEmail ? undefined : form.intro}>
      {sentEmail ? (
        <>
          <p className={styles.message} id="login-status" ref={sentStatus} role="status" tabIndex={-1}>
            <StatusIcon tone="success" />
            <span>
              {sentEmail.resent && !pending && !error ? "已再次申请邮件。" : null}
              {mode === "register"
                ? <>请检查 <bdi>{sentEmail.address}</bdi> 的收件箱。已有账号可通过设密入口继续。</>
                : <>如果 <bdi>{sentEmail.address}</bdi> 已注册，请打开收件箱中的设密链接。</>}
            </span>
          </p>
          <div className={styles.messageActions}>
            <button aria-busy={pending} disabled={disabled} onClick={() => void submit(sentEmail.address)} type="button">
              {pending ? "正在发送…" : "重新发送"}
            </button>
            <button disabled={disabled} onClick={() => switchForm(mode)} type="button">换个邮箱</button>
          </div>
        </>
      ) : (
        <form aria-busy={pending} className={styles.form} method="post" onSubmit={handleSubmit}>
          <div className={styles.emailHeading}>
            <label htmlFor="email">邮箱地址</label>
            {formatError ? (
              <small id="login-format" className={styles.validation} role="alert">{formatError}</small>
            ) : null}
          </div>
          <Input
            aria-describedby={[
              formatError ? "login-format" : null,
              error ? "login-error" : null,
            ].filter(Boolean).join(" ") || undefined}
            aria-invalid={Boolean(formatError) || undefined}
            autoCapitalize="none"
            autoComplete={mode === "password" ? "username" : "email"}
            disabled={disabled}
            id="email"
            inputMode="email"
            maxLength={254}
            name="email"
            onChange={(event) => {
              setEmail(event.target.value);
              setError(null);
              if (!composing && (event.target.validity.valid || !event.target.value)) setFormatError(null);
            }}
            onBlur={() => { if (!composing && email) validateEmail(); }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onInvalid={(event) => {
              event.preventDefault();
              setFormatError("请输入有效的邮箱地址。");
              event.currentTarget.focus();
              const duration = motionTime("--motion-content-enter", 400);
              if (duration) event.currentTarget.animate?.([0, -4, 4, -2, 2, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration, easing: motionEase() });
            }}
            placeholder="designer@example.com"
            ref={emailInputRef}
            required
            spellCheck={false}
            type="email"
            value={email}
          />
          {mode === "password" ? (
            <div className={styles.passwordRow}>
              <PasswordField
                aria-describedby={error ? "login-error" : undefined}
                autoComplete="current-password"
                disabled={disabled}
                id="password"
                label="密码"
                maxLength={MAX_SIGN_IN_PASSWORD_LENGTH}
                name="password"
                onChange={(event) => { setPassword(event.target.value); setError(null); }}
                onInvalid={(event) => {
                  // Let the email error keep focus when both fields are empty.
                  if (!emailInputRef.current?.validity.valid) event.preventDefault();
                }}
                required
                value={password}
              />
              <button className={styles.recover} disabled={disabled} onClick={() => switchForm("recover")} type="button">
                首次设密或忘记密码
              </button>
            </div>
          ) : null}
          <Button
            variant="primary"
            disabled={disabled}
            type="submit"
            loading={pending}
            feedback={feedback.snapshot}
            feedbackAction="login"
          >
            {pending ? form.pending : form.submit}
          </Button>
        </form>
      )}
      {error ? (
        <p className={`${styles.message} ${styles.error}`} id="login-error" role="alert">
          <StatusIcon tone="error" />
          <span>{error}</span>
        </p>
      ) : null}

      {mode === "password" ? (
        <div className={`${styles.messageActions} ${styles.accountPrompt}`}>
          <span>还没有账号？</span>
          <button disabled={disabled} onClick={() => switchForm("register")} type="button">
            创建账号
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M3 10h14m-6-6 6 6-6 6" />
            </svg>
          </button>
        </div>
      ) : (
        <div className={styles.messageActions}>
          <button disabled={disabled} onClick={() => switchForm("password")} type="button">返回登录</button>
          {mode === "register"
            ? <button disabled={disabled} onClick={() => switchForm("recover")} type="button">首次设密或忘记密码</button>
            : <button disabled={disabled} onClick={() => switchForm("register")} type="button">创建账号</button>}
        </div>
      )}
    </AuthPageLayout>
  );
}
