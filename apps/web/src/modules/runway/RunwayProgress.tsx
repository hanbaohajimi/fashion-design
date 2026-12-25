import type { RunwayRunView } from "@fashion/shared";
import { StatusMark, type StatusMarkState } from "../../components/StatusMark";
import { runwayMediaSlots } from "./runway-ui";
import styles from "./runway-progress.module.css";

const steps = [
  { stage: "draft", name: "准备需求", hint: "当前步骤" },
  { stage: "prepare", name: "素材", hint: "核对用图" },
  { stage: "pairing", name: "搭配", hint: "选择出场组合" },
  { stage: "tryon", name: "试衣", hint: "检查上身效果" },
  { stage: "storyboard", name: "分镜", hint: "确认镜头" },
  { stage: "finished", name: "成片", hint: "预览与下载" },
] as const;
type Step = typeof steps[number]["stage"];
type Feedback = { mark: StatusMarkState; label: string };

function pairingCount(value: unknown) {
  if (!Array.isArray(value) || !value.length) return 0;
  const models = new Set<string>();
  for (const pair of value) {
    if (!pair || typeof pair.modelMediaId !== "string" || !pair.modelMediaId ||
        typeof pair.clothMediaId !== "string" || !pair.clothMediaId || models.has(pair.modelMediaId)) return 0;
    models.add(pair.modelMediaId);
  }
  return models.size;
}

function currentFeedback(run: RunwayRunView, count: number, hasFinalMovie: boolean, silentDecision: boolean): Feedback {
  if (run.status === "CANCELED") return { mark: "cancelled", label: "已停止" };
  if (run.status === "SUCCEEDED") return hasFinalMovie ? { mark: "done", label: "制作完成" } : { mark: "partial", label: "成片未列出" };
  if (run.cancelRequestedAt) return { mark: "pending", label: "正在停止" };
  if (silentDecision) return { mark: "unconfirmed", label: "无配乐待定" };
  switch (run.status) {
    case "WAITING_INPUT": {
      const expected = run.stage === "pairing" ? "pair" : "confirm";
      return run.pendingInput?.stage === run.stage && run.pendingInput.kind === expected
        ? { mark: "unconfirmed", label: "等待确认" } : { mark: "pending", label: "等待同步" };
    }
    case "QUEUED": return { mark: "pending", label: run.pendingInput?.stage === run.stage ? "操作已提交" : "等待执行" };
    case "NEEDS_ATTENTION": return { mark: "unconfirmed", label: "结果待核实" };
    case "FAILED": return { mark: "failed", label: "制作失败" };
    case "RUNNING": {
      const list = run.state.mediaByStage;
      if (run.stage === "video" && count && list && typeof list === "object" && Array.isArray((list as Record<string, unknown>).video)) {
        const completed = new Set(runwayMediaSlots(run, "video").filter(item => item?.mimeType.startsWith("video/")).map(item => item?.id)).size;
        if (completed <= count) return { mark: "running", label: `镜头 ${completed} / ${count}` };
      }
      return { mark: "running", label: "正在制作" };
    }
  }
}

export function RunwayProgress({ run, confirmationSubmitted = false, hasFinalMovie = false, silentDecision = false }: {
  run?: RunwayRunView; confirmationSubmitted?: boolean; hasFinalMovie?: boolean; silentDecision?: boolean;
}) {
  const current: Step = !run ? "draft" :
    run.status === "SUCCEEDED" || run.stage === "video" || run.stage === "compose" || run.stage === "music"
      ? "finished" : run.stage;
  const at = steps.findIndex(step => step.stage === current);
  const approved = Array.isArray(run?.state.approvedStages) ? run.state.approvedStages : [];
  const count = pairingCount(run?.state.pairings);
  return <ol className={styles.flow} aria-label="服装秀制作流程" role="list">
    {steps.map(({ stage, name, hint }, index) => {
      const active = stage === current;
      let feedback: Feedback;
      if (!run) feedback = { mark: "pending", label: hint };
      else if (stage === "draft") feedback = { mark: "done", label: "已保存" };
      else if (active) feedback = confirmationSubmitted
        ? { mark: "pending", label: "确认已提交" }
        : currentFeedback(run, count, hasFinalMovie, silentDecision);
      else if (stage === "pairing" && count) feedback = { mark: "done", label: `已确认 ${count} 组` };
      else if (stage !== "pairing" && stage !== "finished" && approved.includes(stage)) feedback = { mark: "done", label: "已确认" };
      else feedback = { mark: "pending", label: index < at || run?.status === "CANCELED" ? "无确认记录" : "待进行" };
      return <li key={stage} data-stage={stage} aria-current={active ? "step" : undefined} className={styles.step}
        title={`${name}，${feedback.label}`}>
        {run
          ? <StatusMark status={feedback.mark} size={22} decorative />
          : <span className={styles.number} aria-hidden="true">{index + 1}</span>}
        <div><strong>{name}</strong><small aria-live={active ? "polite" : undefined}>{feedback.label}</small></div>
      </li>;
    })}
  </ol>;
}
