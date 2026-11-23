# Content PostgreSQL

[仓库地图](../../INDEX.md) · [Content 服务](../../apps/content/README.md)

`@arsvine/core-db` 实现 Content 服务的 PostgreSQL 查询与事务。工作稿和已发布稿在同一记录内分别保存。数据库事务检查工作稿版本、绑定素材与幂等键。

数据库的初始结构见 [Content SQL](../../migrations/core/0001_content.sql)。

```sh
corepack pnpm --filter @arsvine/core-db typecheck
corepack pnpm --filter @arsvine/core-db build
```
