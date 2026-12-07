# 发布与日常操作

[返回文档目录](./INDEX.md)

Web 入口、编排、站点权限和诊断见 [Web 运维](../ops/WEB.md)。Auth 检查 PostgreSQL，Content 检查自身数据库和媒体目录，Console 检查会话配置与 Valkey。部署后可在 Console 查询当前发布、源站健康和入口请求摘要。

## 数据服务

在 VPS 准备只监听本机的 PostgreSQL 和 Valkey 二进制。数据库初始化依据 Web 站点登记生成每个环境的角色和配置。Valkey 由独立的 Web 服务启动。

```sh
uv sync --project ops --locked --no-dev --python 3.12
uv run --project ops --locked --no-dev web-data provision --sites ops/config/sites.example.json
sudo ops/.venv/bin/web-data provision --apply
```

Auth、Content 和 Realm 分别使用自己的数据库。为已存在的环境单独创建 Content 数据库时，在安装好依赖的 Platform 根目录执行下列命令。按站点登记选择 `production` 或 `preview`。

```sh
sudo ops/.venv/bin/web-data provision --site content --apply
corepack pnpm --filter '@arsvine/content^...' build
sudo "$(command -v node)" --env-file=/etc/arsvine-web/env/content-production.env apps/content/scripts/initialize-db.mjs
```

新环境用 `sudo ops/.venv/bin/web-initialize production` 生成环境密钥。以同一环境的 Auth 配置执行 `apps/auth/scripts/initialize.mjs`，把客户端登记写入指定的 root 私有文件。再用 `sudo ops/.venv/bin/web-initialize production --auth-state /path/to/auth-state.json` 关联客户端。Content 只接收已登记的 Console 用户令牌和获准读取受保护正文的 Realm 服务令牌。

## 内容发布

Content 保存编辑和发布状态，并提供公开文章与短帖。素材先进入私有目录，发布后通过 CDN 的 `/media/content/` 路径提供。平台通过同一个 CDN 发布[应用共用文件与清单](../ops/WEB.md#公开资源发布)。草稿、私有素材和受保护的文章正文由 Content 鉴权。

[公共状态页](https://status.arsvine.com) 从外部探测站点。诊断请求时可用 Console 的应用状态与请求标识关联 Cloudflare 安全事件。
