# 森织试衣间首版验收

2026 年 11 月 19 日，北京时间

## 真实生成

在本机 PostgreSQL 的独立 `fitting_room_verify_20261118` schema 应用 61 条迁移。验收项目使用私有 MinIO 素材、独立 Redis 队列、真实 API 与 Worker。验收账号的生成额度为 0。参考服饰来自已确认草图中的针织搭配，按上装和下装分别框选加入项目衣橱。人物使用试衣间的预置模特。

| 步骤 | 观测结果 |
| --- | --- |
| 10:29:54 开始验收，10:30:57 正面试穿完成 | 1024 × 1536 正面图保存在私有存储。白底、头脚完整，保留参考人物的发型、面部和体型。米色针织上衣、灰色长裤的颜色和轮廓可辨。生成使用次数仍为 0。 |
| 10:30:57 提交 360° 展示 | 两个并发请求取得同一个转台任务，Wan 只收到一次提交。公网 HTTPS 签名读取返回与私有正面图一致的字节，错误签名返回 404。 |
| 10:31:09 重启 Worker | Worker 读取已保存的供应商任务 ID，接续查询同一任务。 |
| 10:40:19 转台就绪 | `alibaba/wan3.0-video` 返回 10 秒视频，自适应画幅为 782 × 1174。FFprobe 检到一条视频流。Worker 产出 144 个校准视角、12 张私有图集、正背面封面和清单。正面解析得到两处服装热点。使用项目权限读取得到查看器清单、图集和封面。 |

人工查看原视频的等距取样及实际首尾帧，样片依次经过正面、侧面、背面、另一侧面和正面，服装和人物在整圈中连续。首尾帧的构图和站姿一致。站姿和衣褶在旋转途中有轻微变化。背面由模型根据正面参考补全，验收查看了旋转方向和整体服装连续性。

生成日志及素材位于 `output/fitting-room-implementation/`。`live-result.json` 记录阶段时间与产物数量。`real-media/` 包含正面、原视频、首尾比对图、等距取样图和私有查看器产物的本地副本。临时 HTTPS 代理和验收队列已停止。发布时需要按实施记录提供稳定的签名 HTTPS 源站，并在目标数据库核查并应用迁移。

## 自动检查

| 检查 | 覆盖内容 |
| --- | --- |
| API 与 billing Vitest，68 项通过 | 账号隔离、跨项目绑定、项目图片主动入库、裁切去重、搭配与模特身份、正面结果保留、额度豁免、转台与正面资产绑定、签名有效性。数据库集成使用真实 PostgreSQL 与 MinIO。 |
| Worker Vitest，5 项通过 | 不确定提交时防止重复提交、已获取 ID 后恢复、下载后继续处理、无效转动角度顺序。 |
| Playwright 单 worker，27 项通过 | 手动加单品、换人保留搭配、旧任务晚完成、生成失败后重试、1.05 秒扫线、拖动转台、返回搭配与刷新恢复。试衣间验证 1440 × 900 和 960 × 760，兼查旧链接预选图片、实时试穿和服装秀入口。浏览器测试模拟 API。 |
| 定向静态检查与构建 | API、Web、Worker、Shared、AI、Billing、DB 的 TypeScript 检查和变更文件 ESLint。API 与 Worker 构建通过。 |

桌面截图在 `output/playwright/fitting-room-front.png` 与 `output/playwright/fitting-room-models.png`。首次验收的试衣间迁移在独立 schema 验证。本机日常库的启用记录见下文。部署配置及增量迁移见[实施记录](IMPLEMENTATION.md)。

## 独立页面补充验收

Playwright 单 worker 共 28 项通过。首页快捷新建直达试衣间，进入和刷新期间的画布数据请求为 0。画布「全部功能」打开独立页，切换项目并刷新后仍能返回来源画布。画布图片可带入为服装或模特，预选后等待明确确认。关闭选图会清理选图参数并保留来源项目。搭配与转台记录可在返回画布后重新打开，也可以刷新恢复。验收覆盖旧链接、工作区目录、900px 窄桌面，以及实时试穿和服装秀的入口回归。

18 项路由 Vitest、Web 类型检查和改动文件 ESLint 通过。本轮使用模拟 API 验证页面导航及任务结果恢复。独立页截图位于 `output/home-shortcut-projects/fitting-room-1440.png`。

## VELL 场景改版验收

本轮使用前述独立验收项目已有的私有正面图、两件真实单品及 Wan 视频。通过项目权限读取奶油白绞花针织开衫、灰色阔腿西裤、144 个视角的 12 张图集及正背面封面。用同一原视频独立运行更新后的 Worker 抽帧及前景处理，并用原验收项目覆盖旧白底图集转透明的读取路径。本轮外部生成请求为 0。

| 检查 | 结果 |
| --- | --- |
| 背景及摆位 | 浏览器从本地 Web 读取提示词 §1.1 指定的 2400 × 1357 Loft 原图。1440 × 900 时人物头脚完整，两排工具位于脚下。960 × 760 时切换模特、从项目选图、上传和底部主按钮可见。 |
| 人物与窗景 | 在同一套装的正面和 180° 背面各截取一块 230 × 230 的窗景，像素完全相同。180° 的画布和图集中对应的透明背面帧逐像素一致。切回 0° 后画布恢复原正面，返回搭配后单品热点可再次操作。 |
| 功能回归 | 单 worker 浏览器定向检查 22 项全部通过。覆盖从项目加衣、换人、生成失败重试、拖动、扫线、换项目与返回画布，以及右侧品类、两排工具、撤销和重做、恢复草稿。浏览器通过测试 API 回放真实导出的私有图片及图集。 |
| 服务与数据 | Web 路由和历史 Vitest 共 21 项、Worker 定向 Vitest 5 项、真实 PostgreSQL/MinIO 试衣间集成测试 4 项通过。包含跨项目授权、前景并发生成与缓存、原图保留及透明帧读取。相关包类型检查、改动代码 ESLint、API 与 Worker 构建通过。 |

