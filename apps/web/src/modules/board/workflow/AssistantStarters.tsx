import { useId } from "react";
import { WorkspaceIcon, type AssistantIconName } from "./WorkspaceIcon";
import styles from "./assistant-starters.module.css";

type Starter = {
  title: string;
  description: string;
  icon: AssistantIconName;
  prompt?: string;
};

const garment: Starter = {
  title: "设计一件服装",
  description: "填入藏蓝色立领风衣的设计示例",
  icon: "annotate",
  prompt: "设计一件秋冬通勤风衣，藏蓝色、宽松廓形，保留立领，生成 2 张方案。",
};
const analyze: Starter = {
  title: "分析参考素材",
  description: "提炼廓形、配色和面料的共同点",
  icon: "image",
  prompt: "请分析我引用的参考素材，整理廓形、配色、面料观感和细节的共通点，暂不生成图片。",
};
const upload: Starter = {
  title: "上传参考图片",
  description: "从电脑选择款式图或面料照片",
  icon: "image",
};
const direction: Starter = {
  title: "梳理设计方向",
  description: "明确风格、目标人群和设计限制",
  icon: "requirements",
  prompt: "请先和我讨论服装的风格方向、目标人群和设计限制，暂不生成图片。",
};
const collection: Starter = {
  title: "规划一个小系列",
  description: "搭配一组通勤外套、上衣和下装",
  icon: "variation",
  prompt: "我想规划一个包含外套、上衣和下装的日常通勤小系列。请先帮我梳理统一的设计语言和单品分工，暂不生成图片。",
};

export function AssistantStarters({
  disabled,
  hasDraft,
  hasReferences,
  onChoose,
  onUpload,
}: {
  disabled: boolean;
  hasDraft: boolean;
  hasReferences: boolean;
  onChoose: (prompt: string) => void;
  onUpload?: (() => void) | undefined;
}) {
  const id = useId();
  const items = [garment, hasReferences ? analyze : onUpload ? upload : direction, collection];
  return (
    <div role="group" aria-label="设计起步示例" className={styles.options}>
      {items.map(({ title, icon, description, prompt }, index) => (
        <button
          key={title}
          type="button"
          aria-label={title}
          aria-describedby={`${id}-example-${index}`}
          disabled={disabled || (hasDraft && Boolean(prompt))}
          onClick={prompt ? () => onChoose(prompt) : onUpload}
        >
          <span className={styles.icon}><WorkspaceIcon name={icon} /></span>
          <span className={styles.copy}>
            <span className={styles.cardTitle}>{title}</span>
            <span className={styles.description} id={`${id}-example-${index}`}>
              {description}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
