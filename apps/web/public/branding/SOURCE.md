# Atelier 品牌素材

Atelier 沿用原森织图形。原始图形来自用户提供的 `forest_logo_web_assets.zip`，于 2026-10-25 接入。自 2026-11-21 起，英文名作为独立文本与图形组合。

| 文件 | 用途 |
| --- | --- |
| logo-navigation-light-256.webp | 深绿背景导航，显示尺寸 44px |
| logo-original-transparent-256.webp | 浅色背景的小尺寸品牌标识 |
| logo-original-transparent-1024.webp | 登录页彩色标识，桌面显示 240–360px，手机 64px |

浏览器图标沿用 2026-10-26 的浅色版本，由原始彩色透明标识等比缩放后置于 `#fffefa` 底色上。`src/app/favicon.ico` 包含 16/32/48/64px，`src/app/icon.png` 为 32px，`src/app/apple-icon.png` 为 192px。默认页面标题与应用名称为 Atelier。

这些文件是透明位图试用版，不是矢量源文件。原包说明指出：透明背景由颜色分离得到，边缘抗锯齿和浅色裙摆透明度存在近似。应在实际背景和尺寸下复核；1024px 为文件像素尺寸，不代表同等原生绘制细节。后续精修应替换资产并保持当前命名及比例。

展示板、不透明原始裁切与重复尺寸不在生产页面中使用。完整原包由用户保留。
