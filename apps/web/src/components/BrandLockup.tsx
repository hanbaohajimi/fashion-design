import Image from "next/image";
import { BRAND_NAME } from "../brand";
import styles from "./brand-lockup.module.css";

interface BrandLockupProps {
  readonly tone?: "light" | "color";
  readonly size?: number;
  readonly showText?: boolean;
  readonly alt?: string;
  readonly className?: string | undefined;
}

export function BrandLockup({
  tone = "color",
  size = 44,
  showText = true,
  alt = showText ? "" : BRAND_NAME,
  className = "",
}: BrandLockupProps) {
  const source =
    tone === "light"
      ? "/branding/logo-navigation-light-256.webp"
      : `/branding/logo-original-transparent-${size > 128 ? 1024 : 256}.webp`;

  return (
    <span className={`${styles.brand} ${className}`}>
      <Image
        alt={alt}
        className={styles.mark}
        height={size}
        loading="eager"
        src={source}
        unoptimized
        width={size}
      />
      {showText ? (
        <span className={styles.name} lang="en">{BRAND_NAME}</span>
      ) : null}
    </span>
  );
}
