# 森织试衣间实施记录

2026 年 11 月 19 日

## 产品入口

试衣间集中在独立页面 `/fitting-room?projectId=…`。首页快捷入口建项完成后直接进入该项目的试衣间，工作区目录可打开最近使用的项目。画布「全部功能」和图片动作在当前标签页跳转，沿用画布离开保存保护。图片动作预选原图，用户确认后才加入单品或选用模特。返回按钮在切换项目后依然指向来源画布。Studio 深链和旧书签携带可识别的选图参数进入同一页面。原衣架页面、挂架陈列、侧面准备、旧搭配面板、专用 API 及其脚本已删除。服装秀从独立入口打开。

试衣间采用 VELL 的固定 Loft 场景和居中全身构图。Try the Look 的编号与当前可见单品相连，Spin Product 提供转台的拖动、惯性和角度定位。右侧依次为「当前搭配」「项目衣橱」「模特」。项目单品由用户主动确认名称、品类和可选裁切范围，支持替换、叠穿顺序和保存套装。项目草稿以账号和项目为本机恢复范围。模特页签提供预置模特、个人库、项目图片和上传。临时选图绑定到当前项目的不可变版本，主动保存才进入个人库。账号所属的服装秀生成模特也在个人库可选。

预置模特文件位于 `apps/api/assets/fitting-room/default-model.webp`。素材为本项目通过 ImageGen 新绘的虚构成年模特，采用素色上衣和长裤、白色棚拍构图及完整头脚，用作统一的可试穿参考。

## 结果身份与任务

- 单品和命名套装通过 `origin=fitting_room` 进入新目录。临时试穿快照按项目、单品修订、穿着顺序和说明计算签名，衣服或穿着说明变化会切换到另一条记录。
- 正面试穿绑定快照和项目模特图片版本。模型按确定顺序接收模特图及单品，使用白色棚拍的版本化提示词。生成任务通过现有 outbox 与 BullMQ 提交。服务端免除本用途的额度校验，并将 `counts_toward_quota` 写为 `false`。前端在新正面图解码后执行 VELL 的 1.05 秒扫线。
- 360° 以具体正面资产和生成版本为身份。项目权限及数据库锁限制并发提交。任务有供应商编号时继续查询。未能确认供应商是否接收的任务进入待核对状态。原始视频落入私有存储后可单独重试后处理。
- 视觉检查从每条视频中识别正面、两侧和背面的顺序。FFmpeg 提取帧并按角度重采样，私有查看器根据清单逐组解码图集。拖动、松手惯性、三秒空闲后的自转、暂停、键盘滑块和正背面定位在试衣间内完成。

## 固定窗景与人物前景

- 背景使用用户提供的 VELL 提示词 §1.1 原图。落地窗、河岸、左侧衣杆与右墙橄榄树来自同一张空景。Web 随应用提供 `apps/web/public/fitting-room/vell-loft.webp`，2400 × 1357。交付文件 SHA-256 为 `0f4c3a801f6739b7809cff9aa5fdb785ff33abb7363b5ae3d457242a29c99677`。
- 正面和转台继续用统一白棚构图生成。API 按项目权限读取模特或试穿正面，在 MinIO 按素材版本缓存透明 WebP。默认模特直接读取预制的 `default-figure.webp`。比较模型后采用随包提供的全精度 MODNet 和 CPU 推理。原始模特、试穿图和签名 Wan 输入继续使用各自的原始素材。模型来源、版本和校验值见[权重说明](../../../packages/ai/assets/modnet/README.md)。
- Worker 按每秒 30 帧读取源视频。新视频经过完整转身检查后，用轮廓宽度定位双侧与背面，并按画面变化量分配各段角度。浅色棚拍的鞋面缺口根据原片颜色和相连的前景修复，输出透明封面和图集。
- 清单中的 `atlasVersion=2` 和 `atlasId` 标识本次发布。打开有原视频的旧转台时，Worker 在本地重建图集，各张图片写完后一起发布。旧图集在重建期间可查看，缺少原视频的历史记录仍可回放。
- 浏览器按屏幕比例裁切房间空景，将模特前景居中叠加。拖动时按浏览器刷新节奏绘制，预读两个方向的图集，连续角度按预乘透明度混合相邻视角。定位时可先显示对应静态封面。取景与滤镜沿用试衣间的场景设置。
- 下方两排控制支持六种光色与三种取景。撤销、重做记录本次编辑中的搭配、模特和视图变化。重置视图只更新光色与取景。已提交的离散选择立即写入项目草稿，刷新恢复当前状态。旧草稿按自然光、全身恢复。