附加运行上述入口所在的 5 个浏览器测试文件，共 32 项通过、3 项跳过、3 项失败。失败均在 `tests/e2e/workspace-chrome.spec.ts`，其中一项等待画布「项目任务」按钮，另两项从旧 `studio?tab=tech` 入口查找资料目录或技术包控件。三个失败页面均停留在画布。额外运行的试衣间定向检查通过数为上表的 22 项。

本机日常使用的 `fashion_design.public` 再次核对旧衣橱 7 张表均为零条后，通过 Prisma 应用 `20261118140000_fitting_room` 增量迁移。另一个待应用的趋势退役迁移单独保留。用该数据库中的一个可编辑普通项目读取试衣间目录，单品和套装数均为 0。默认人物透明 WebP 为 1024 × 1536，项目独立页面和 API 就绪探针均返回 HTTP 200，Worker 已连入 Redis。该环境正面生成能力已启用。生成新转台所需的 `FITTING_ROOM_PROVIDER_MEDIA_ORIGIN` 和 `FITTING_ROOM_PROVIDER_MEDIA_SECRET` 尚待配置。已有转台可在拥有对应项目权限的试衣间回看。

本地截图及对照材料在 `output/fitting-room-loft/`。正面为 [studio-front.png](../../../output/fitting-room-loft/studio-front.png)，背面为 [studio-back.png](../../../output/fitting-room-loft/studio-back.png)，窄桌面模特页签为 [studio-models-960.png](../../../output/fitting-room-loft/studio-models-960.png)。

## 全站控件与试衣间选图验收

2026 年 11 月 19 日在本机开发环境复查。试衣间用独立项目导出的针织开衫、西裤和 144 个真实转台视角验证显示。浏览器测试模拟提交与轮询，真实数据库和私有存储另行完成上传与项目归属验证。

| 检查项 | 验收结果 |
| --- | --- |
| 加入单品 | 设计图片、已上传图片、服装秀三个来源都有独立状态。浏览器读取空态说明文字与面板底色，计算所得对比度至少为 4.5∶1。支持直接上传、重新选图、框选与确认品类。返回时焦点回到原来源，关闭时回到打开按钮。960 × 640 下可同时操作预览、品类与底部确认。 |
| 上传与归属 | 使用真实 PostgreSQL 与私有 MinIO 完成签名上传、缩略图处理、项目导入和再次读取。重复导入返回同一记录，单独使用文件 ID 无法在其他项目读取。用户确认添加后才创建试衣间单品。 |
| 场景光色与试穿 | 六种光色用色样、名称和选中标记区分，方向键和回车可选择，Esc 收起。切换光色或取景时，浏览器记录的正面与转台生成请求均为零。用真实图集验证正背面窗景一致，用模拟任务验证快速换人、生成失败重试和返回搭配。 |
| 其他工作区 | 首页新建项目、资产筛选与预览、画布比例/质量/数量、项目重命名、面料规格筛选、工作台选图的键盘操作和焦点恢复。 |
| 定向检查 | 18 项单 worker Chromium 浏览器用例、71 项前端 Vitest 和 5 项真实数据库/存储集成测试全部通过。Web 和 API 类型检查及改动代码 ESLint 通过。 |

浏览器截图可查看[加入试衣间](../../../output/ui-polish/fitting-source-empty.png)、[960 像素宽确认单品](../../../output/ui-polish/fitting-confirm-960.png)、[场景光色菜单](../../../output/ui-polish/fitting-light-menu.png)、[首页](../../../output/home-assets-redesign/home-1440.png)和[画布创作参数](../../../output/canvas-toolbar/settings-1280.png)。

首页新建项目横幅采用 ImageGen 生成的裁剪工作台图，文字与按钮由界面渲染。运行时使用 [1800 × 600 WebP](../../../apps/web/public/branding/atelier-cutting-table.webp)。

<details>
<summary>首页横幅生成提示词</summary>

Photorealistic natural editorial still life, a very wide landscape banner photograph for the clickable new canvas area of a Chinese professional fashion designer's desktop workspace, no user interface. A near overhead crop of a fashion pattern cutter's warm matte ivory tabletop. At the far right edge (last 27% of the image) overlapping neatly cut swatches of deep evergreen wool, biscuit cotton twill, pale olive linen, a small ivory spool with a loose fine dark green thread. At the very far left edge (first 18%), a single folded corner of cream paper dressmaking pattern with extremely fine pencil construction lines, and a sliver of plain steel ruler partly out of frame. The central 55% is serene bare warm ivory tabletop, with gentle natural texture and absolutely no objects or lettering, intentionally reserved for interface typography layered later. Keep the objects artistically asymmetrical and present across the horizontal central band, so this photograph can be cropped for a shallow 5:1 desktop header. Soft side daylight from a high studio window, tactile weave immediately legible, light contact shadows, restrained authentic working fashion studio. Photograph only. No collage, no devices, no diagrams, no visible letters, words, numbers, logos or watermarks.

</details>
