# 文档目录

[项目首页](../README.md) · [《幕间蓝调》创作实录、手绘稿与提示词](demos/intermission-blue/README.md) · [本地启动与排障](development/local-setup.md)

已清理的旧入口和当前保留的依赖见[旧版系统清理与留存](history/旧版系统留存清单-2026-11-21.md)。

2026-11-21 的权限、依赖和流程修复，以及隔离环境真实 API 结果，见[全系统审核与真实 API 验收](history/全系统审核与真实API验收-2026-11-21.md)。

当前无限白板阶段见[迁移实施与数据边界](plans/canvas-workspace/README.md)及[验收记录](plans/canvas-workspace/ACCEPTANCE.md)（2026-11-05）。

本轮桌面工作台重构见 [计划与实施记录](plans/desktop-agent-ui/README.md)（2026-10-27）。

最新可靠性改进见 [系统可靠性优化](history/系统可靠性优化-2026-10-28.md)（2026-10-28），覆盖草稿、画布保存、任务中心、导出回收及生成后的辅助分析。

从本页按用途查找资料。历史方案保留原有事实和完成状态；文件日期、当时的截图或“已完成”描述，不代表当前版本已重新验收。

## 现行入口

2026-12-20 [Atelier 上线与会员方案（待审核）](plans/platform-launch/README.md)涵盖邮箱验证码、会员定价、支付、模型成本与分阶段上线条件。

「发现」年度报告的导入、信源校验、版本发布与回退见[趋势报告管理](architecture/trend-reports.md)。

2026-11-15普通图片名称统一、同次执行消息归并、适中结果预览与“查看画布”、保存记录退出聊天主线及旧记录保留，见[助手任务归并与显示层级](design/assistant-task-transcript-validation.md)。

现行系列工作台提供设计方向与系列扩展。旧 `studio?tab=planning` 链接打开设计方向，合并经过见[系列工作台合并记录](design/collection-workbench-validation.md)。

2026-11-15接入用户确认的StatusMark轻量状态图标，完善ThoughtLine的默认单行、真实计时与阶段交接；文字和结果块保持稳定，历史／后台恢复不重播。见[状态动效验证](design/assistant-status-motion-validation.md)。

2026-11-15助手消息的结果层级、真实对象与连接方向、成功／失败／部分完成／待确认，以及320–420px面板呈现，见[消息结果展示验证](design/assistant-message-feedback-validation.md)。状态变化更新原反馈，实际执行链路复用。

2026-11-15接续使用真实 Claude Sonnet 4.6 验证四色色卡、图片排版、面料库和空节点连接，修正口语指令的执行校验；聊天消息下方的“查看引用记录”已移除，引用元数据继续保存。见[真实模型与消息简化验证](design/assistant-canvas-real-validation.md)。

2026-11-15设计助手接入色卡／已有面料、画布排版、功能面板与输入连接的类型化动作；实际保存或界面出现后才形成完成回执。能力、恢复与验证边界见[助手画布工具](design/assistant-canvas-actions-validation.md)。

2026-11-15输入框主动提示词增强、旧需求分析／方案规划／评估流程退役，以及保留直接生图与历史结果的边界，见[接入与退役验证](design/prompt-enhancement-retirement-validation.md)。

2026-11-15“添加节点”已接通文本手动编辑与AI起草、16:9空图片、视频导入播放及本项目已有资源选择；空图片/文本可预先建立连接。便签退役、画布对象收纳继续生效。实现、保存恢复与验证边界见[添加节点与资源交互](design/add-node-interaction.md)。

2026-11-14后续按LibTV截图调整选图后的上下工具栏，并将画布常驻动作图标化；WarmTooltip支持连续悬停、键盘与长按说明。见[工具栏与图标入口验证](design/canvas-toolbars-validation.md)，包含1440/1280/390/320px、上浮参数、草稿和触控回归的范围。

2026-11-14助手的引用悬停／双击定位／图号插入、LatticeLoader、RefineFrame 与点击式语音草稿输入，见[助手动效与语音接入验证](design/assistant-motion-voice-validation.md)。验证使用隔离浏览器接口，不录制真实麦克风，也不调用付费模型。

