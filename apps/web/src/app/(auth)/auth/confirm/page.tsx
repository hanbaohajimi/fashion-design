import type { Metadata } from "next";

import { ConfirmClient } from "./ConfirmClient";

export const metadata: Metadata = {
  title: "设置密码",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function ConfirmPage() {
  return <ConfirmClient />;
}
