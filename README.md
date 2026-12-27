# Sixuan 私选

Windows x64 入口均以所在目录定位项目。完整解压后，保留 app 与「服务器配置」原有相对位置。运行时会使用 app/runtime/node.exe。若缺少运行依赖，首次启动将联网准备锁定版本的依赖；无需另外安装 Node.js 或 npm。

| 使用场景 | 入口 | 本机监听 | 工作目录 |
| --- | --- | --- | --- |
| 自己浏览或导入 | 启动本地评审.cmd、导入跨电脑草稿.cmd | 127.0.0.1:4193 | CrossData |
| 临时分享测试 | [服务器配置/一键启动服务器.cmd](服务器配置/一键启动服务器.cmd) | 127.0.0.1:4194 | ServerData |
| 已有 HTTPS 代理和固定域名 | start-server.cmd 与 .env | 127.0.0.1:4194 | ServerData |

## 临时分享

双击「服务器配置」中的「一键启动服务器.cmd」。首次运行需要下载依赖和 [Cloudflare 官方隧道程序](https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2)。启动器先检查 SHA-256，核对首页与会话接口后才显示并打开 HTTPS 地址。此地址可由外部访问，任何得到链接的人都可浏览已公开内容和注册。请只向预期参与者分享，勿传递邀请链接、口令或邮件目录。

- 按 Q 回车停止本次服务，按 O 重新打开，按 M 打开模拟邮件目录。先保存正在编辑的资料。关闭电脑、睡眠或断网将影响可用性。
- [Quick Tunnels 官方使用说明](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)将该模式定位为测试用途，存在并发限制且没有可用性保证。重启可能分配新域名。请重新登录并重新获取失效的验证链接。浏览器访客书签和主题按域名保存。
- server-settings.json 只放非敏感配置。默认端口 4194，避免与 4192、4193 冲突。数据目录限 ServerData 或 ServerData-名称。临时隧道与固定代理入口不要同时使用同一数据目录。临时入口无需 .env。不要把本机端口暴露到公网。
- 服务器不自动导入本机草稿。全新 ServerData 的前台显示零作品是正常结果。只有在两名管理员分别完成录入、核权、审核、发布后才显示作品。
- 仍采用人工邮件交付。核对收件人后私下交付 ServerData/outbox 对应文件中的 url。不要对外发整个目录。首次管理员邀请可在程序根目录另开 PowerShell，按下面示例将地址替换成当前窗口的有效 HTTPS 地址及两位管理员邮箱。自定义目录与端口时同步修改对应变量。名册封存后不会因重启重置。

```powershell
$env:APP_ENV = 'remote'
$env:PUBLIC_ORIGIN = 'https://替换成当前隧道域名'
$env:SIXUAN_ROOT = (Resolve-Path './ServerData').Path
$env:SIXUAN_PORT = '4194'
.\app\runtime\node.exe .\app\ops\admin-invite.mjs --first editor@example.test --second reviewer@example.test
```

固定域名配置另见[原有说明](使用说明.txt)。远端模式仍检查 Host、Origin、会话、CSRF 和后台权限。隧道断开会提示，无自动换域名。日志只记录阶段与故障类别。隧道出口可能共享限流额度。

## 开发与回归

React 源码在 app/ui，入口 app/main.tsx。Node 与 SQLite 在 app/server。管理工具和跨电脑迁移在 app/ops，构建输出保留在 app/dist。只安装运行依赖的目录不能构建前端。先停止站点，再在装有开发工具的终端执行以下命令。

```powershell
cd app
npm ci
npm run typecheck
npm run build
npm test
npm run test:ui
npm run test:admin
npm run test:cross
cd ..
node --test 服务器配置/launcher.test.mjs
```

[原型开发和本机试迁说明](app/README.md)仅解释本地部分。GitHub 根目录的双击入口使用本表的端口。app/scripts/package.ps1 用于单独生成本机评审版，服务器入口随完整仓库提供。

仓库不包含个人库、模拟邮件、密钥、运行日志、隧道二进制、安装缓存或种子图片。备份时分别保管 CrossData 和 ServerData，升级程序前先停止服务。不要把数据目录放到 app/dist 或 app/public。