2026-11-14统一创作画布将素材摆放、直接连接、图片上下工具、重跑/分支/历史与功能目录合并在同一工作区；普通生图仅使用显式参考、原始文字和真实参数，旧用途皮肤停止显示。见[实施与验证](plans/unified-canvas/IMPLEMENTATION.md)及[数据与命令架构](architecture/unified-creation-canvas.md)，包含LibTV实机观察、269项去重定向检查和15项分批单worker浏览器验证的范围与限制。

2026-11-14画布助手改为默认浮窗、一键停靠与图标工具栏，引用采用编号小缩略图；草稿、会话、技能和已有任务连续性、63项单元与89项不同浏览器用例的范围见[助手改版验证](design/assistant-redesign-validation.md)。独立终审仅覆盖四项已评分修正，截图使用布局与接口夹具。

2026-11-12生成视频/音频明确放回无限白板，带权限与原文件核验、点击播放、来源定位、恢复与性能记录；详情见[媒体白板验收](design/canvas-media-validation.md)。素材仍需用户明确添加，静态画布遇媒体时不会静默漏图导出。

2026-11-12审批发现的七项问题、窄屏修正与实际数据库回归见[审批问题修正验证](design/workspace-approval-fixes-validation.md)，覆盖私有品牌引用、登录返回、WEBP迁移、研究响应、委托状态、技能作用域和评审分页；整体产品优化继续进行。

旧毛绒「织芽」已从画布下线。接入历史见 [正式接入说明](design/assistant-seed/integration.md)、[接入验证记录](design/assistant-seed/validation.md) 与 [形象探索历史](design/assistant-seed/README.md)（2026-11-08）。

全平台目录折叠、画布顶栏精简和织芽关键话语的本轮结果见 [导航与话语验收](design/assistant-seed/navigation-dialogue-validation.md)（2026-11-09），含截图、短录屏、初次48项浏览器功能用例及100对象白板性能记录；同日接续补齐旧接口话语基线和气泡退出暂停，46项单元、30项浏览器复测通过，并独立记录性能结果。最终交接复核另记录当前48项单元和11项浏览器测试通过，重复用例不累加。

持续产品优化见 [Lovart 参考与能力对照](design/lovart-capability-review.md)，区分公开可见入口、平台实现和实际验证。创作起步与光标引用的实施、截图及检查见 [本轮记录](design/creative-start-validation.md)（2026-11-09）。

画布明确追加素材、引用缩略图、同名辨认、对话草稿与副本身份、发送重试一致性见[多素材引用验证](design/canvas-assistant-references-validation.md)（2026-11-09）。

从聊天多选、粘贴或拖入参考图片，私有上传、当前草稿引用、暂停/续办和账号会话隔离见[聊天参考图片上传验证](design/assistant-image-uploads-validation.md)（2026-11-10）。分别记录实际数据库/存储集成、41项不同浏览器功能用例、窄屏截图与独立性能测量，不把上传入口等同于模型质量验收。

同日后续将“聊天参考”和“画布摆放”分开，新的聊天图片先可预览及发送，明确放置后才增加白板对象。完整预览、发送后回看、同编号恢复、旧摆放兼容、真实存储与浏览器边界见[参考预览与明确放置验证](design/assistant-reference-placement-validation.md)。

执行完成后的聊天图片、同批比较、继续引用、旧结果身份保护及手机聊天操作区精简见[聊天结果回看验证](design/assistant-results-validation.md)（2026-11-10）。按真实执行保存结果，不将后来重试混入旧回执，分别记录HTTP/数据库、浏览器和独立性能证据。

排队/实际执行数量、明确停止图片任务后核对、任务详情入口，以及旧确认内容与执行版本关联见[聊天执行与历史确认验证](design/assistant-execution-validation.md)（2026-11-10）。无法核实的旧执行保持未核实，版本变化不会让原确认执行新内容；结果保留与权限、断线、幂等分别验证。

画布对象目录、查找分组、选择定位、层级与锁定保护见[画布对象目录验收](design/canvas-objects-validation.md)（2026-11-09）；11月10日接续加入对象显隐、键盘选择保护与导出稳定性，并单独记录桌面/窄屏录屏、裁切审查及100对象复测。

