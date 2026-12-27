# 私选 · 立项稿 1.2 跨电脑实施版

- 新增 ops/delta.json、ops/seed-lock.json 与 ops/cross-source.mjs。文档第 8.1 节的记录随程序交付，按文件白名单核对种子和静态图，不读取旧电脑运行目录。
- 替换 ops/migrate.mjs，新增 ops/reconcile.mjs，更新 ops/readiness.mjs。保留位置、时间、作品来源与历史引用。已编辑值与输入不同会报告差异，名称和年份相同的不同 ID 不自动合并。
- 更新管理台无图提示和草稿预览。无获准封面不能送审，无横幅不虚构图片。由管理员独立登记的新图沿用服务端解码与衍生图处理。
- Windows 程序、源码、种子分别打包。新增跨电脑导入脚本及无种子、完整种子、双包、无图回退、冲突与权限测试。源码服务使用 4192，Windows 评审版使用 4193 和独立的 CrossData。
- 保持零公开。本次无需原电脑实库。未批准任何图片权利、正式首发白名单或生产发布。

## 下列为 1.1 历史变更，旧库导入方式已被 1.2 取代
### 1.1 已有功能

- 独立的公众站工程与可复现构建。保留私人版的视觉、分类、专题规则及旧链接兼容，作品详情使用 /works/稳定ID，支持刷新、索引正文、标题、分享图和站点地图。
- 实现邮箱验证、账号安全、找回密码、设备退出、注销、具名管理员邀请、动态口令、角色职责审批、撤销会话和只读审计。发信限本机模拟信箱。
- 游客仅本机存储收藏 ID。登录后可预检并确认导入、去重、跨会话同步。撤回内容只留下可删除的不可用状态。
- 编辑草稿、冻结送审、预览、退回、通过、发布、修订、紧急下线、归档与历史复制。参与人不能自审。重复业务请求去重，并发写入需版本一致。
- 增加媒体授权台账、受控衍生图、权利到期检查、投诉处理和本机后台任务。审核前不分发未核验的媒体。
- 增加清单校验、受保护备份与恢复、回环健康检查、单地址目录演练、独立测试和 Windows 本地版打包。外部来源与生产入口默认关闭。

## 代码位置

| 模块 | 文件 |
| --- | --- |
| 路由与前台 | main.tsx、ui/Archive.tsx、Directory.tsx、Library.tsx、Parts.tsx、catalog.ts、navigation.ts、Information.tsx、Favorites.tsx 和配套 CSS |
| 登录与权限 | ui/Account.tsx、ui/api.ts、server/identity.mjs、identity-store.mjs、identity-access.mjs |
| 作品与权利 | ui/Admin.tsx、AdminWork.tsx、AdminMedia.tsx、adminCommon.tsx、server/workflow.mjs、media.mjs、maintenance.mjs |
| 统一访问层 | server/config.mjs、database.mjs、http.mjs、index.mjs、catalog.mjs、site.mjs |
| 运维 | ops 目录下的 invite、console、migrate、bookmarks、backup、restore、watch、release、readiness 及恢复辅助模块 |
| 工程交接 | tests、docs、scripts、package.json、package-lock.json、tsconfig.json、vite.config.ts |
