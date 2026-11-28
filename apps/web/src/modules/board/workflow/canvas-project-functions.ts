export type CanvasProjectPanel = "planning" | "runway";

export interface CanvasProjectFunction {
  id: string;
  title: string;
  description: string;
  category: string;
  icon?: "fitting-room" | "fabrics";
  panel?: CanvasProjectPanel;
  disabled?: boolean;
}

export const canvasProjectFunctions: readonly CanvasProjectFunction[] = [
  {
    id: "project-fitting-room",
    title: "试衣间",
    description: "打开独立试衣间，搭配单品并查看 360° 展示",
    category: "项目资料",
    icon: "fitting-room",
  },
  {
    id: "project-runway",
    title: "服装秀",
    description: "编排当前项目的服装秀",
    category: "工作台",
    panel: "runway",
  },
  {
    id: "fabrics",
    title: "面料库",
    description: "浏览面料并添加到当前画布",
    category: "项目资料",
    icon: "fabrics",
  },
  {
    id: "project-files",
    title: "生成文件",
    description: "查找项目生成的图片、视频和交付文件",
    category: "项目资料",
  },
  {
    id: "canvas-export",
    title: "导出画布 PNG",
    description: "将整张画布或所选对象下载到本机",
    category: "画布管理",
  },
  {
    id: "canvas-freehand",
    title: "自由手绘",
    description: "在白板上直接画线，调整画笔颜色和粗细",
    category: "画布管理",
  },
  {
    id: "canvas-help",
    title: "画布操作说明",
    description: "查看画布操作与快捷键",
    category: "画布管理",
  },
];
