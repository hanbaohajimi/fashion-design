import { publishedTrendReportSchema } from "@fashion/shared";
import { userFacingError } from "../../components/user-facing-error";
import { readErrorMessage } from "../auth/auth-api";

const marker = "__TREND_REPORT_JSON__";
const dataBlock = `<script type="application/json" id="report-data">${marker}</script>`;
const message = "暂时无法读取趋势报告，请稍后重试。";

export function reportDocument(template: string, payload: unknown) {
  const parsed = publishedTrendReportSchema.safeParse(payload);
  if (!template.includes(dataBlock) || template.indexOf(marker) !== template.lastIndexOf(marker) || !parsed.success)
    throw new Error("报告数据与模板不匹配，请重新加载。");
  const report = parsed.data;
  // Only the application ships code. JSON must stay in the inert script block,
  // including strings containing closing tags or replacement tokens like $&.
  const data = JSON.stringify(report.content).replaceAll("<", "\\u003c");
  return {
    title: report.content.title,
    html: template.replace(marker, () => data),
  };
}

async function readReport(signal: AbortSignal): Promise<unknown> {
  const response = await fetch("/api/trends/reports/current", {
    signal,
    credentials: "include",
    cache: "no-cache",
  });
  signal.throwIfAborted();
  if (!response.ok) throw new Error(await readErrorMessage(response, message));
  return response.json();
}

async function readTemplate(signal: AbortSignal) {
  const response = await fetch("/trends/report.html", { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(message);
  return response.text();
}

export async function loadReport(signal: AbortSignal) {
  const pending = new AbortController();
  const lifetime = AbortSignal.any([signal, pending.signal]);
  try {
    const [report, html] = await Promise.all([readReport(lifetime), readTemplate(lifetime)]);
    signal.throwIfAborted();
    return reportDocument(html, report);
  } catch (error) {
    // 任一请求失败即可重试，不再等待另一份响应。
    pending.abort();
    signal.throwIfAborted();
    throw new Error(userFacingError(error, message));
  }
}
