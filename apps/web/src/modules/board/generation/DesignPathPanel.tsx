"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useDraftScope } from "../../../components/drafts/use-persistent-draft";
import type {
  DesignPathStep,
  DesignSourceSnapshot,
} from "@fashion/shared";
import { fetchDesignPath } from "./generation-api";
import styles from "./generation.module.css";

const TOOL_LABELS: Record<string, string> = {
  t2i: "生成设计",
  i2i: "设计变体",
  inpaint: "局部重绘",
  imported: "导入素材",
  generated: "生成设计",
  variation: "设计变体",
  restore: "恢复已有结果",
  upscale: "高清放大",
};

export function DesignPathPanel({ assetId, embedded = false }: { readonly assetId: string; readonly embedded?: boolean }) {
  const scope = useDraftScope();
  const path = useQuery({
    queryKey: ["design-asset-path", scope?.accountId, assetId],
    queryFn: ({ signal }) => fetchDesignPath(assetId, signal),
  });
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const steps = path.data?.steps ?? [];
  const selected =
    steps.find((step) => step.id === selectedStepId) ??
    steps.find((step) => step.outputs.some((output) => output.id === assetId));
  const error =
    path.error instanceof Error ? path.error.message : "设计路径读取失败";
  const sourceStep = (source: DesignSourceSnapshot) =>
    steps.find((step) =>
      step.outputs.some((output) => output.id === source.assetId),
    );

  return (
    <section className={`${styles.designPath} ${embedded ? styles.embeddedPath : ""}`} aria-label="设计路径">
      <header>
        <h3>设计路径</h3>
      </header>
      {path.isPending ? (
        <p role="status">正在读取设计路径…</p>
      ) : path.isError ? (
        <div role="alert">
          <p>{error}</p>
          <button onClick={() => void path.refetch()} type="button">
            重新读取
          </button>
        </div>
      ) : (
        <>
          {path.data?.incomplete ? (
            <p className={styles.pathNotice}>
              部分设计步骤无法显示。
            </p>
          ) : null}
          <div className={styles.pathGraph} aria-label="设计步骤节点图">
            {steps.map((step, index) => (
              <div className={styles.pathRow} key={step.id}>
                <div className={styles.pathSources}>
                  <span>输入来源</span>
                  {step.sources.length ? (
                    step.sources.map((source, sourceIndex) => (
                      <button
                        key={`${source.elementId}-${sourceIndex}`}
                        type="button"
                        aria-label={source.title}
                        disabled={!sourceStep(source)}
                        onClick={() =>
                          setSelectedStepId(sourceStep(source)?.id ?? null)
                        }
                      >
                        <strong>{source.title}</strong>
                        {source.text ? <p>{source.text}</p> : null}
                      </button>
                    ))
                  ) : (
                    <p>{step.snapshotAvailable ? "文本需求" : "来源未记录"}</p>
                  )}
                </div>
                <button
                  className={styles.pathOperation}
                  type="button"
                  aria-pressed={selected?.id === step.id}
                  onClick={() => setSelectedStepId(step.id)}
                >
                  <span>
                    步骤 {index + 1} {" "}
                    {step.actor === "agent"
                      ? "Agent"
                      : step.actor === "collection"
                        ? "系列扩展"
                        : step.actor === "legacy"
                          ? "历史记录"
                          : "手动操作"}
                  </span>
                  <strong>{TOOL_LABELS[step.tool] ?? step.tool}</strong>
                  <p>{step.intent}</p>
                </button>
                <div className={styles.pathOutputs}>
                  <span>输出结果</span>
                  {step.outputs.map((output) => (
                    <button
                      type="button"
                      key={output.id}
                      onClick={() => setSelectedStepId(step.id)}
                      aria-label={
                        output.id === assetId
                          ? "当前设计结果"
                          : `查看步骤 ${index + 1} 的结果`
                      }
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={output.thumbnailUrl ?? output.url}
                        alt={
                          output.id === assetId
                            ? "当前设计"
                            : `${TOOL_LABELS[step.tool] ?? step.tool}结果`
                        }
                      />
                      <small>
                        {output.id === assetId ? "当前设计" : "设计结果"}
                      </small>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {selected ? (
            <StepDetails step={selected} />
          ) : (
            <p>尚无可展示的步骤。</p>
          )}
        </>
      )}
    </section>
  );
}

function StepDetails({ step }: { readonly step: DesignPathStep }) {
  const values = [
    ["色彩约束", step.constraints.palette],
    ["设计要求", step.constraints.notes],
    ["面料描述", step.constraints.fabricTerms],
    ["避免项", step.constraints.avoidLabels],
  ] as const;
  return (
    <section className={styles.pathDetails} aria-label="步骤详情">
      <h4>{TOOL_LABELS[step.tool] ?? step.tool} 当时的设计条件</h4>
      <p>{step.intent}</p>
      {!step.snapshotAvailable ? (
        <p>这一步的设计条件记录不完整。</p>
      ) : null}
      <dl>
        {values
          .filter(([, items]) => items.length)
          .map(([label, items]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{items.join("；")}</dd>
            </div>
          ))}
      </dl>
      {Object.keys(step.parameters).length ? (
        <details>
          <summary>查看执行参数与提示词</summary>
          <pre>{JSON.stringify(step.parameters, null, 2)}</pre>
        </details>
      ) : null}
      <time dateTime={step.createdAt}>
        {new Date(step.createdAt).toLocaleString("zh-CN")}
      </time>
    </section>
  );
}
