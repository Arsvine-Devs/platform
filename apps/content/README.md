# Content

[仓库地图](../../INDEX.md) · [系统架构](../../docs/ARCHITECTURE.md)

Content 管理文章、短帖和素材。Console 通过同源接口转发编辑操作，Realm 读取已发布稿件。每个环境使用独立的 Content PostgreSQL 和素材目录。

## 本地运行

```sh
corepack pnpm --filter '@arsvine/content^...' build
corepack pnpm --filter @arsvine/content db:initialize
corepack pnpm --filter @arsvine/content dev
```

在 [环境模板](./.env.example) 中配置连接和 OAuth 客户端 ID，并创建两个可由 Content 写入的素材目录。发布时，Content 在公开卷内的私有暂存目录完成复制，再原子创建公开文件。将 `TEST_CONTENT_DATABASE_URL` 指向一次性 PostgreSQL 数据库后运行 `corepack pnpm --filter @arsvine/content test`，同时验证数据库事务和二进制素材操作。

## 编辑与发布

| 路径                                         | 操作                                                                                                 |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `/v1/admin/posts`                            | GET 列表。POST 创建工作稿，提交 `slug`、`sourceLocale`、`variants`，以及可选的发布日期、标签和权限。 |
| `/v1/admin/posts/:id`                        | GET、PATCH、DELETE。PATCH 更新文章或指定语言，`removeLocales` 删除指定版本。                         |
| `/v1/admin/posts/:id/variants/:locale`       | GET 工作稿中的语言版本。                                                                             |
| `/v1/admin/posts/:id/publish`、`/unpublish`  | POST 发布当前工作稿或撤稿。返回稿件的新版本号。                                                      |
| `/v1/admin/tweets`、`/v1/admin/tweets/:id`   | 列表和增删改查。PATCH 中显式的 `visibility` 更新发布状态。                                           |
| `/v1/admin/assets`、`/v1/admin/assets/:id`   | 列表和素材信息。POST 集合路径上传原始媒体字节，可用 `X-Filename` 提供文件名。                        |
| `/v1/admin/assets/:id/file`                  | GET 受管理权限约束的文件，支持单范围请求。                                                           |
| `/v1/admin/assets/:id/publish`、`/unpublish` | POST 将素材发布到静态 CDN 或撤下独立公开文件。                                                       |

Ripple 播单通过 `GET/PATCH /v1/admin/music/ripple` 编辑。提交 `tracks` 替换整张列表，每项包含 `id`、`title`、`artist`、`audioAssetId` 以及可选的 `artworkAssetId`。发布、撤下使用 `POST /v1/admin/music/ripple/publish` 与 `POST /v1/admin/music/ripple/unpublish`。公开播放器读取 `/v1/music/ripple`。

编辑、发布和撤下对象时将最新响应的 `ETag` 送入 `If-Match`。创建、发布和撤下操作还需要 `Idempotency-Key`，重试同一操作时沿用原键及参数。版本冲突返回 `412`，同键用于其他操作返回 `409`。文章工作稿与公开稿独立，管理响应中的 `publishedRevision` 指向当前公开稿。

作者权限由已验证的 OAuth 客户端、角色和 scopes 共同确定。编辑可管理工作稿。发布和撤稿需要拥有发布权限。机器访问范围由 `CONTENT_CLIENT_GRANTS` 按客户端和集合指定。

## 公开阅读与素材

文章使用 Markdown 和 GFM，媒体引用写作 `asset:<UUID>`。公开稿只能绑定已通过独立发布的素材。上传默认私有，明确公开后才会在 CDN 的 `/media/content/<UUID>.<ext>` 生成静态文件。撤下公开文章前，其引用的公开素材继续可用。

标记为 `spoiler` 的 Markdown 围栏块会默认折叠。块内媒体引用沿用文章的权限检查。

Realm 使用公开文章索引和短帖月份路径。读取受保护正文或附件时，Realm 验证用户的当前访问组，再向 Content 发送受限机器令牌及 `X-Content-Access-Group`。已发布语言版本的 `assets` 对象给出素材标识及公开 URL，或标记为受控文件。Content 核对当前文章、访问组和素材绑定。
