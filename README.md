<h1 align="center">
  <img src="apps/web/public/branding/logo-original-transparent-256.webp" width="46" alt="" align="absmiddle">
  Atelier · AI 服装设计平台
</h1>

<p align="center">从手绘和面料生成款式图，在同一个项目里改款、试穿、走秀，做出一组系列造型。</p>

<p align="center">
  <a href="doc/demos/intermission-blue/atelier.mp4?raw=1"><strong>▶ 92 秒创作实录（MP4）</strong></a>　·
  <a href="doc/demos/intermission-blue/lookbook.pdf">翻阅系列款册</a>　·
  <a href="doc/demos/intermission-blue/README.md">草图与提示词</a>　·
  <a href="#本地启动">本地启动</a>
</p>

<a href="doc/demos/intermission-blue/atelier.mp4?raw=1">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="doc/demos/intermission-blue/cover.webp">
    <img src="doc/demos/intermission-blue/runway.webp" width="100%" alt="《幕间蓝调》从左到右依次为手绘草图、AI 生成的披肩叠褶套装、模特在石庭走秀。点击打开中文演示短片">
  </picture>
</a>

## 幕间蓝调 · 从一张手绘稿到三套造型

**剧院散场时，能不能让一抹陶土色只在迈步时露出来？** 设计师把暖色藏进墨靛色的百褶裙，腰间用一条同色窄腰封呼应。第一次生成的款式图里，这抹暖色却抢了披肩的风头。

### 01　把草图、面料和色卡连到同一张图

手绘稿上，披肩从左肩斜落到右腰。设计师从面料库选出灰蓝乔其纱、象牙白棉府绸和靛蓝牛仔布，把它们和手绘稿、四色卡一起连到图片节点。首稿生成后，打开「设计过程」就能查到这一版用了哪些参考。

[![无限画布上的三块面料、四色卡和手绘稿连向首稿，右侧保留局部修改后的版本](doc/demos/intermission-blue/canvas.webp)](doc/demos/intermission-blue/board.webp)

[放大看画布](doc/demos/intermission-blue/board.webp)　·　[使用这张手绘稿](doc/demos/intermission-blue/sketch.webp)

### 02　只改裙褶，保留腰封

选中首稿，请设计助手挑出一处值得改的细节。它注意到，手绘里的一条细线在首稿上变成了宽三角。设计师用「局部修改」框住右侧裙褶，让陶土色退回褶里。

![从左到右为手绘、首稿、画面右侧的局部修改选区和修改结果。裙褶内的陶土色变窄，腰封仍在原位](doc/demos/intermission-blue/detail.webp)

<p align="center">手绘稿　→　生成首稿　→　框选修改区域　→　改款结果</p>

### 03　转到背面，再看它走起来

在「试衣间」选中改好的套装和模特，生成正面试穿图。打开 360° 展示，拖动角度条查看披肩背后的落点。进入「服装秀」，确认模特、服装和石庭背景，核对试衣图与分镜，就能生成开头的走秀镜头。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="doc/demos/intermission-blue/fitting-still.webp">
  <img src="doc/demos/intermission-blue/fitting.webp" width="100%" alt="试衣间转台实录，模特转身展示雾蓝披肩的侧面、背面和正面">
</picture>

### 04　用同一组颜色扩展系列

把试穿图选作系列核心款，在「系列工作台」取色，再分别生成短马甲和衬衫。短马甲把象牙白移到最外层，衬衫款则让白色从腰封下露出来。三套造型和色板一起导出为 [两页 PDF 款册](doc/demos/intermission-blue/lookbook.pdf)。

[![《幕间蓝调》三套造型，从左到右为披肩叠褶核心款、象牙白短马甲款和衬衫款](doc/demos/intermission-blue/looks.webp)](doc/demos/intermission-blue/lookbook.pdf)

以上画面来自《幕间蓝调》项目的操作实录和导出文件。短片省略了生成等待。试穿和走秀用于预览造型，实际版型、合体度和面料表现仍需打样确认。

## 本地启动

Atelier 面向桌面浏览器。准备 **Node.js ≥ 22.12、pnpm 11.9.0 和 Docker Desktop**。Windows 用户在仓库根目录运行以下命令，也可以双击 [start-platform.cmd](start-platform.cmd)。

```powershell
pnpm local:start
```

1. 在[登录页](http://localhost:3000/login)选择「创建账号」，到[本地邮箱](http://127.0.0.1:54324)打开确认邮件并设置密码。
2. 选择「新建项目创作」，添加色卡或导入[示例草图](doc/demos/intermission-blue/sketch.webp)。登录、建项和画布编辑无需模型密钥。
3. 体验 AI 创作时，按[模型配置](doc/development/local-setup.md#开启-ai-与视频)填写 `ARK_API_KEY` 和 `AMUX_API_KEY`。模型调用可能产生费用。[服装秀](doc/plans/fashion-show-migration/OPERATIONS.md)默认关闭，启用后由独立的 Python 服务执行。

[macOS 与 Linux 手动启动](doc/development/local-setup.md#手动启动)　·　[升级已有环境](doc/development/local-setup.md#升级与停止)　·　[常见问题](doc/development/local-setup.md#常见问题)

## 开发与文档

| 模块 | 在项目中的职责 |
| --- | --- |
| [Web](apps/web/) | Next.js、React 与 tldraw 实现无限画布、设计助手和各工作台 |
| [API](apps/api/) | NestJS 管理项目权限、设计版本、素材引用和任务状态 |
| [Worker](apps/worker/) · [服装秀](apps/runway/) | BullMQ 处理生成与导出，Python 执行器制作秀场镜头 |
| [共享包](packages/) | 模型适配、共享类型、图像处理和 Prisma 数据模型 |

[文档目录](doc/README.md)　·　[画布架构](doc/architecture/unified-creation-canvas.md)　·　[设计规范](apps/web/DESIGN.md)　·　[本地检查](doc/development/local-setup.md#常用检查)　·　[脚本目录](scripts/README.md)
