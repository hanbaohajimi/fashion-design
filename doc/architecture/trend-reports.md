# 发现与趋势报告

登录后点击工作区的「发现」直达 `/trends`。页面将 [团队原版模板](../../apps/web/public/trends/report.html) 与一个已发布版本的 JSON 合并到独立的 iframe。模板保留封面、原有页内锚点、七节连续阅读、Canvas 罗盘、造型热点和灯箱。外层目录开合不重建报告。用户阅读中不自动换版，下一次打开时读取最新发布的年度。

## 首次部署

使用仓库现有的 `pnpm local:start`，或先在目标环境执行 `pnpm db:deploy` 并构建内部包，再启动更新后的 API 和 Web。迁移 `20261211090000_trend_report_versions` 新建两个表、枚举、索引和只允许追加的触发器。部署 API 时随包提供 `apps/api/assets/trends/2026.json`。发布 Web 时保留 `public/trends/`。

API 首次启动时校验并写入[团队首版](../../apps/api/assets/trends/2026.json)，当 2026 年尚无其他版本时自动发布。重复启动不替换已有稿件，也不重置发布记录。若初始化失败，检查 API 的 Trends 日志、迁移和数据文件后重启。报告数据与图片来自团队资料，使用限制详见[来源记录](../../apps/web/public/trends/2026/SOURCE.md)。

在 API 环境变量 `TREND_REPORT_ADMIN_USER_IDS` 填写允许编辑的本地用户 ID，对应 `users.id`，多个 ID 用英文逗号分隔。默认留空，无账号可以导入或发布。读取已发布内容只需正常登录。管理操作沿用登录 Cookie 和系统的 Origin 校验，作者身份取自登录会话。

## 数据导入与管理

编辑器或内部工具使用以下接口。路径包含 Web 代理前缀 `/api`，直接访问 Nest 时去掉它。管理端点只对报告管理员开放。

| 请求 | 用途 |
| --- | --- |
| GET `/api/trends/reports/current` | 返回发布年份最大的一份当前快照 |
| GET `/api/trends/reports/2026` | 返回指定年份当前快照 |
| POST `/api/trends/reports/validate` | 校验完整导入包，返回信源、图片计数及核对项，不写库 |
| POST `/api/trends/reports/import` | 同样的校验通过后保存草稿，返回版本号、摘要和核对项 |
| GET `/api/trends/reports/2026/versions` | 返回 currentVersion、版本元数据和切换历史 |
| GET `/api/trends/reports/2026/versions/2` | 管理员预览或导出第 2 版的完整数据 |
| POST `/api/trends/reports/2026/versions/2/publish` | 发布尚未上线的第 2 版 |
| POST `/api/trends/reports/2026/versions/1/rollback` | 将阅读入口切回曾经发布的第 1 版 |

1. 复制首版 JSON，或取预览接口的 `content`。按[共享数据契约](../../packages/shared/src/trend-report.ts)编辑，保留大写数据键。年度时间轴从上一年 12 月排到当年 11 月，四季分别对应四份手记。图片字段使用 `looks/cn-05.jpg` 形式的相对文件名。此版仅支持随模板交付的 39 份素材，导入包只含数据，不能替换脚本、样式或上传图片。
2. 向校验接口发送 JSON 对象，`content` 为整份报告对象，`note` 为可选修订说明，最长 500 字。确认校验结果后原样发送至导入接口。服务将对象键排序后计算 SHA-256，数组顺序保持原样。同年导入相同内容会返回已有版本并标记 `created: false`，仅修改备注不会生成新版本。
3. 根据版本列表核对当前版本和草稿内容。发布和回退请求体均为 `{"expectedVersion":1}`，数字取自刚读到的 `currentVersion`。一个全新年度首次发布使用 `{"expectedVersion":null}`。版本号在各年度内递增，独立于页脚的编辑版号 `edition`。
4. 发布和回退会复核内容并在年度事务锁下核对当前版本。并发冲突返回 409，先重新读取历史，确认后再操作。只能回退到本年度曾发布的版本，不能删除或覆盖旧数据。已发布列表和变更记录以 `trend_report_versions`、`trend_report_changes` 为准，每次切换保留作者、时间及前后版本号。

普通读取只返回 `year`、`version`、`sha256` 和 `content`。服务使用私有缓存与 ETag 支持条件请求。草稿、作者和内部备注不进入阅读接口。未登录返回 401，管理员权限不足返回 403，找不到已发布内容或指定版本返回 404。

## 信源校验边界

导入校验必填字段、HTTP(S) 链接格式、重复主信源、关键词与引文的关联、同名色板、季节和时间轴对应、热词与榜单数值以及图片文件名。结构错误返回 400 和错误字段。可复用同一篇文章作为多个引文的出处。

`httpSources` 列出未经加密的原始链接，`keywordsWithoutExcerpt` 列出缺少关联摘录的趋势词。这些项目需要人工核对。服务不请求导入者指定的外部站点，也不自动认证报道内容、真实销量或授权状态。

## 验证

- 使用 `pnpm --filter @fashion/api test src/modules/trends` 运行定向校验和仓库单测。与仓库其他 API 测试一样，需加载测试用 DATABASE_URL。
- 集成测试使用本机独立空库，数据库名以 `_test` 结尾。仅在该测试进程配置指向该库的 `DATABASE_URL`，先运行 `pnpm db:deploy`，再设置 `TREND_REPORT_TEST=1` 后运行上面的 API 测试。测试使用真实 PostgreSQL 和 Nest HTTP 接口、替代的登录身份。测试库会保留只追加的版本与切换历史，重复验证使用新的空库。
- 使用 `pnpm exec playwright test tests/e2e/trend-report.spec.ts --workers=1` 检查首页入口、滚动、锚点、季节切换、色卡及灯箱、读取失败重试与登录返回。此组浏览器用例模拟平台 API。
