import { workspaceRoute } from "../../modules/workspace-route";
export const GUIDE_SURFACES = ["home", "assets", "projects", "workspace", "studio", "fabrics"] as const;
export type GuideSurface = typeof GUIDE_SURFACES[number];

export interface GuideStep {
  readonly id: string;
  readonly anchors: readonly string[];
  readonly title: string;
  readonly description: string;
}

export interface GuideDefinition {
  readonly surface: GuideSurface;
  readonly steps: readonly GuideStep[];
}

export interface ResolvedGuideStep extends GuideStep {
  readonly target: HTMLElement;
}

export const GUIDE_DEFINITIONS: Record<GuideSurface, GuideDefinition> = {
  home: {
    surface: "home",
    steps: [
      { id: "create", anchors: ["home-create"], title: "从空白画布开始", description: "点击后创建一个未命名项目。进入画布后，点击左上角项目名称，在项目菜单中选择“重命名项目”。" },
      { id: "shortcuts", anchors: ["home-shortcuts"], title: "用一个功能开始新项目", description: "选择服装秀或试衣间会创建项目并打开对应工具。要继续已有设计，请打开下方的项目。" },
      { id: "recent", anchors: ["home-recent"], title: "继续最近的设计", description: "这里显示最近更新的项目。点击项目进入画布，选择「全部项目」可搜索或管理项目。" },
    ],
  },
  assets: {
    surface: "assets",
    steps: [
      { id: "filters", anchors: ["assets-filters"], title: "跨项目查找创作文件", description: "按图片、视频、音频和文档浏览，也可以搜索名称或筛选生成、上传与交付文件。" },
      { id: "rating", anchors: ["assets-rating"], title: "用星级整理自己的资产", description: "在卡片或预览中设置个人评级，再按评级筛选或排序。" },
    ],
  },
  projects: {
    surface: "projects",
    steps: [
      { id: "navigation", anchors: ["projects-navigation"], title: "从这里找到各个工作区", description: "从目录可以打开首页、项目和资产库，点击「发现」阅读时尚趋势报告。试衣间和面料库在项目画布底部的“全部功能”中。" },
      { id: "create", anchors: ["projects-create"], title: "为设计创建一个项目", description: "一个项目可以集中保存参考素材、设计想法和生成方案。在这里新建，之后可以随时重命名。" },
      { id: "search", anchors: ["projects-search"], title: "找回之前的设计", description: "按项目名称搜索，或切换进行中与已归档项目。归档的项目仍可恢复。" },
    ],
  },
  workspace: {
    surface: "workspace",
    steps: [
      { id: "connections", anchors: ["workspace-connections"], title: "在同一画布连接创作", description: "连接素材与创作目标，准备本次输入。这个开关只隐藏连线和端口，素材位置、草稿和输入都会保留；点击生成才会执行。" },
      { id: "functions", anchors: ["workspace-functions"], title: "从全部功能开始", description: "从这里打开面料库、试衣间、图片工具和其他项目功能。试衣间会跳转到当前项目的独立页面。有选中的图片时，图片工具使用该图片作为输入。" },
      { id: "creation", anchors: ["workspace-creation"], title: "选择参考，写下要求", description: "单击图片即可打开创作框。上传或引用素材，输入本次要求，再点击生成或按 Ctrl+Enter。系统不自动添加用途权重或额外提示词。" },
      { id: "materials", anchors: ["workspace-materials"], title: "添加节点和资源", description: "点击加号新建文本、图片或视频节点，也可以上传文件或选择本项目已有资源。" },
      { id: "assistant", anchors: ["workspace-assistant"], title: "和设计助手一起创作", description: "描述想法，或点击麦克风说出需求，再次点击结束，核对草稿后发送。浮窗与右侧停靠切换时保留草稿和引用。" },
      { id: "reference", anchors: ["workspace-reference"], title: "添加本次创作的参考", description: "在画布上单击或框选素材，引用会自动显示在助手草稿中。也可以点加号或输入 @ 添加引用。悬停缩略图查看大图，双击定位，点击角上的 @ 插入图号。" },
    ],
  },
  studio: {
    surface: "studio",
    steps: [
      { id: "navigation", anchors: ["studio-navigation"], title: "返回项目画布", description: "返回画布继续创作，也可以从底部“全部功能”打开项目的其他工具与资料。离开前会检查未保存的修改。" },
      { id: "object", anchors: ["studio-object"], title: "确认正在查看的资料", description: "这里显示当前功能或资料的名称与说明，先确认当前内容，再继续操作。" },
      { id: "actions", anchors: ["studio-actions"], title: "留意保存与提交状态", description: "当前页面的保存或提交操作在这里。修改后查看状态提示，本机暂存与正式保存是不同的状态。" },
    ],
  },
  fabrics: {
    surface: "fabrics",
    steps: [
      { id: "filters", anchors: ["fabrics-filters"], title: "找到合适的面料参考", description: "展开规格筛选，可按分类、成分、供应商和克重缩小范围。搜索框还可查名称、标签或编号。" },
      { id: "preview", anchors: ["fabrics-preview"], title: "点击翻面，查看面料规格", description: "点击面料图片翻到背面，查看核心规格；再次点击卡片可返回图片，完整资料在背面的“完整档案”中查看。图片与 AI 描述用于设计参考，实际物性和色准仍需核对实物。" },
      { id: "add", anchors: ["fabrics-add"], title: "把面料加入当前项目", description: "通过这个入口把面料作为项目参考。加入后可回到工作台，在讨论设计时引用。" },
    ],
  },
};

