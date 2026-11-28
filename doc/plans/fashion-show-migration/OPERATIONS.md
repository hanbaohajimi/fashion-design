# 服装秀配置、启动与恢复

## 本机启动

1. 安装项目要求的 Node、pnpm、Docker Desktop，准备根目录 `.env`。
2. 本机正式工作台设置 `RUNWAY_ENABLED=true`、`RUNWAY_PROVIDER_MODE=live`，按下表配置所需模型。隔离模拟验证使用 `pnpm runway:test:integration`。
3. 执行 `pnpm local:start`。已有平台运行时也可执行 `pnpm runway:up`，该命令准备基础设施、应用增量迁移、构建容器、初始化检查点并等待 Worker 健康。
4. 在已有项目的「创作工具」里打开「服装秀」，或从首页的「服装秀」快捷入口进入。真实服务暂不可用时，可保存需求并查看已有成片。
5. `pnpm runway:doctor` 检查数据库、私有存储、检查点和 FFmpeg；`pnpm runway:doctor --config-only` 仅检查配置和工具。检查不生成付费内容。

根目录不需要安装 Python、uv 或 FFmpeg；均在 Python3.11/bookworm 容器内。容器没有公开端口。停用执行器使用 `pnpm runway:down`，该命令只停止并移除服装秀容器。

`RUNWAY_ENABLED=false` 时默认不启动服装秀，也不影响平台其他功能。修改配置后重新启动 API 与 Python Worker，确保两端模式一致。

## 模型配置与验证

把凭证填写在项目根目录的本地 `.env`。方舟控制台的「开通管理」需启用 Seedream 5.5 和 Seedance 2.5 标准版。API Key 限制了模型权限时，两款都要授权。

| 能力 | 关键配置 | 验证命令 |
| --- | --- | --- |
| 文本 | `AMUX_API_KEY`、`AMUX_BASE_URL`、`AMUX_CLAUDE_MODEL`，默认 Opus 5.5 | `pnpm runway:smoke --provider llm` |
| 图片 | `ARK_API_KEY`，用于 Seedream 5.5 | `pnpm runway:smoke --provider image` |
| 视频 | `ARK_API_KEY`，用于 Seedance 2.5 标准版，首帧模式 1080p、5 秒 | `pnpm runway:smoke --provider video` |
| 音乐 | `RUNWAY_MUSIC_PROVIDER=seed_audio`，使用豆包音频生成模型 1.0 | `pnpm runway:smoke --provider music` |

smoke 会发出真实请求并可能产生供应商费用。启用实际页面时设置 `RUNWAY_PROVIDER_MODE=live`，重启 API 和 Python 执行器。用一位模特和一套服装完成素材、配对、试衣与分镜确认，最后播放并下载成片。

已经开始的任务沿用原模型快照，历史阶段重跑会记录当前模型。模型服务密钥从运行环境读取。Seedance 的真人肖像输入遵循方舟授权素材流程，同一张分镜也可以使用无真人肖像的服装人台验收。

成片以像素最多的镜头尺寸作为画布并输出 H.264。同画幅的镜头可填满画布，混合画幅时等比缩放并补齐空白，以保留完整画面。

### 启用豆包音频配乐

