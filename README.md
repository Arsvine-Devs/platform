# ARSVINE PLATFORM

`Arsvine-Devs/platform` 管理 Arsvine 站点的构建、发布、身份和内容。Realm 和 Ripple 通过各自的 `site.yaml` 接入。Console 提供项目、部署、请求日志和内容编辑。

Realm 负责个人站，Ripple 负责产品与播放体验。平台提供共同身份、内容编辑与发布、应用部署和故障诊断。

## 受众

| 受众          | 入口                        |
| ------------- | --------------------------- |
| 访客 / GitHub | 本 README                   |
| 维护者        | [`docs/`](./docs/README.md) |
| AI            | [`AGENTS.md`](./AGENTS.md)  |

## 当前服务链路

```text
Cloudflare Tunnel → Caddy → 静态目录和 Node 服务
Console → Operations、Auth OIDC、Content
Realm → Content 公开文章、短帖及受控附件
Content → PostgreSQL 工作稿、发布稿和素材元数据
Realm / Ripple → cdn.arsvine.com → 同一份公开对象与媒体清单
```

公共包由此仓库维护，跨仓库使用锁定的包来源。Web 运行时安装、站点登记和发布见 [Web 运维](./ops/WEB.md)。新增站点从 [站点构建](./ops/BUILD.md) 开始。

## 快速开始

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

详见 [`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)。质量门禁：`corepack pnpm check`（不含远程部署/发布）。
