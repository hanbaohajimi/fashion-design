import { PageStatus } from "../components/PageStatus";

export const metadata = { title: "找不到页面" };

export default function NotFound() {
  return (
    <PageStatus
      statusCode={404}
      title="找不到这个页面"
      description="请检查链接地址，或返回主页继续创作。"
      returnLink={{ href: "/", label: "返回主页" }}
    />
  );
}