宽幅与长图完整呈现、旧摆放匹配比例、透明图片与加载恢复、导出图片校验及取消见[画布图片完整性验收](design/canvas-image-integrity-validation.md)（2026-11-10），保留实际丢失边缘的修复前文件，并记录像素、界面与旧流程回归。

旧版画布总览的点击、拖动、键盘导航、显隐、后台清理和窄屏操作见[画布总览历史验收](design/canvas-overview-validation.md)（2026-11-10），含当时的桌面与窄屏录屏、导出隔离与定向回归。

项目已有图片、视频、音频及导出文件的集中浏览、原文件下载、历史设计路径与准确来源定位见[生成文件验收](design/generated-files-validation.md)（2026-11-10）。62项不同单元/集成、20项浏览器、2项画面检查通过；真实数据库/私有文件、过期与缺失来源、100对象/120文件性能分别记录。

从画布图片或对象目录回看版本、只读比较和设计路径、进入原工作区恢复，以及窄屏与草稿连续性见[画布图片历史验收](design/canvas-object-history-validation.md)（2026-11-10）。29项单元/数据库集成、32项不同浏览器功能检查分批通过，另有两尺寸画面和100对象/60历史性能记录；普通便签等对象的持久化属性历史仍不在本次范围。

同日13:09接续真实恢复链路，修复归档历史图片无法接入白板及归档项目仍能创建恢复的问题。新增5项实际HTTP/数据库/MinIO、24项权限/路径单元和1项既有事务回归通过；本阶段单元/集成累计59项，详见同一验收文档接续段。

13:13再补齐私有原图丢失与同编号续办，真实恢复扩展为7项，另新增2项文件校验；图片历史阶段累计63项不同单元/集成。外部历史源和真实登录页面完整串联仍单列未验证。

历史生成图片可直接放回白板继续编辑，归档图片保留原记录并创建新版本；同编号续办、画布保存保护和准确反馈见[生成文件放回画布验收](design/generated-file-placement-validation.md)（2026-11-10）。23项单元/真实集成、34项不同浏览器检查分批通过，另有两尺寸录屏及100对象/120文件复测；范围为生成图片，动态媒体继续使用原模块。

从白板选中图片直接打开九种编辑工具、只读呈现、权限恢复与立即关闭草稿保护见[图片快捷工具验收](design/canvas-image-tools-validation.md)（2026-11-10）。19项前端单元、65项不同浏览器功能用例分批通过；桌面/320px画面和100对象菜单/旋转/返回性能独立记录，没有新增模型质量结论。

较早对话与会话链接、历史消息分页、回看位置和草稿连续性见[长会话与历史访问验证](design/assistant-history-validation.md)（2026-11-09），分别记录浏览器、真实HTTP/数据库权限以及长会话滚动测量。

同图副本的分析图片去重、显式引用顺序、补读目录更新及累计传入记录见[多图分析输入与引用记录验证](design/assistant-visual-reference-validation.md)（2026-11-09）。91项API相关检查、13项前端单测与4项不同浏览器用例通过；含真实私有图片、数据库和重新读取记录验证，模型理解质量另行评估。

实际生图的多图传入、原图位置、参考用途与图片编号、超限拒绝及结果关联见[生成参考图完整性验证](design/generation-reference-integrity-validation.md)（2026-11-09）。212项相关检查分批通过，含新增4项真实工作流/队列/私有文件链路；供应商响应受控，未验证实际生成质量。

生成参考在排队后地址过期、同一任务重试时仍使用原素材，以及公共/项目共享权限见[生成参考排队与重试恢复](design/generation-reference-recovery-validation.md)（2026-11-09）。181项相关检查分批通过，与前一轮有重叠；参考集成扩展为8项真实队列/私有文件场景和1项数据库权限场景，真实模型质量仍未验证。

扩图默认范围、44px操作点、键盘与取消、草稿恢复和待确认重试，以及扩展画布/蒙版/参考实际传入见[扩图操作与真实链路验证](design/image-outpaint-validation.md)（2026-11-09）。记录234项相关单元/集成检查、29项不同浏览器用例及两项100对象性能测量；真实生成画质仍未验证。

图片文字的明确识别、手动区域、原文核对、替换与删除、缩放手势、草稿恢复及同任务续办见[图片文字编辑验证](design/image-text-editing-validation.md)（2026-11-09）。36项相关单元/实际集成检查、17项不同浏览器用例及独立100对象性能复测通过；真实OCR准确率、字形排版还原和语义拆层仍待验证。

