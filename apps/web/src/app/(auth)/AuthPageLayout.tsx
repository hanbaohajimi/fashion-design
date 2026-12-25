import Link from "next/link";
import type { ReactNode } from "react";

import { BRAND_NAME } from "../../brand";
import { BrandLockup } from "../../components/BrandLockup";
import styles from "./login/forest-login.module.css";

export function AuthPageLayout({ title, intro, children }: {
  title: string;
  intro?: string | undefined;
  children: ReactNode;
}) {
  return (
    <main className={styles.page}>
      <aside className={styles.brandPanel} aria-label={BRAND_NAME}>
        <Link className={styles.home} aria-label={`${BRAND_NAME} 首页`} href="/">
          <BrandLockup size={360} className={styles.brand} />
        </Link>
      </aside>
      <div className={styles.formRegion}>
        <section className={styles.formPanel} aria-labelledby="auth-title">
          <div className={styles.formHeader}>
            <h1 className={styles.formTitle} id="auth-title">{title}</h1>
            {intro ? <p className={styles.intro}>{intro}</p> : null}
          </div>
          {children}
        </section>
      </div>
    </main>
  );
}