export function guideStepCopy(
  surface: GuideSurface,
  step: GuideStep,
  metadata: {
    readonly variant?: string | undefined;
    readonly moduleName?: string | undefined;
    readonly hasObjectSwitcher: boolean;
    readonly hasRevision: boolean;
  },
): Pick<GuideStep, "title" | "description"> {
  if (step.id === "navigation" && metadata.variant === "collapsed") {
    return { title: step.title, description: "点击这里展开目录，访问首页、项目和资产库，或点击「发现」阅读时尚趋势报告。试衣间和面料库在项目画布底部的“全部功能”中。" };
  }
  if (surface === "workspace" && step.id === "assistant") {
    let description = step.description;
    switch (metadata.variant) {
      case "toolbar":
        description = "点击底部工具栏右侧的“设计助手”打开当前对话，再描述你的设计想法。";
        break;
      case "collapsed":
        description = "点击画布内的设计助手按钮展开对话，再描述你的设计想法。";
        break;
      case "mobile":
        description = "用设计助手按钮打开对话。完成后可返回画布继续创作。";
        break;
      case "paused":
        description = "本项目设计助手已暂停，当前可查看历史。点击输入区的“恢复设计助手”继续讨论。";
        break;
    }
    return { title: step.title, description };
  }
  if (surface === "studio" && step.id === "object") {
    return {
      title: metadata.moduleName ? `当前功能：${metadata.moduleName}` : step.title,
      description: [
        step.description,
        metadata.hasObjectSwitcher ? "从这里切换要查看的资料。" : "",
        metadata.hasRevision ? "修订号对应一次已保存的版本。" : "",
      ].filter(Boolean).join(""),
    };
  }
  return { title: step.title, description: step.description };
}

export function guideSurfaceForPath(pathname: string): GuideSurface | null {
  if (pathname === "/") return "home";
  if (pathname === "/projects") return "projects";
  if (pathname === "/assets") return "assets";
  if (pathname === "/fabrics") return "fabrics";
  if (/^\/(?:login|auth|share|prototypes)(?:\/|$)/u.test(pathname)) return null;
  const route = workspaceRoute(pathname);
  if (route.studio) return "studio";
  if (route.canvas) return "workspace";
  return null;
}