## 部署配置

API 和 Worker 的运行包需要包含 `packages/ai/assets/modnet/` 与对应平台的 ONNX Runtime CPU 原生库。Web 构建提供空景静态文件，API 构建随附默认模特原图和展示图。

应用增量 SQL `20261118140000_fitting_room`。迁移增加账号模特库、转台任务、额度用途、试穿热点和新来源标记，保留已有数据版本。部署前单独核查目标数据库的存量并确认该环境的待应用迁移。

| 配置 | 用途 |
| --- | --- |
| `ARK_API_KEY` | 用于正面试穿和首选的 Seedance 360° 视频生成。 |
| `AMUX_API_KEY`、`AMUX_CLAUDE_MODEL` | 用于转台视觉分析。当前 Worker 配好 Amux 密钥和 HTTPS 签名素材入口后，方舟明确返回真人肖像审核拒绝时会自动调用 `alibaba/happywan` 标准版。未完成跨供应商素材授权及审核规则核验时，部署环境应留空 `FITTING_ROOM_PROVIDER_MEDIA_ORIGIN`。 |
| `FITTING_ROOM_PROVIDER_MEDIA_ORIGIN` | Windows 本地开发可设为 `auto`。`pnpm dev` 与 `pnpm local:start` 会为本地 API 启动 Cloudflare 临时 HTTPS 入口。部署填写供应商可以访问的固定 HTTPS 源站，并将 `GET` 和 `HEAD` 的 `/api/fitting-room/provider-input/:id` 转发至对应 API 路由，保留查询参数。 |
| `FITTING_ROOM_PROVIDER_MEDIA_SECRET` | API 和 Worker 使用同一随机密钥，长度至少 32 个字符。签名绑定任务和具体正面图，自提交时起至多有效一小时。 |
| `FITTING_ROOM_PROVIDER_OUTPUT_ORIGINS` | 视频产物的额外 HTTPS 来源白名单。Amux 的同域 HTTPS CDN 按适配器默认规则读取。 |
| `FITTING_ROOM_FFMPEG`、`FITTING_ROOM_FFPROBE` | Worker PATH 中的 `ffmpeg`、`ffprobe`，或配置实际二进制路径。 |

HappyWan 复用同一张私有正面图的签名地址作为首尾帧，向 Amux `POST /v1/tasks` 提交 720P、10 秒、静音视频。统一任务接口使用 `aspect_ratio: "adaptive"`。详见 [HappyWan 创建任务](https://amux.ai/zh/api-reference/videos/happywan-task)和[任务查询](https://amux.ai/zh/api-reference/videos/happywan-task-retrieve)。

2026-12-20 起，本地代码将新提交的 Amux 转台任务从 Wan 3.0 切换到 HappyWan。重新构建 `@fashion/ai` 并更新 Worker 后生效。已提交的任务仍按原编号查询，已发布的图集沿用原版本，不触发重新生成。无需修改数据库。历史验收中的 Wan 3.0 成片仅代表当时的模型，HappyWan 接入目前只做了模拟接口和队列测试。

反向代理只转发签名读取路径，保留 `no-store`，避免记录签名查询值。Windows 本地入口退出后会重连，后续任务读取更新后的域名。连接日志位于 `output/local-start/fitting-media-<API端口>.log`。[Cloudflare 临时隧道](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)仅用于开发。

本轮验收结果见[验收记录](ACCEPTANCE.md)。
