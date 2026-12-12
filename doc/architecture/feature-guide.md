# 功能指引

指引由 `apps/web/src/components/feature-guide/FeatureGuideProvider.tsx` 管理。页面就绪后，在账号菜单选择「功能指引」。画布的入口位于「全部功能 → 画布操作说明 → 查看界面指引」。

## 页面与步骤

指引只介绍当前页面上存在且可操作的功能。

| 页面类型 | 路径 | 步骤内容（目标均存在时） |
| --- | --- | --- |
| `home` | `/` | 新建画布、试穿与服装秀快捷入口、最近项目 |
| `assets` | `/assets` | 查找文件、个人评级 |
| `projects` | `/projects` | 工作区目录、新建项目、搜索 |
| `workspace` | `/:projectId` | 创作连线、全部功能、创作框、参考素材、助手与引用 |
| `studio` | `/:projectId/studio` | 返回画布、当前资料、可用的保存或提交操作 |
| `fabrics` | `/fabrics` | 搜索筛选、面料预览、加入项目（3步） |

登录、认证、分享、原型及其他未匹配路由不启动指引。未登录时不展示。步骤文案集中于 `guide-model.ts`；`studio` 的资料标题可以读取目标的 `data-guide-title`。

助手按目标的 `data-guide-variant` 适配当前能力：`collapsed` 介绍展开“设计助手”，`mobile` 介绍切换“助手”视图，`input` 介绍输入需求与生成前确认，`history` 说明只读历史与顶部“新建对话”，`paused` 说明从“助手设置”恢复。状态改变时更新当前文案。资料页只有 `data-guide-switcher="true"` 时介绍切换资料，只有 `data-guide-revision="true"` 时介绍修订号，不从其他说明文字推断能力。

面料筛选指向“规格筛选”入口，说明分类、成分、供应商和克重条件，并区分搜索框可查的名称、标签、编号。

## 展示与生命周期

- 使用 `data-guide-page` 标记页面类型，使用 `data-guide-ready` 标记资料是否就绪。打开、刷新或切换页面时由用户直接操作页面。
- 通常由用户从菜单打开指引。为指定账号预约下次登录指引时，在 `login_guide_requests` 中登记对应的用户 ID。密码验证成功后原子领取一次；刷新会话不领取。没有显式返回地址时，这一次登录进入首页。当前标签页等候对应账号的页面及目标控件就绪后展示，后续刷新沿用常规行为。
- 指引启动后注册监听。各步骤使用 `data-guide` 定位真实控件，随目标出现、隐藏或禁用更新。
- 业务弹层或后台标签页会暂停当前步骤。回到页面后继续。切换路由、查询参数或账号会结束当次指引。
- 跳过、Escape 或完成会关闭弹窗并清理监听。再次从菜单打开时从第一步开始。

## 视觉、定位与键盘

`FeatureGuideOverlay` 复用 `MotionDialog` 的 `guide` 变体，以原生 `dialog.showModal()` 管理模态层与背景不可交互。SVG柔和遮罩挖洞，暖白与深绿双层轮廓标出目标；说明卡沿用暖白纸面、深绿动作色、共享圆角和浮层阴影。标题16px、正文14px、步数12px，操作按钮至少44px。

桌面在目标四周比较位置，减少卡片与高亮重叠；<768px先尝试底部，再比较顶部。定位计入visualViewport偏移与安全区，卡片距可见边缘16px，过高时内部滚动；目标必要时立即滚入视口。高亮按滚动祖先的client box及可见视口裁剪，排除祖先边框与滚动条占用，并考虑缩放后的尺寸。

`useGuideGeometry` 用ResizeObserver追踪目标、全部祖先与说明卡尺寸，用MutationObserver追踪兄弟DOM重排、文本及布局属性变化，并监听图片等资源加载与字体加载完成。滚动、窗口及visualViewport变化同样触发测量；事件通过单个rAF合并，空闲不运行持续rAF循环。暂停、关闭与卸载时清理观察器、事件和待执行帧。

进入使用 `--motion-guide-enter`（150ms）透明度动画，因业务弹层暂挂及普通跳过、Escape、完成时使用 `--motion-guide-exit`（120ms）淡出，普通关闭在淡出结束后卸载。离开路由或切换账号立即卸载。步骤正文使用150ms淡入。减弱动态将弹层动画时长归零并关闭正文动画。高对比度下卡片补充系统色边界。

指引提供上一步、下一步/完成与跳过；首步禁用上一步。Tab和Shift+Tab保留在当前dialog，Escape退出，步数与说明采用 `aria-live="polite"`。关闭后通过共享弹层逻辑返回安全焦点；路由已改变或页面隐藏时不强行恢复，避免重新聚焦输入而唤起手机键盘。

## 验证入口与边界

在仓库根目录运行：

```powershell
pnpm --filter @fashion/web test src/components/feature-guide/guide-model.spec.ts src/components/feature-guide/guide-layout.spec.ts src/components/feature-guide/guide-copy.spec.ts
pnpm --filter @fashion/web lint
pnpm --filter @fashion/web typecheck
pnpm test:e2e tests/e2e/feature-guide.spec.ts --project=chromium
```

单元测试覆盖路由识别、高亮和说明卡的边界、助手状态文案及面料筛选入口。浏览器测试使用受控接口，覆盖主动打开、首次访问与刷新、键盘操作、业务弹层、只读资料和窗口变化，并检查指引期间的业务写入。截图位于 `output/feature-guide/`。
