# 辅助脚本目录

隔离完整检查：`pnpm verify:desktop-ui` 使用新PostgreSQL schema与临时Redis容器执行迁移和pnpm check，保留schema作为本轮证据；不会删除配置数据库或调用付费模型。

桌面界面审计：[manual/clip-audit.js](manual/clip-audit.js)，来源desktop-agent-ui技能。完整函数通过浏览器evaluate执行，使用body或目标父级为root；默认、hover、展开和动效终态分别检查，cut须为0，hidden另行核对。自动化入口：`pnpm exec playwright test tests/e2e/desktop-agent-ui.spec.ts`；结果写入`output/desktop-agent-ui/`。

以下命令默认从仓库根目录执行。日常开发优先使用根 `package.json` 中的 pnpm 命令；目录整理保留这些入口和脚本位置。

## 日常开发与验收

试衣间使用 `pnpm exec playwright test tests/e2e/fitting-room.spec.ts --workers=1` 验证桌面流程。数据库、私有素材和真实 360° 请求的配置与检查见[验收记录](../doc/plans/fitting-room/ACCEPTANCE.md)。

服装秀工具入口为 `runway.mjs`：`pnpm runway:doctor`、`runway:up`、`runway:down`、`runway:test`、`runway:test:integration` 与显式真实调用 `runway:smoke --provider ...`。运行环境与隔离边界见 [服装秀运行手册](../doc/plans/fashion-show-migration/OPERATIONS.md)。

