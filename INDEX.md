# ARSVINE PLATFORM 仓库地图

[项目主页](./README.md) · [文档入口](./docs/README.md)

Platform 集中维护 Console、Auth、Content、Operations 和共享运行时包。

## 应用与服务

| 范围            | 责任                                                               | 入口                                                 |
| --------------- | ------------------------------------------------------------------ | ---------------------------------------------------- |
| `apps/console/` | `console.arsvine.com` 的 UI、Host-only session 和 BFF              | [`apps/console/README.md`](./apps/console/README.md) |
| `apps/auth/`    | `auth.arsvine.com` 的 Better Auth、OAuth/OIDC、JWKS、Passkey、TOTP | [`apps/auth/README.md`](./apps/auth/README.md)       |
| `apps/content/` | 工作稿、发布稿、曲库、附件与公开内容读取                           | [`apps/content/README.md`](./apps/content/README.md) |
| `ops/`          | 应用登记、部署、入口与观测配置                                     | [`ops/WEB.md`](./ops/WEB.md)                         |

## 共享包

| 范围                      | 责任                                   | 入口                                                                     |
| ------------------------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `packages/authz/`         | Auth JWT/JWKS 校验和 scope/role 判定   | [`packages/authz/README.md`](./packages/authz/README.md)                 |
| `packages/contracts/`     | API 线协议 TypeScript 类型             | [`packages/contracts/README.md`](./packages/contracts/README.md)         |
| `packages/core-db/`       | Content 的 PostgreSQL 事务与素材存储   | [`packages/core-db/README.md`](./packages/core-db/README.md)             |
| `packages/observability/` | 结构化服务日志                         | [`packages/observability/README.md`](./packages/observability/README.md) |
| `packages/env/`           | 动态环境读取、dotenv 入口和 envctl CLI | [`packages/env/README.md`](./packages/env/README.md)                     |
| `packages/site-config/`   | 固定服务拓扑和协议常量                 | [`packages/site-config/README.md`](./packages/site-config/README.md)     |

## 人类文档

- 文档入口：[`docs/README.md`](./docs/README.md)
- 文档目录：[`docs/INDEX.md`](./docs/INDEX.md)
- 开发与验证：[`docs/DEVELOPMENT.md`](./docs/DEVELOPMENT.md)
- 架构与所有权：[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)
- 配置、健康检查与发布：[`docs/OPERATIONS.md`](./docs/OPERATIONS.md)
- 安全边界：[`docs/SECURITY.md`](./docs/SECURITY.md)

## 机器事实来源

- workspace 边界与命令：根目录 `package.json`、`pnpm-workspace.yaml`
- 每个服务的命令与依赖：对应 `apps/*/package.json`
- 固定拓扑：`packages/site-config/src/index.mjs`
- 动态环境变量：`config/env-contracts.json`、对应 `apps/*/.env.example` 与 `corepack pnpm envctl ...`
- Content 数据结构：`migrations/core/0001_content.sql`
- API wire types：`packages/contracts/src/index.ts`
- 质量工具：`config/` 与根目录脚本
