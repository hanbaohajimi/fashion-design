import type { Metadata } from "next";

import { BRAND_NAME } from "../brand";
import { WorkspaceHome } from "../modules/projects/HomePage";

const homeTitle = `${BRAND_NAME} · 从灵感到交付的服装设计工作室`;

export const metadata: Metadata = {
  title: { absolute: homeTitle },
  description:
    "在个人工作区整理设计想法与参考素材，创作服装方案并继续试穿与编排服装秀。",
  robots: { index: true, follow: true },
  openGraph: {
    title: homeTitle,
    description:
      "把需求、参考、生成结果和交付资料放进同一条可以继续的服装设计工作流。",
    siteName: BRAND_NAME,
    type: "website",
  },
};

export default function HomePage() {
  return <WorkspaceHome />;
}
