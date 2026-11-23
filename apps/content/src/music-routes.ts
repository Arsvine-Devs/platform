import type { ApiMusicCollection } from "@arsvine/contracts";
import {
  changeRippleMusicPublication,
  getRippleMusicDraft,
  listPublicRippleMusic,
  updateRippleMusic,
} from "@arsvine/core-db";
import { Type, type Static } from "@sinclair/typebox";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { authenticate } from "./access.js";
import { mutationFor, withRevision } from "./http.js";

const draft = Type.Object(
  {
    tracks: Type.Array(
      Type.Object(
        {
          id: Type.String({ pattern: "^[a-z0-9-]{1,100}$" }),
          title: Type.String({ minLength: 1, maxLength: 400 }),
          artist: Type.String({ minLength: 1, maxLength: 400 }),
          audioAssetId: Type.String({ format: "uuid" }),
          artworkAssetId: Type.Optional(Type.String({ format: "uuid" })),
        },
        { additionalProperties: false },
      ),
      { maxItems: 100 },
    ),
  },
  { additionalProperties: false },
);

function replyWithCollection(
  reply: FastifyReply,
  collection: ApiMusicCollection,
) {
  withRevision(reply, collection);
  return { collection };
}

export function registerMusicRoutes(
  app: FastifyInstance,
  auth: ReturnType<typeof authenticate>,
) {
  const path = "/v1/admin/music/ripple";
  app.get("/v1/music/ripple", async () => ({
    tracks: await listPublicRippleMusic(),
  }));
  app.get(
    path,
    { onRequest: auth("content:read", "ripple") },
    async (_request, reply) =>
      replyWithCollection(reply, await getRippleMusicDraft()),
  );
  app.patch<{ Body: Static<typeof draft> }>(
    path,
    {
      onRequest: auth("content:write", "ripple", ["content:read"]),
      schema: { body: draft },
    },
    async (request, reply) =>
      replyWithCollection(
        reply,
        await updateRippleMusic(
          request.body.tracks,
          mutationFor(request, { revision: true }),
        ),
      ),
  );
  for (const action of ["publish", "unpublish"] as const) {
    app.post(
      path + "/" + action,
      { onRequest: auth("content:publish", "ripple", ["content:read"]) },
      async (request, reply) =>
        replyWithCollection(
          reply,
          await changeRippleMusicPublication(
            action === "publish",
            mutationFor(request, { revision: true, key: true }),
          ),
        ),
    );
  }
}