图片旋转、镜像、实时预览、方向草稿与新版本保存的实施及验证边界见 [图片编辑记录](design/image-orientation-validation.md)（2026-11-09），分别记录实际像素、浏览器、保存处理器与真实队列的验证情况。

同批方案比较、从选中图片继续修改、历史版本对比与刷新后续办恢复见 [图片比较与恢复记录](design/image-comparison-validation.md)（2026-11-09），包含桌面/窄屏画面、录屏及两步操作的重复请求保护验证。

图片保存款式、返回白板改图、更新原款式及技术包/展示的版本引用见 [款式与交付连续性验证](design/style-revision-continuity-validation.md)（2026-11-09），包含保存后刷新失败、历史修订、账号隔离和迟到响应的定向检查及演示。

款式、技术包和商品展示的未确认保存可在刷新后继续，后续草稿带入原对象，缺失主图可主动放回白板。见[保存恢复与来源主图验收](design/studio-save-recovery-validation.md)（2026-11-09），含77项前端单测、22项服务单测、42项单worker浏览器验证与桌面/320px截图。

局部重绘选区刷新恢复、擦除与去背景重试、来源与结果往返，以及白板视野假冲突和工作区首次恢复修复见[局部编辑与选区恢复验证](design/image-editing-recovery-validation.md)（2026-11-09），含100项前端单测、最终45项单worker浏览器验证与桌面/320px截图。明确区分流程夹具与真实图像生成质量。

同日已恢复本机数据库、Redis与MinIO，图片处理真实链路见[图片输出保护与真实保存验证](design/image-output-integrity-validation.md)：扩图透明像素保护、下载类型修正、具体失败原因和自动重试约束，共60项定向测试通过，其中11项实际经过任务队列和文件存储；模型响应仍使用本地测试数据。

同日后续补齐[局部编辑保护、稳定输入与临时回收](design/inpaint-integrity-validation.md)：未选区域由服务端保留完整 RGBA，原图/蒙版重试复用，取消及重启后的文件由独立任务继续回收。239 项相关检查通过，包含真实工作流服务—队列—私有文件—结果同步与衣架回归；真实模型质量及完整 HTTP/页面操作另行验收。Lovart 官方高级编辑文档已改用直接联网查阅，新增证据记入能力对照。

图片上的编号意见、显式标注关联、草稿位置恢复及任务参考图见[图片编号意见验证](design/image-comment-markers-validation.md)（2026-11-09）。45 项相关单元/集成用例、10 项不同浏览器用例分批通过；含真实队列与私有图片读写/清理，截图及短录屏单独留存，模型质量仍待验证。

整张图片的亮度、对比度、饱和度、冷暖实时预览和免费保存新版本见[图片色彩与明暗验证](design/image-adjustments-validation.md)（2026-11-09）。51 项相关单元/集成与22项不同浏览器功能用例通过，预览与保存色值对照、真实队列/存储和100对象性能分别记录。

旧森林布偶 Live2D 路线的历史资料见[素材与模型审计](design/forest-spirit/asset-audit.md)；原交接、v2 外观、拆层准备与真实模型状态保留，白板已停止挂载旧入口。

2026-11-22 退役摄像头实时试穿。原 `doc/plans/realtime-tryon-api/` 的文档迁入 `doc/history/realtime-tryon-api/`。 [历史实施记录](history/realtime-tryon-api/IMPLEMENTATION.md) · [历史验收记录](history/realtime-tryon-api/ACCEPTANCE.md)

试衣间的入口、账号模特、搭配快照和 360° 服务配置见[实施记录](plans/fitting-room/IMPLEMENTATION.md)与[验收记录](plans/fitting-room/ACCEPTANCE.md)。旧衣架与侧面准备的历史资料见[归档目录](plans/wardrobe-tryon/README.md)。

