# 平台架构

Realm、Ripple 和 Console 分别交付。Auth、Content 和 Operations 提供共享身份、内容和运维能力。

| 组件       | 所有权                                       |
| ---------- | -------------------------------------------- |
| Realm      | 站点页面、公开文章渲染、文章访问组和访客统计 |
| Ripple     | 静态产品页面、演示和播放器                   |
| Console    | 登录会话、内容工作区、项目和发布操作         |
| Auth       | 账号、Passkey、账号 MFA、OIDC 客户端与签名   |
| Content    | 文章与短帖、工作稿、发布稿和素材             |
| Operations | 登记、环境绑定、制品发布、入口配置和故障摘要 |

## 内容与权限

应用调用 Content 的 HTTP 接口。Content 的 PostgreSQL 事务保存工作稿、当前发布稿与发布事件。保存工作稿携带 （实际读取的 revision），发布与撤稿也检查该 revision，接受幂等键。文章正文为 Markdown。受保护文章的当前发布策略决定读取条件，Realm 按文章访问组验证访客 TOTP 授权。账号 MFA 在 Auth 内处理。

素材用稳定 ID 标识。上传从私有目录开始。公开素材通过同一个 CDN 提供，受控附件由 Content 按当前文章发布关系和访问组鉴权。Realm 和 Ripple 共享 CDN 的内容寻址对象与公开 JSON 清单。各应用按自己的界面选择展示条目。

Auth 签发标注主体与资源的 access token。Content 按令牌、客户端、主体角色、目标集合和操作判断权限。Console 使用 host-only Cookie，访问令牌和轮换刷新令牌存于服务端会话。部署操作使用独立的 Operations 权限。

## 入口与诊断

常规站点从 Cloudflare Tunnel 进入 Caddy。媒体子域提供公开资源，文件范围请求由 VPS 处理。运行进程由 systemd 管理，部署用可校验的静态或 Node 制品。应用接入、环境绑定和配置生成见 [站点构建](../ops/BUILD.md) 与 [Web 运维](../ops/WEB.md)。

Console 的项目详情按需读取公网探测、源站就绪和近期请求日志。项目列表读取当前版本和部署记录。外部状态页报告 VPS 或 Tunnel 的连通性。

Operations 停止时已发布应用继续服务。Auth 停止时公开站点继续工作，登录和令牌刷新受影响。Content 停止时文章和短帖的实时读取受影响。共享 CDN 仍从磁盘提供已发布的资源。
