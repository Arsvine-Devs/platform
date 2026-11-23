import { Type, type Static } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import {
  changePostPublication,
  createPost,
  createTweet,
  deletePost,
  deleteTweet,
  findPost,
  findTweet,
  listPosts,
  listTweets,
  updatePost,
  updateTweet,
} from "@arsvine/core-db";
import { authenticate, canAccess } from "./access.js";
import { mutationFor, notFound, withRevision } from "./http.js";

const noExtras = { additionalProperties: false };
const id = Type.String({ format: "uuid" });
const locale = Type.String({
  minLength: 2,
  maxLength: 16,
  pattern: "^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$",
});
const tags = Type.Array(Type.String({ maxLength: 80 }), { maxItems: 64 });
const postVariant = Type.Object(
  {
    locale,
    title: Type.String({ minLength: 1, maxLength: 300 }),
    excerpt: Type.Optional(Type.String({ maxLength: 2000 })),
    bodyMarkdown: Type.Optional(Type.String({ maxLength: 2_000_000 })),
    originLocale: Type.Optional(Type.Union([locale, Type.Null()])),
    translationState: Type.Optional(
      Type.String({ minLength: 1, maxLength: 32 }),
    ),
  },
  noExtras,
);
const postFields = {
  slug: Type.String({ minLength: 1, maxLength: 160 }),
  sourceLocale: locale,
  pinned: Type.Optional(Type.Boolean()),
  accessMode: Type.Optional(
    Type.Union([Type.Literal("public"), Type.Literal("totp")]),
  ),
  accessGroup: Type.Optional(
    Type.Union([
      Type.String({ maxLength: 160, pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$" }),
      Type.Null(),
    ]),
  ),
  date: Type.Optional(Type.String({ minLength: 10, maxLength: 40 })),
  tags: Type.Optional(tags),
  variants: Type.Array(postVariant, { minItems: 1, maxItems: 16 }),
};
const createPostBody = Type.Object(postFields, noExtras);
const updatePostBody = Type.Partial(
  Type.Object(
    {
      ...postFields,
      removeLocales: Type.Array(locale, { maxItems: 16 }),
    },
    noExtras,
  ),
  { ...noExtras, minProperties: 1 },
);

const tweetFields = {
  content: Type.String({ minLength: 1, maxLength: 10000 }),
  locale: Type.Optional(
    Type.Union([
      Type.Literal("zh-CN"),
      Type.Literal("zh-TW"),
      Type.Literal("en"),
      Type.Literal("ja"),
      Type.Literal("other"),
    ]),
  ),
  tags: Type.Optional(tags),
  visibility: Type.Optional(
    Type.Union([
      Type.Literal("public"),
      Type.Literal("private"),
      Type.Literal("hidden"),
    ]),
  ),
  pinned: Type.Optional(Type.Boolean()),
  publishedAt: Type.Optional(Type.String({ minLength: 10, maxLength: 40 })),
  source: Type.Optional(
    Type.Union([Type.Literal("manual"), Type.Literal("x")]),
  ),
  externalId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  origin: Type.Optional(
    Type.Object(
      {
        provider: Type.Literal("x"),
        externalId: Type.String({ pattern: "^[0-9]{1,19}$" }),
        canonicalUrl: Type.String({ maxLength: 4096 }),
        authorId: Type.String({ pattern: "^[0-9]{1,19}$" }),
        authorUsername: Type.String({ pattern: "^[A-Za-z0-9_]{1,15}$" }),
        importedAt: Type.String({ format: "date-time" }),
        syncedAt: Type.Optional(Type.String({ format: "date-time" })),
      },
      noExtras,
    ),
  ),
};
const createTweetBody = Type.Object(tweetFields, noExtras);
const updateTweetBody = Type.Partial(createTweetBody, {
  ...noExtras,
  minProperties: 1,
});
const uuidParams = Type.Object({ id });
const postLookup = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 160 }),
});
const variantLookup = Type.Object({ id: postLookup.properties.id, locale });

type Resource = { id: string };

