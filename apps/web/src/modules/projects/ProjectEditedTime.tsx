import type { Project } from "./project-types";

const day = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const clock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function ProjectEditedTime({ project }: { project: Project }) {
  const stamp = project.lastEditedAt ?? project.updatedAt;
  const date = new Date(stamp);
  if (!Number.isFinite(date.getTime())) return <span>日期未知</span>;
  const formatted = day.format(date);
  const detail = stamp.includes("T") ? `${formatted} ${clock.format(date)}` : formatted;
  return (
    <time dateTime={stamp} aria-label={`最近编辑于 ${detail}`} title={`最近编辑于 ${detail}`}>
      {formatted}
    </time>
  );
}