| 入口或脚本 | 用途 |
| --- | --- |
| `pnpm local:start` / `start-platform.ps1` | Windows 本地启动；支持 `-DryRun`、`-SkipInstall`、`-NoBrowser` |
| `check-ports.mjs`、`check-ports.spec.mjs` | 基础设施端口检查、避让及对应测试 |
| `audit-dependencies.mjs`、`verify-dependency-security.mjs` | 依赖审计与验证 |
| `run-visual-e2e.mjs`、`run-trial-e2e.mjs` | 固定浏览器视觉验收与隔离应用验收。真实应用链路使用本地模型替身。设置 `TRIAL_RUN_ID` 后，测试容器和卷按编号隔离，运行日志、浏览器报告和下载产物按编号保存。固定端口仍需串行使用。 |
| `TRIAL_VERIFY_SIMILARITY=1`（用于 `pnpm test:e2e:real`） | 本机已有配置的 CLIP 权重时，额外核对浏览器显示的扩展款分数、单款摘要和完整配对结果，并附上该次读取记录。默认 API 端口 4301 已被占用时，可用 `TRIAL_API_PORT` 指定空闲端口。 |
| `TRIAL_VERIFY_SIMILARITY_RETRY=1`（同一启动器） | 需要本机 CLIP 权重。在隔离系列中临时让一张款图不可读并恢复，暂停试用 Redis 后重放重试请求、复制在途项目，再核对原图摘要、生成任务数和三款的配对分数。浏览器产物含 `similarity-retry.json`。 |
| `TRIAL_VERIFY_EXPORT_DELIVERY=1`（同一启动器） | 在已有样册的系列中导出修订版并取回历史原件，将上传的 WebP 款图导出为 PDF，再用两个已截断的试用文件核对资产库和项目生成文件的下载反馈。 |
| `TRIAL_VERIFY_LOOKBOOK_SNAPSHOT=1`（同一启动器） | 暂停隔离导出队列，先提交冬季样册，再修改项目和系列名称、色板并新增一款。恢复队列后下载两个已受理版本并核对款数与文件名，原请求重放应返回冬季版本。 |
| `TRIAL_VERIFY_UPLOAD_RECOVERY=1`（同一启动器） | 在两个试用项目中复核原图补传、缩略图重试和 HEIC 预览。在画布上传与图片节点上传参考时切断第二张的成功回执，再核对恢复后的三项素材、命令编号和节点草稿。结果存入 `upload-recovery.json`。 |
| `TRIAL_VERIFY_HEIF_WORKFLOW=1`（同一启动器） | 使用私有 HEIC 原件验证资产库预览与原件下载、原图取色、画布旋转、系列扩展和 CLIP 比对，随后核对高清图片和 PDF。需要本机已配置的 CLIP 权重。结果存入 `heif-workflow.json`。 |
| `TRIAL_VERIFY_GENERATION_LIFECYCLE=1`（同一启动器） | 暂停隔离生成队列，对比删除、升级前已删除和归档项目的排队任务，核对本地模型调用、资产与工作流终态。结果存入 `generation-lifecycle.json`。 |
| `TRIAL_VERIFY_PROJECT_COPY_RECOVERY=1`（同一启动器） | 服务端创建副本后中断浏览器回执，刷新并核对同一编号。再删除隔离源项目，验证成片和配乐在二次副本中的播放、分段读取及原件下载。结果存入 `project-copy-recovery.json`。 |
| `retry-image-pull.mjs`、`retry-image-pull.spec.mjs` | 隔离验收的 Supabase 镜像拉取限流最多尝试三次，间隔 15／30 秒；完整启动日志保存在 `output/trial-runtime/supabase-start.log`；回归测试纳入 `pnpm test:startup`，其他启动或业务错误直接失败 |
| `capture-ui-audit.mjs`、`create-ui-comparison.mjs`、`export-design-system.mjs` | 界面检查、前后对照与运行时设计变量导出 |
| `manual/archive/render-painting-loaders.mjs` | 已退役的绘画等待媒体制作工具，仅输出到 `output/painting-loaders-archive/` |
| `verify-file-pipeline.ts` | 文件直传和缩略图链路验收 |
| `verify-workflow-pipeline.ts` | 通过当前画布创作验证生成、原图修改、重复请求与版本恢复。参数和环境见[真实模型验证](../doc/development/local-setup.md#真实模型验证) |
| `verify-workflow-assistant.ts` | 以已有图片验证助手引用、对话历史和项目目标继承。参数和环境见[真实模型验证](../doc/development/local-setup.md#真实模型验证) |
| `evaluate-workflow-fig8.ts`、`verify-trial-image-model.mjs`、`review-generation-crash-worker.ts` | 专项评估与诊断，按脚本说明显式运行 |
| `trial-ai-server.mjs` | 试用模拟服务 |

## 文档工具：documents/

这些工具不参与应用启动或 CI。Python 工具使用已有 Python 环境：流程书/报告需要 `python-docx`，联系表需要 Pillow，Python PDF 光栅化需要 PyMuPDF（`fitz`）。不改变项目 pnpm 依赖。

| 脚本 | 输入、输出及命令 |
| --- | --- |
| [build_demo_flowbooks.py](documents/build_demo_flowbooks.py) | `python scripts/documents/build_demo_flowbooks.py` 重建历史演示流程书。默认输出至 `doc/demos/`，可用 `FLOWBOOK_OUTPUT_DIR` 和 `FLOWBOOK_OUTPUT_SUFFIX` 指定目标 |
| [validate_flowbooks.py](documents/validate_flowbooks.py) | `python scripts/documents/validate_flowbooks.py`；只读检查 `doc/demos/` 中三份流程书；可用 `FLOWBOOK_DOC_DIR`、`FLOWBOOK_DOC_PATTERN` 指定输入 |
| [build_workflow_report.py](documents/build_workflow_report.py) | `python scripts/documents/build_workflow_report.py`；生成历史工作流说明报告至 `output/documents/workflow-report/` |
| [rasterize_pdfs.py](documents/rasterize_pdfs.py) | 将 PDF 放入 `output/documents/flowbooks/render-01/` 等子目录，再运行 `python scripts/documents/rasterize_pdfs.py`；在同一子目录输出页面 PNG |
| [rasterize_pdfs.mjs](documents/rasterize_pdfs.mjs) | `node scripts/documents/rasterize_pdfs.mjs`；同上，支持按原有文件版本名选择 PDF。需要 `@napi-rs/canvas` 与 `pdfjs-dist`，通过 `DOCUMENT_NODE_MODULES` 指定模块目录；默认查找当前用户的 Codex 运行库 |
| [make_contact.py](documents/make_contact.py) | `python scripts/documents/make_contact.py <页面目录>`；将 `page-*.png` 生成为同目录的 `contact.png`；默认输入为 `output/documents/workflow-report/pages/` |

两个 PDF 光栅化工具均支持 `FLOWBOOK_RENDER_DIR` 指定渲染工作目录。新结果写入 `output/documents/`；历史渲染结果已完整保留在 `output/archive/repository-2026-10-25/`，无需重新生成。

## 手工验证：manual/

- 普通设计助手入口回归使用 `pnpm exec playwright test tests/e2e/assistant-entry.spec.ts --workers=1`。原角色资料见[织芽历史](../doc/design/assistant-seed/README.md)。
- [森林布偶 Live2D 工具说明存档](../doc/history/森林布偶-Live2D-工具说明.md) 记录已移除的制作工具。原画与模型资料见[历史资产审计](../doc/design/forest-spirit/asset-audit.md)。

- [verify-assistant-stream.mjs](manual/verify-assistant-stream.mjs)：运行 `node --env-file=.env.example --env-file-if-exists=.env scripts/manual/verify-assistant-stream.mjs`，使用现有 Amux 配置发起一次短文本请求，验证真实 SSE 分块、增量文本与最终结果一致；只将脱敏时间、分块计数及结果写入 `output/ui-refinement/assistant-stream/gateway-smoke.json`。

- [verify-ui-motion-upload.mjs](manual/verify-ui-motion-upload.mjs)：运行 `node scripts/manual/verify-ui-motion-upload.mjs`，使用本地 `.env`、已启动的 Web 与 MinIO 验证实际浏览器原图上传进度及校验和。只写入并删除本次唯一验证对象，不调用模型；结果写入 `output/ui-motion/minio-upload.json`。

- [test-amux-response-check.ts](manual/test-amux-response-check.ts)：单参考图与多参考图服务诊断。显式配置供应商环境后，可从根目录运行 `node apps/api/node_modules/tsx/dist/cli.mjs scripts/manual/test-amux-response-check.ts`；该操作会调用配置的图片服务，不属于目录整理验收。
- [test-multi-reference.sh](manual/test-multi-reference.sh)：历史人工操作检查清单，需要 Bash，按脚本提示手动操作已启动的系统。脚本中的业务描述保留原有时间背景。

## 历史一次性工具：archive/

`color-map.sed`、`color-map2.sed`、`color-map3.sed` 是旧版样式迁移的颜色替换规则，归档用于追溯，不进入日常命令和自动格式化流程。

## 参考预览代码

装裱研究预览位于 [doc/reference/material-mounting/preview/](../doc/reference/material-mounting/preview/)。需要重新生成时，从根目录执行：

```powershell
node apps/api/node_modules/tsx/dist/cli.mjs --tsconfig doc/reference/material-mounting/preview/tsconfig.preview.json doc/reference/material-mounting/preview/gen-preview.tsx
```

这会更新研究资料中的 `material-preview.html`；当前应用的运行时主题仍由前端源码决定。
