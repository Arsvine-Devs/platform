import Fastify from "fastify";
import swagger from "@fastify/swagger";
import { type verifyAccessToken } from "@arsvine/authz";
import {
  checkAssetStorage,
  ContentDataError,
  isPostgresConflict,
  publishedContent,
} from "@arsvine/core-db";
import { siteConfig } from "@arsvine/site-config";
import { log } from "@arsvine/observability";
import { liveBody, readyBody } from "@arsvine/service-health";
import { authenticate } from "./access.js";
import { registerAssetRoutes } from "./asset-routes.js";
import { registerAuthoringRoutes } from "./authoring-routes.js";
import { notFound, protectedGroup, RequestError } from "./http.js";
import { registerMusicRoutes } from "./music-routes.js";

const dataStatuses = {
  NOT_FOUND: 404,
  REVISION_CONFLICT: 412,
  IDEMPOTENCY_CONFLICT: 409,
  RESOURCE_CONFLICT: 409,
  INSUFFICIENT_SCOPE: 403,
  VALIDATION_FAILED: 422,
};

export function buildContentServer(
  content: typeof publishedContent = publishedContent,
  verifyToken?: typeof verifyAccessToken,
) {
  const app = Fastify({
    logger: false,
    bodyLimit: 32 * 1024 * 1024,
    requestTimeout: 120_000,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });
  const auth = authenticate(verifyToken);
  const { displayName, origin } = siteConfig.content;
  app.decorateRequest("contentActor", null);
  app.register(swagger, {
    openapi: {
      info: { title: displayName, version: "0.1.0" },
      servers: [{ url: origin }],
    },
  });

  app.addHook("onRequest", async (_request, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff");
  });
  app.setErrorHandler((error, request, reply) => {
    function send(status: number, code: string, message: string) {
      return reply
        .code(status)
        .send({ error: { code, message, requestId: request.id } });
    }
    if (error instanceof RequestError)
      return send(error.status, error.code, error.message);
    if (error instanceof ContentDataError)
      return send(dataStatuses[error.code], error.code, error.message);
    if (isPostgresConflict(error))
      return send(
        409,
        "RESOURCE_CONFLICT",
        "A resource already uses this identity.",
      );
    if (
      error &&
      typeof error === "object" &&
      "statusCode" in error &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return send(
        error.statusCode,
        "VALIDATION_FAILED",
        "Request data is invalid.",
      );
    }

    log("error", {
      service: "content",
      operation: "content.request",
      requestId: request.id,
    });
    return send(503, "NOT_READY", "Content is unavailable.");
  });

  app.get("/health/live", async () => liveBody("content"));
  app.get("/health/ready", async (_request, reply) => {
    try {
      await content.ready();
      await checkAssetStorage();
      return readyBody("content");
    } catch {
      return reply.code(503).send({ status: "not_ready", service: "content" });
    }
  });

  app.get("/v1/posts", async () => ({ posts: await content.posts() }));
  app.get<{ Params: { slug: string } }>(
    "/v1/posts/:slug",
    async ({ params }) => {
      const post = await content.post(params.slug);
      return post ? { post } : notFound();
    },
  );

  type VariantParams = { slug: string; locale: string };
  app.get<{ Params: VariantParams }>(
    "/v1/posts/:slug/variants/:locale",
    async ({ params }, reply) => {
      const variant = await content.variant(
        params.slug,
        params.locale,
        "public",
      );
      if (variant) return { variant };
      const post = await content.post(params.slug);
      if (post?.access.mode === "totp") {
        return reply.code(403).send({ error: { code: "PROTECTED_CONTENT" } });
      }
      return notFound();
    },
  );
  app.get<{ Params: VariantParams }>(
    "/v1/internal/posts/:slug/variants/:locale",
    { onRequest: auth("content:protected:read", "posts") },
    async (request) => {
      const { slug, locale } = request.params;
      const variant = await content.variant(
        slug,
        locale,
        "totp",
        protectedGroup(request),
      );
      return variant ? { variant } : notFound();
    },
  );

  app.get("/v1/tweets/months", async () => ({
    months: await content.tweetMonths(),
  }));
  app.get<{ Params: { month: string } }>(
    "/v1/tweets/months/:month",
    async ({ params }) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.month)) return notFound();
      const tweets = await content.tweets(params.month);
      return tweets.length ? { month: params.month, tweets } : notFound();
    },
  );

  registerAuthoringRoutes(app, auth);
  registerMusicRoutes(app, auth);
  app.register(registerAssetRoutes, { auth });
  return app;
}
