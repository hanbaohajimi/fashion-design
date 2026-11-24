/** Old system receipts still need to point to destinations that exist. */
export function executionRecoveryCopy(content: string) {
  return content
    .replace("可在白板和任务中心查看进度与结果。", "可在当前设计对话的任务消息中查看进度和结果。")
    .replace("已产生的任务与历史仍可在任务中心查看。", "请在当前设计对话中核对执行记录，或打开创作节点的历史查看结果。")
    .replace("保留在设计对话和任务中心。", "保留在本次委托的设计对话中。")
    .replace("回到设计对话或任务中心确认。", "打开本次委托的设计对话确认。");
}