| 资料 | 用途 |
| --- | --- |
| [项目 README](../README.md) | 从手绘、局部改款到虚拟试衣、服装秀与系列款册的案例展示 |
| [本地开发指南](development/local-setup.md) | Windows 一键启动、手动配置、模型开通、常见问题与升级 |
| [Agent 架构](architecture/AGENT_ARCHITECTURE.md) | 当前设计协作框架、领域边界与实现依据 |
| [本机工作区草稿](architecture/local-workspace-drafts.md) | 本机恢复、冲突、副本与账号隔离边界 |
| [项目任务与助手取消](architecture/project-tasks.md) | 聚合接口、权限、取消竞态与部署顺序 |
| [助手流式消息](architecture/assistant-streaming.md) | SSE协议、Redis恢复、发布开关与真实链路验证 |
| [功能指引](architecture/feature-guide.md) | 五类页面的视觉导览、自动展示条件、本机偏好与重播边界 |
| [前端设计规范](../apps/web/DESIGN.md) | 当前界面的视觉与交互规范，结合运行源码阅读 |
| [选择控件与命令菜单规范](impeccable/选择控件与命令菜单规范.md) | Select/Dropdown 的语义、数量阈值、手机弹层与登记例外 |
| [前端产品说明](../apps/web/PRODUCT.md) | 用户、任务、产品约束与资料来源 |
| [脚本目录](../scripts/README.md) | 日常工具、文档生成与手工验证入口 |

## 按用途查找

- [服装秀子功能迁移与实施](plans/fashion-show-migration/README.md)：2026-10-26，含来源基线、分阶段验收及模型可用性边界。

| 目录 | 内容与时间边界 |
| --- | --- |
| [architecture/](architecture/) | Agent 架构，以及[交互开发线与白板功能迁移](architecture/interaction-lines-and-migration.md)记录；后者核查日期为 2026-10-23 |
| [product/](product/) | MVP Word 方案和 2026-08-02 面料库/趋势方案，作为产品演进参考 |
| [demos/](demos/) | 《幕间蓝调》短片、画布、款册及三份演示视频拍摄流程书 |
| [plans/](plans/README.md) | 2026-10-25 Web 审查、七项优化计划及[实施记录](plans/IMPLEMENTATION.md)；实施状态以各文件注明的基线为准 |
| [history/](history/) | 各轮视觉、流程和稳定性实施记录，以及[本次目录整理记录](history/仓库目录整理-2026-10-25.md) |
| [impeccable/](impeccable/) | 设计契约、方向比较、已归档基线和验收记录；[森织品牌验收](impeccable/森织品牌接入验收.md)为 2026-10-25 的检查结果 |
| [visual-reviews/](visual-reviews/2026-10-24/README.md) | 2026-10-24 的截图、对照页与检查输出，保留历史证据 |
| [reference/material-mounting/](reference/material-mounting/) | 装裱视觉研究：说明、参考图片、HTML 预览及预览生成代码；不作为现行 UI 规范 |

### 产品方案与演示文件

- [《幕间蓝调》创作案例](demos/intermission-blue/README.md) · [92 秒中文实录](demos/intermission-blue/atelier.mp4?raw=1) · [系列款册 PDF](demos/intermission-blue/lookbook.pdf)
- [AI 服装设计平台 MVP 方案](product/AI服装设计平台MVP方案.docx)
- [面料库与趋势分析阶段方案](product/AI服装设计平台_面料库与趋势分析方案.md)
- [演示 01：从一张面料图片入手](demos/演示视频01_从一张面料图片入手_拍摄流程书.docx)
- [演示 02：从一张草绘图入手](demos/演示视频02_从一张草绘图入手_拍摄流程书.docx)
- [演示 03：从多参考图入手](demos/演示视频03_从多参考图入手_拍摄流程书.docx)

## 文件放置规则

2026-12-22，根目录 `README.md` 的开发说明、迁移与验收记录完整迁至[旧版 README](history/README-2026-12-22.md)。现行启动、升级和检查步骤见[本地开发指南](development/local-setup.md)。

正式文档按用途放入上述目录，图片与离线预览跟随对应资料。实施记录保留日期和验证边界；新增通用规范应从本页链接，不在仓库根目录继续堆放总结。

可复用生成工具放在 `scripts/documents/`。本地 PDF、渲染页、临时截图和工具输出放在忽略的 `output/`，不与正式资料混放。本次移动前的 Git 状态、文件哈希、原稿及本地成果均保留于 `output/archive/repository-2026-10-25/`；详见整理记录。
