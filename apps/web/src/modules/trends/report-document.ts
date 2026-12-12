import { publishedTrendReportSchema } from "@fashion/shared";
import { readErrorMessage } from "../auth/auth-api";

const marker = "__TREND_REPORT_JSON__";

export function reportDocument(template: string, payload: unknown) {
  const parsed = publishedTrendReportSchema.safeParse(payload);
  if (!template.includes(marker) || !parsed.success)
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

export async function loadReport(signal: AbortSignal) {
  const message = "暂时无法读取趋势报告，请稍后重试。";
  const [response, template] = await Promise.all([
    fetch("/api/trends/reports/current", {
      signal,
      credentials: "include",
      cache: "no-cache",
    }),
    fetch("/trends/report.html", { signal, cache: "no-cache" }),
  ]).catch(() => {
    throw new Error(message);
  });
  if (!response.ok) throw new Error(await readErrorMessage(response, message));
  if (!template.ok) throw new Error(message);
  const [html, report] = await Promise.all([
    template.text(),
    response.json() as Promise<unknown>,
  ]).catch(() => {
    throw new Error(message);
  });
  return reportDocument(html, report);
}