export function registerAuthoringRoutes(
  app: FastifyInstance,
  auth: ReturnType<typeof authenticate>,
) {
  const posts = "/v1/admin/posts";
  const tweets = "/v1/admin/tweets";
  const readPost = auth("content:read", "posts");
  const writePost = auth("content:write", "posts", ["content:read"]);
  const publishPost = auth("content:publish", "posts", ["content:read"]);
  const readTweet = auth("content:read", "tweets");
  const writeTweet = auth("content:write", "tweets", ["content:read"]);

  app.get(posts, { onRequest: readPost }, async () => ({
    posts: await listPosts(),
  }));
  app.post<{ Body: Static<typeof createPostBody> }>(
    posts,
    { onRequest: writePost, schema: { body: createPostBody } },
    async (request, reply) => {
      const post = await createPost(
        request.body,
        mutationFor(request, { key: true }),
      );
      withRevision(reply, post);
      return reply
        .code(201)
        .header("Location", posts + "/" + post.id)
        .send({ post });
    },
  );

  app.get<{ Params: Resource }>(
    posts + "/:id",
    { onRequest: readPost, schema: { params: postLookup } },
    async ({ params }, reply) => {
      const post = await findPost(params.id);
      if (!post) return notFound();
      withRevision(reply, post);
      return { post };
    },
  );
  app.get<{ Params: Resource & { locale: string } }>(
    posts + "/:id/variants/:locale",
    { onRequest: readPost, schema: { params: variantLookup } },
    async ({ params }, reply) => {
      const post = await findPost(params.id);
      const variant = post?.variants.find(
        (item) => item.locale === params.locale,
      );
      if (!post || !variant) return notFound();
      withRevision(reply, post);
      return {
        post: {
          ...post,
          variants: post.variants.map(
            ({ bodyMarkdown: _bodyMarkdown, ...item }) => item,
          ),
        },
        variant,
      };
    },
  );
  app.patch<{ Params: Resource; Body: Static<typeof updatePostBody> }>(
    posts + "/:id",
    {
      onRequest: writePost,
      schema: { params: uuidParams, body: updatePostBody },
    },
    async (request, reply) => {
      const post = await updatePost(
        request.params.id,
        request.body,
        mutationFor(request, { revision: true }),
      );
      withRevision(reply, post);
      return { post };
    },
  );
  app.delete<{ Params: Resource }>(
    posts + "/:id",
    { onRequest: writePost, schema: { params: uuidParams } },
    async (request) =>
      deletePost(
        request.params.id,
        canAccess(request.contentActor, "content:publish", "posts"),
        mutationFor(request, { revision: true }),
      ),
  );
  for (const action of ["publish", "unpublish"] as const) {
    app.post<{ Params: Resource }>(
      posts + "/:id/" + action,
      { onRequest: publishPost, schema: { params: uuidParams } },
      async (request, reply) => {
        const post = await changePostPublication(
          request.params.id,
          action === "publish",
          mutationFor(request, { revision: true, key: true }),
        );
        withRevision(reply, post);
        return { post };
      },
    );
  }

  app.get(tweets, { onRequest: readTweet }, async () => ({
    tweets: await listTweets(),
  }));
  app.get<{ Params: Resource }>(
    tweets + "/:id",
    { onRequest: readTweet, schema: { params: uuidParams } },
    async ({ params }, reply) => {
      const tweet = await findTweet(params.id);
      if (!tweet) return notFound();
      withRevision(reply, tweet);
      return { tweet };
    },
  );
  app.post<{ Body: Static<typeof createTweetBody> }>(
    tweets,
    { onRequest: writeTweet, schema: { body: createTweetBody } },
    async (request, reply) => {
      const tweet = await createTweet(
        request.body,
        canAccess(request.contentActor, "content:publish", "tweets"),
        mutationFor(request, { key: true }),
      );
      withRevision(reply, tweet);
      return reply
        .code(201)
        .header("Location", tweets + "/" + tweet.id)
        .send({ tweet });
    },
  );
  app.patch<{ Params: Resource; Body: Static<typeof updateTweetBody> }>(
    tweets + "/:id",
    {
      onRequest: writeTweet,
      schema: { params: uuidParams, body: updateTweetBody },
    },
    async (request, reply) => {
      const tweet = await updateTweet(
        request.params.id,
        request.body,
        canAccess(request.contentActor, "content:publish", "tweets"),
        mutationFor(request, { revision: true }),
      );
      withRevision(reply, tweet);
      return { tweet };
    },
  );
  app.delete<{ Params: Resource }>(
    tweets + "/:id",
    { onRequest: writeTweet, schema: { params: uuidParams } },
    async (request) =>
      deleteTweet(
        request.params.id,
        canAccess(request.contentActor, "content:publish", "tweets"),
        mutationFor(request, { revision: true }),
      ),
  );
}
