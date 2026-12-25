"use client";

import { type ComponentProps, useEffect, useRef, useState } from "react";

import { Input } from "../../components/ui";
import styles from "./login/forest-login.module.css";

type PasswordFieldProps = Omit<ComponentProps<typeof Input>, "id" | "type" | "ref"> & {
  readonly id: string;
  readonly label: string;
};

export function PasswordField({ id, label, disabled, ...props }: PasswordFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const action = `${visible ? "隐藏" : "显示"}${label}`;

  useEffect(() => {
    if (!visible) return;
    const form = input.current?.form;
    const hide = () => setVisible(false);
    const hideInBackground = () => { if (document.hidden) hide(); };
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hideInBackground);
    form?.addEventListener("submit", hide);
    return () => {
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hideInBackground);
      form?.removeEventListener("submit", hide);
    };
  }, [visible]);

  return (
    <>
      <label htmlFor={id}>{label}</label>
      <span
        className={styles.passwordField}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setVisible(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setVisible(false);
        }}
      >
        <Input
          {...props}
          autoCapitalize="none"
          autoCorrect="off"
          disabled={disabled}
          id={id}
          ref={input}
          spellCheck={false}
          type={visible && !disabled ? "text" : "password"}
        />
        <button
          aria-controls={id}
          aria-label={action}
          className={styles.passwordToggle}
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
          title={action}
          type="button"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            {visible ? (
              <path d="m3 3 18 18M9.3 5.5A11.3 11.3 0 0 1 12 5.2C18.2 5.2 22 12 22 12a19 19 0 0 1-3.5 4.2M6 7.1A19 19 0 0 0 2 12s3.8 6.8 10 6.8a10 10 0 0 0 5.2-1.6M9.8 9.8a3.1 3.1 0 0 0 4.4 4.4" />
            ) : (
              <>
                <path d="M2 12s3.8-6.8 10-6.8S22 12 22 12s-3.8 6.8-10 6.8S2 12 2 12Z" />
                <circle cx="12" cy="12" r="3.1" />
              </>
            )}
          </svg>
        </button>
      </span>
    </>
  );
}
