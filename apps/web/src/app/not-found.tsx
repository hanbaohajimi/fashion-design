import { PageStatus } from "../components/PageStatus";

export default function NotFound() {
  return (
    <PageStatus
      title="找不到这个页面"
      description="页面可能已移动，或者链接地址有误。"
      returnLink={{ href: "/", label: "返回主页" }}
    />
  );
}