在豆包语音新版控制台开通「豆包音频生成模型 1.0」，把同一项目下的 API Key 填入根目录 `.env` 的 `RUNWAY_MUSIC_SEED_AUDIO_API_KEY`。设置 `RUNWAY_MUSIC_PROVIDER=seed_audio`、`RUNWAY_MUSIC_ENABLED=true`，重新启动 API 和服装秀 Worker。正式服务按音频原始生成时长计费，未被资源包抵扣的用量以账户余额后付费。 [音频生成 API](https://docs.volcengine.com/docs/doubao-voice/audio-generation-http?lang=zh) · [计费概述](https://docs.volcengine.com/docs/doubao-voice/billing-overview?lang=zh)

用 `pnpm runway:doctor --config-only` 检查 `musicProvider`、`musicCredentialsConfigured` 和 `configured.music`。新建服装秀默认生成背景音乐。已有无配乐成片在「制作记录」的「从历史阶段重新制作」选择「配乐」，复用原视频。执行器按视频长度请求纯器乐，混音后将声音裁齐到原片长度。`RUNWAY_MUSIC_TIMEOUT_SECONDS` 控制音乐请求超时，默认 600 秒。

### 使用已有的企业纯音乐配置

在火山引擎开通「AI 音乐生成」，从账号的「密钥管理」取得有权调用该服务的 Access Key ID 和 Secret Access Key。分别填写到根目录 `.env` 的 `RUNWAY_MUSIC_VOLC_AK`、`RUNWAY_MUSIC_VOLC_SK`。`ARK_API_KEY` 用于方舟的图片和视频接口。 [音乐 API 接入指南](https://docs.volcengine.com/docs/audio-video-understanding-and-processing/api-quick-access-guide?lang=zh)

设置 `RUNWAY_MUSIC_PROVIDER=volcengine` 和 `RUNWAY_MUSIC_ENABLED=true`。`RUNWAY_MUSIC_VOLC_BILLING` 默认 `postpaid`，对应按时长后付费。账号使用预付费资源包时填 `prepaid`。`RUNWAY_MUSIC_TIMEOUT_SECONDS` 默认轮询 600 秒。已有 MiniMax 配置可通过 `RUNWAY_MUSIC_PROVIDER=minimax` 继续使用。

火山纯音乐 v5.0 支持 30–120 秒。执行器按成片时长发起生成并在混音时裁齐，5 秒走秀请求 30 秒原曲，最终 MP4 仍为约 5 秒。 [生成纯音乐](https://docs.volcengine.com/docs/audio-video-understanding-and-processing/generate-pure-music-1?lang=zh)

## 测试与隔离

- `pnpm runway:test`：冻结构建测试镜像并在无网络容器内执行单元、契约与媒体处理测试。
- `pnpm runway:test:integration`：使用专用 `fashion-runway-test` Compose 项目、数据库、端口和数据卷，验证 PostgreSQL、MinIO、检查点和模拟生成链路；不读取日常 `.env` 的服务连接或模型令牌。
- 测试端口：PostgreSQL 35432、Redis 36379（需要时）、MinIO 39000/39001。退出只停止该测试项目，数据卷保留便于诊断。
- 平台门禁：`pnpm check`。浏览器流程：`pnpm exec playwright test tests/e2e/runway-workspace.spec.ts`（以实施时实际新增用例名为准）。

运行证据统一位于 `output/runway-migration/`；普通 API 模拟浏览器测试不能替代真实 Python/数据库/存储验证。

## Linux 服务器部署

服装秀的 Compose 服务与当前平台共用 PostgreSQL 和 MinIO。先部署平台，再以服务端秘密配置启用服装秀：

```sh
pnpm db:deploy
pnpm runway:up
pnpm runway:doctor
```

外部数据库使用 `RUNWAY_CONTAINER_DATABASE_URL` 填写容器可访问、密码已 URL 编码的 PostgreSQL DSN；Python 连接不要带 Prisma 专用 `schema` 查询参数。默认检查点 schema 为 `runway_checkpoints`。

反向代理将浏览器的 `/api/` 请求转发到平台 API。沿用平台认证和可信代理配置；服装秀媒体不得绕过 API 直接公开存储。以下配置合并到现有 nginx server，不能覆盖已有认证、TLS 或普通 API location：

```nginx
location ~ ^/api/projects/[^/]+/runway/runs/[^/]+/events$ {
    rewrite ^/api/(.*)$ /$1 break;
    proxy_pass http://platform_api;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}

location ~ ^/api/projects/[^/]+/runway/media/[^/]+/content$ {
    rewrite ^/api/(.*)$ /$1 break;
    proxy_pass http://platform_api;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 10m;
    proxy_set_header Range $http_range;
    proxy_set_header If-Range $http_if_range;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

`platform_api` 指向 NestJS API（本机部署通常为 `127.0.0.1:3001`），在 nginx 的 http 层沿用或定义该 upstream。NestJS 路由本身没有 `/api` 前缀，上述 rewrite 因此只移除一次浏览器前缀；请求参数仍保留。验证 SSE 不缓存、Range 返回206、下载中文文件名正确、未授权用户拒绝访问。

## 故障处理和备份

Worker 租约默认60秒，独立心跳10秒。数据库中的命令和检查点是恢复依据，本地缓存可以重新物化。图像、豆包音频或 MiniMax 音乐同步调用结果不明时显示 NEEDS_ATTENTION，操作人员检查供应商记录后再明确重试。视频和企业纯音乐已有供应商任务 ID 时可恢复查询。供应商任务明确失败后，可通过重试提交新任务。

取消仅确认本地取消意图，远端供应商任务可能继续。等待配对/审核不占执行槽。仅剩配乐失败时保留无配乐成片，支持选择无配乐版本。

升级前同时备份平台 PostgreSQL（含 runway_* 业务表和 runway_checkpoints schema）与 MinIO。备份应对应同一维护窗口，恢复后先以关闭状态启动，运行 doctor 和只读作品检查，再启用 Worker。不能只恢复业务表而丢掉检查点。

回退：关闭 RUNWAY_ENABLED、停止 Worker，保留表和媒体。临时缓存可删除；有作品、历史分支或检查点引用的媒体不可清理。项目复制首版不带服装秀运行历史，原项目成果仍保留。
