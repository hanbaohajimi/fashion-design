# Atelier 本地开发指南

准备 **Node.js ≥ 22.12、pnpm 11.9.0、Docker Desktop**，在仓库根目录执行命令。首次安装需要联网下载依赖和容器镜像。只想体验登录、创建项目和编辑画布时，可以先留空模型密钥。升级已有环境请先看[升级与停止](#升级与停止)。

## Windows 一键启动

在本地仓库双击 [start-platform.cmd](../../start-platform.cmd)，或在终端执行以下命令。

```powershell
pnpm local:start
```

[启动脚本](../../scripts/start-platform.ps1)会在缺少 `.env` 时从[配置模板](../../.env.example)创建该文件，然后安装依赖，启动 PostgreSQL、Redis、MinIO 和本地 Supabase。脚本同步认证地址与公钥、应用数据库迁移后，会启动 Web、API 和 Worker。Web 与 API 就绪后会自动打开 `APP_ORIGIN` 指定的[工作台首页](http://localhost:3000)。

只需查看启动顺序和地址时，运行 `.\start-platform.cmd -DryRun`。希望手动打开浏览器时，运行 `.\start-platform.cmd -NoBrowser`。

## 手动启动

先启动 Docker。以下命令适用于 macOS 和 Linux。使用 Windows PowerShell 时，若缺少 `.env`，先执行 `Copy-Item -LiteralPath .env.example -Destination .env`，再从 `pnpm install` 那一行开始操作。

```sh
test -f .env || cp .env.example .env
pnpm install --frozen-lockfile
pnpm infra:up
pnpm auth:start
pnpm auth:status
```

继续之前，编辑根目录 `.env`，将最后一条命令输出的 **API URL** 填入 `SUPABASE_URL`，将 **Publishable key** 或 **anon key** 填入 `SUPABASE_PUBLISHABLE_KEY`。请勿提交 `.env` 或分享完整的认证状态输出。

Worker 启动时会校验中文字体。如果系统没有可用的中文字体，请先安装。在 macOS 或 Linux 上，建议将 `EXPORT_PDF_FONT_PATH` 指向实际的字体文件。以下是 Linux 使用 Noto Sans CJK 字体集合的示例。

```dotenv
EXPORT_PDF_FONT_PATH=/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc
EXPORT_PDF_FONT_FAMILY=NotoSansCJKsc-Regular
```

保存配置后，应用迁移并启动开发服务。日后基础设施和认证已运行、没有待应用迁移时，只需执行 `pnpm dev`。

```sh
pnpm db:deploy
pnpm dev
```

## 验证首次登录

1. 打开[Atelier 登录页](http://localhost:3000/login)，选择「创建账号」，填写测试邮箱并发送注册邮件。
2. 在 [Supabase 本地邮箱](http://127.0.0.1:54324) 打开确认邮件，点击「设置登录密码」。本地邮件只进入这个收件箱。
3. 登录后选择「新建项目创作」，在画布上添加一张色卡。待保存完成后刷新页面，确认色卡仍在。

[API 就绪检查](http://127.0.0.1:3001/health/ready) 的 `database`、`redis`、`objectStorage` 应全部为 `up`。另外确认终端出现「Worker 已连接 Redis」，以便后续处理缩略图、生成与导出任务。

## 开启 AI 与视频

按需在根目录 `.env` 填写凭据，开通对应模型后重启 API 与 Worker。模型请求可能产生费用。配置视觉服务后，上传图片也可能触发后台分析，请使用获准提交给供应商的素材。

| 想体验的功能 | 所需配置 |
| --- | --- |
| 设计助手、图片理解与内容审核 | 配置 `AMUX_API_KEY`，默认使用 Amux Claude。服装秀也通过该渠道整理需求 |
| 生图、改图与正面试穿 | 配置 `ARK_API_KEY`，使用方舟 `doubao-seedream-5-5-261028`。生成结果的审核还依赖 Amux |
| 试衣间 360° 转台 | 配齐以上密钥，开通方舟 `doubao-seedance-2-5-flash-261115`（720p、10 秒），并让 Worker 能找到 `ffmpeg` 与 `ffprobe` |
| 服装秀 | 默认关闭。新建服装秀使用方舟 `doubao-seedance-2-5-260628`（1080p、每镜头 5 秒）。按[运行手册](../plans/fashion-show-migration/OPERATIONS.md)配置模型和配乐，设置 `RUNWAY_ENABLED=true` 与 `RUNWAY_PROVIDER_MODE=live` |

试衣间可配置 Amux 作为备用视频服务。启用后，满足切换条件时会向另一家服务商提供临时签名的试穿图地址。模型版本、配置条件与素材访问范围见[试衣间部署配置](../plans/fitting-room/IMPLEMENTATION.md#部署配置)。

启用服装秀后，Windows 一键启动会同时启动独立的 Python 执行器。手动启动需另运行 `pnpm runway:up`，可用 `pnpm runway:doctor` 检查服务。已有任务按创建时的模型配置处理。

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| PostgreSQL、Redis 或 MinIO 端口被占用 | Windows 脚本会自动避让。手动启动可先运行 `node scripts/check-ports.mjs --repair-local` 更新本机端口与连接地址，再运行 `pnpm infra:up` |
| 登录后无法跳转或 API 请求失败 | 确认 Web 地址符合 `APP_ORIGIN`，本机 `API_INTERNAL_URL` 的端口与 `API_PORT` 一致。改用其他 Web 端口时，检查 [Supabase 回调地址](../../supabase/config.toml)是否包含对应的 `/auth/confirm`，修改后重启认证服务 |
| 任务一直排队 | 检查 Worker 日志、`REDIS_URL` 和中文字体配置。API 就绪检查不包含 Worker |
| 生产构建打开画布时提示授权缺失 | 在构建 Web 前提供有效的 `NEXT_PUBLIC_TLDRAW_LICENSE_KEY`，然后重新构建。开发模式可直接预览 |

## 升级与停止

升级已有环境前，先停止旧版应用和执行器，备份数据库与 MinIO 素材，核对目标数据库及[待应用迁移](../../packages/db/prisma/migrations/)。更新依赖后执行 `pnpm db:deploy`，再启动新版服务。若脚本提示结构差异，先检查迁移状态和差异内容，保留已有数据。

在运行开发服务的终端按 `Ctrl+C` 停止 Web、API 与 Worker。如已开启服装秀，运行 `pnpm runway:down`。需要停止本地认证和数据服务时，依次运行 `pnpm auth:stop` 和 `pnpm infra:down`。

## 常用检查

| 目的 | 命令 |
| --- | --- |
| 静态检查 | `pnpm lint`、`pnpm typecheck` |
| 应用测试与数据库集成测试 | `pnpm test`、`pnpm db:test`，请使用完成迁移的测试环境 |
| 桌面浏览器流程 | 首次运行 `pnpm exec playwright install chromium`，再执行 `pnpm test:e2e`。该套件模拟平台 API |
| 构建全部工作区 | `pnpm build` |

### 真实模型验证

以下命令会使用已配置的模型额度。请在独立的开发环境启动基础设施、应用迁移并构建内部包，确认 Worker 已在运行。使用 `pnpm dev` 时无需另开 Worker。两个脚本都会创建临时项目，结束时清理测试记录。

在另一个终端中，按需要运行[生图、原图修改与版本恢复验证](../../scripts/verify-workflow-pipeline.ts)。

```sh
node --env-file=.env apps/api/node_modules/tsx/dist/cli.mjs --tsconfig apps/api/tsconfig.json scripts/verify-workflow-pipeline.ts
```

[助手验证](../../scripts/verify-workflow-assistant.ts)检查图片引用、会话回读和项目目标继承。下例将演示手绘稿提供给对话模型。省略图片路径时，脚本会读取上一步的 `output/workflow-verification/real-candidate.png`。

```sh
node --env-file=.env.example --env-file-if-exists=.env apps/api/node_modules/tsx/dist/cli.mjs --tsconfig apps/api/tsconfig.json scripts/verify-workflow-assistant.ts doc/demos/intermission-blue/sketch.webp
```

[返回项目首页](../../README.md) · [文档目录](../README.md) · [更多验证脚本](../../scripts/README.md)
