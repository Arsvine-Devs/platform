import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getContentDb } from "@arsvine/core-db";
import type { AuthPrincipal } from "@arsvine/authz";
import { buildContentServer } from "./server.js";

const databaseUrl = process.env.TEST_CONTENT_DATABASE_URL;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMBAEAAj0sAAAAASUVORK5CYII=",
  "base64",
);

const userScopes = [
  "content:read",
  "content:write",
  "content:publish",
  "assets:read",
  "assets:write",
  "assets:publish",
  "content:protected:read",
];

async function verifyToken(token: string): Promise<AuthPrincipal> {
  const service = token.startsWith("service-");
  return {
    subject: service ? token.slice(8) : token,
    role: service ? undefined : token === "editor" ? "editor" : "owner",
    scopes: userScopes,
    claims: {
      client_id: service
        ? token.slice(8)
        : token === "wrong-client"
          ? "unknown"
          : "console",
      principal_type: service ? "service" : "user",
    },
  };
}

function authorization(token = "owner") {
  return { authorization: `Bearer ${token}` };
}

function mutation(token = "owner", revision?: string, key = randomUUID()) {
  return {
    ...authorization(token),
    "idempotency-key": key,
    ...(revision ? { "if-match": revision } : {}),
  };
}

describe.skipIf(!databaseUrl)("Content with PostgreSQL", () => {
  let app: ReturnType<typeof buildContentServer>;
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "arsvine-content-test-"));
    await Promise.all([
      mkdir(join(root, "private")),
      mkdir(join(root, "public")),
    ]);
    vi.stubEnv("CONTENT_DATABASE_URL", databaseUrl!);
    vi.stubEnv("CONTENT_ASSET_ROOT", join(root, "private"));
    vi.stubEnv("CONTENT_PUBLIC_ASSET_ROOT", join(root, "public"));
    vi.stubEnv("CONTENT_MEDIA_ORIGIN", "https://media.test");
    vi.stubEnv("CONTENT_USER_CLIENT_IDS", "console");
    vi.stubEnv(
      "CONTENT_CLIENT_GRANTS",
      JSON.stringify({
        realm: { scopes: ["content:protected:read"], collections: ["posts"] },
        writer: {
          scopes: ["content:read", "content:write"],
          collections: ["posts"],
        },
      }),
    );
    const sql = await readFile(
      new URL("../../../migrations/core/0001_content.sql", import.meta.url),
      "utf8",
    );
    await getContentDb().query(sql);
    app = buildContentServer(undefined, verifyToken);
  });

  afterAll(async () => {
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true });
    await getContentDb().end();
    vi.unstubAllEnvs();
  });

  it("applies roles, client allowlists and exact machine collection grants", async () => {
    const response = await app.inject("/health/ready");
    expect(response.statusCode).toBe(200);
    for (const [user, path, status] of [
      ["editor", "posts", 200],
      ["wrong-client", "posts", 403],
      ["service-writer", "posts", 200],
      ["service-writer", "tweets", 403],
      ["service-realm", "posts", 403],
      ["service-unknown", "posts", 403],
    ] as const) {
      expect(
        (
          await app.inject({
            url: `/v1/admin/${path}`,
            headers: authorization(user),
          })
        ).statusCode,
      ).toBe(status);
    }
  });

  it("replays a create once, serializes competing edits and keeps the published copy stable", async () => {
    const slug = "sample-" + randomUUID();
    const body = {
      slug,
      sourceLocale: "en",
      variants: [
        { locale: "en", title: "First", bodyMarkdown: "Draft content" },
        { locale: "zh-CN", title: "Translation", bodyMarkdown: "Localized" },
      ],
    };
    const headers = mutation("editor");
    const [created, replay] = await Promise.all(
      [0, 1].map(() =>
        app.inject({
          method: "POST",
          url: "/v1/admin/posts",
          headers,
          payload: body,
        }),
      ),
    );
    expect(created.statusCode, created.body).toBe(201);
    expect(replay.json()).toEqual(created.json());
    const { id } = created.json().post;
    const work = "/v1/admin/posts/" + id;
    const publicVariant = `/v1/posts/${slug}/variants/en`;
    expect((await app.inject(publicVariant)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/admin/posts",
          headers,
          payload: { ...body, slug: slug + "-different" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: work + "/publish",
          headers: mutation("editor", '"1"'),
        })
      ).statusCode,
    ).toBe(403);

    const published = await app.inject({
      method: "POST",
      url: work + "/publish",
      headers: mutation("owner", '"1"'),
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(published.headers.etag).toBe('"2"');
    expect(published.json().post.publishedRevision).toBe(2);
    expect((await app.inject(publicVariant)).json().variant.bodyMarkdown).toBe(
      "Draft content",
    );

    const [one, two] = await Promise.all(
      ["Another", "New"].map((title) =>
        app.inject({
          method: "PATCH",
          url: work,
          headers: mutation("editor", '"2"'),
          payload: {
            variants: [
              { locale: "en", title, bodyMarkdown: "Unsaved in publication" },
            ],
          },
        }),
      ),
    );
    expect([one.statusCode, two.statusCode].sort()).toEqual([200, 412]);
    expect((await app.inject(publicVariant)).json().variant.title).toBe(
      "First",
    );
    expect(
      (await app.inject({ url: work, headers: authorization() })).json().post
        .variants,
    ).toHaveLength(2);

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: work,
          headers: authorization(),
          payload: { pinned: true },
        })
      ).statusCode,
    ).toBe(428);
    expect(
      (
        await app.inject({
          method: "POST",
          url: work + "/unpublish",
          headers: mutation("owner", '"3"'),
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(publicVariant)).statusCode).toBe(404);
  });

  it("keeps asset bytes private, validates bindings and denies a group that has changed", async () => {
    const uploaded = await app.inject({
      method: "POST",
      url: "/v1/admin/assets",
      payload: png,
      headers: {
        ...mutation(),
        "content-type": "image/png",
        "x-filename": "sample.png",
      },
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const { id, visibility } = uploaded.json().asset;
    expect(visibility).toBe("private");
    const asset = "/v1/admin/assets/" + id;
    const publicDisk = join(root, "public", id + ".png");
    await expect(stat(publicDisk)).rejects.toHaveProperty("code", "ENOENT");
    const slug = "protected-" + randomUUID();
    const draft = await app.inject({
      method: "POST",
      url: "/v1/admin/posts",
      headers: mutation(),
      payload: {
        slug,
        sourceLocale: "en",
        accessMode: "totp",
        accessGroup: "initial",
        variants: [
          {
            locale: "en",
            title: "Confidential",
            bodyMarkdown: `![diagram](asset:${id})`,
          },
        ],
      },
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const draftPath = "/v1/admin/posts/" + draft.json().post.id;
    const publish = await app.inject({
      method: "POST",
      url: draftPath + "/publish",
      headers: mutation("owner", '"1"'),
    });
    expect(publish.statusCode, publish.body).toBe(200);
    const meta = (await app.inject("/v1/posts/" + slug)).json().post;
    expect(meta).not.toHaveProperty("variants");
    expect(meta.tags).toEqual([]);
    const protectedPath = "/v1/internal/posts/" + slug;
    const realmHeaders = {
      ...authorization("service-realm"),
      "x-content-access-group": "initial",
    };
    const variant = await app.inject({
      url: protectedPath + "/variants/en",
      headers: realmHeaders,
    });
    expect(variant.statusCode, variant.body).toBe(200);
    expect(variant.json().variant.assets).toEqual({ [id]: { private: true } });
    const attachment = await app.inject({
      url: protectedPath + "/assets/" + id,
      headers: { ...realmHeaders, range: "bytes=0-3" },
    });
    expect(attachment.statusCode, attachment.body).toBe(206);
    expect(attachment.rawPayload).toEqual(png.subarray(0, 4));
    expect(
      (await app.inject({ url: protectedPath + "/assets/" + id })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          url: protectedPath + "/assets/" + id,
          headers: { ...realmHeaders, ...authorization("owner") },
        })
      ).statusCode,
    ).toBe(403);
    const patch = await app.inject({
      method: "PATCH",
      url: draftPath,
      headers: mutation("owner", '"2"'),
      payload: { accessGroup: "new" },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    const again = await app.inject({
      method: "POST",
      url: draftPath + "/publish",
      headers: mutation("owner", '"3"'),
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(
      (
        await app.inject({
          url: protectedPath + "/assets/" + id,
          headers: realmHeaders,
        })
      ).statusCode,
    ).toBe(404);
    const publicAsset = await app.inject({
      method: "POST",
      url: asset + "/publish",
      headers: mutation("owner", '"1"'),
    });
    expect(publicAsset.statusCode, publicAsset.body).toBe(200);
    expect(publicAsset.json().asset.url).toBe(
      `https://media.test/media/content/${id}.png`,
    );
    expect(await readFile(publicDisk)).toEqual(png);
    const staging = join(root, "public", ".publishing");
    expect(await readdir(staging)).toEqual([]);
    if (process.platform !== "win32") {
      expect((await stat(staging)).mode & 0o077).toBe(0);
    }
    await expect(
      stat(join(root, "private", ".publishing")),
    ).rejects.toHaveProperty("code", "ENOENT");
    const unpublished = await app.inject({
      method: "POST",
      url: asset + "/unpublish",
      headers: mutation("owner", '"2"'),
    });
    expect(unpublished.statusCode, unpublished.body).toBe(200);
    await expect(stat(publicDisk)).rejects.toHaveProperty("code", "ENOENT");
  });

  it("resumes a materialization with the same key and checks spoiler assets before publication", async () => {
    const upload = await app.inject({
      method: "POST",
      url: "/v1/admin/assets",
      payload: png,
      headers: { ...mutation(), "content-type": "image/png" },
    });
    expect(upload.statusCode, upload.body).toBe(201);
    const { id } = upload.json().asset;
    const slug = "public-asset-" + randomUUID();
    const created = await app.inject({
      method: "POST",
      url: "/v1/admin/posts",
      headers: mutation(),
      payload: {
        slug,
        sourceLocale: "en",
        variants: [
          {
            locale: "en",
            title: "Diagram",
            bodyMarkdown: `~~~spoiler\n![diagram][reference]\n\n[reference]: asset:${id}\n~~~`,
          },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const publishPost =
      "/v1/admin/posts/" + created.json().post.id + "/publish";
    expect(
      (
        await app.inject({
          method: "POST",
          url: publishPost,
          headers: mutation("owner", '"1"'),
        })
      ).statusCode,
    ).toBe(422);

    const assetPath = "/v1/admin/assets/" + id;
    const destination = join(root, "public", id + ".png");
    const existing = Buffer.from("unexpected file");
    await writeFile(destination, existing);
    const publishAsset = {
      method: "POST" as const,
      url: assetPath + "/publish",
      headers: mutation("owner", '"1"'),
    };
    expect((await app.inject(publishAsset)).statusCode).toBe(503);
    expect(await readFile(destination)).toEqual(existing);
    expect(
      (await app.inject({ url: assetPath, headers: authorization() })).json()
        .asset.visibility,
    ).toBe("publishing");

    await unlink(destination);
    expect((await app.inject(publishAsset)).statusCode).toBe(200);
    expect(await readFile(destination)).toEqual(png);
    expect(
      (
        await app.inject({
          method: "POST",
          url: publishPost,
          headers: mutation("owner", '"1"'),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject(`/v1/posts/${slug}/variants/en`)).json().variant.assets,
    ).toEqual({
      [id]: { url: `https://media.test/media/content/${id}.png` },
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: assetPath + "/unpublish",
          headers: mutation("owner", '"2"'),
        })
      ).statusCode,
    ).toBe(409);
  });

  it("bounds concurrent upload streams and replays a committed upload", async () => {
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const url = origin + "/v1/admin/assets";
    const headers = (key: string) => ({
      ...authorization(),
      "idempotency-key": key,
      "content-type": "image/png",
    });
    const pending = [randomUUID(), randomUUID()].map((key) => {
      let finish!: (asset: unknown) => void;
      let fail!: (error: Error) => void;
      const result = new Promise<unknown>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      const upload = httpRequest(
        url,
        { method: "POST", headers: headers(key) },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
          });
          response.once("error", fail);
          response.once("end", () => {
            if (response.statusCode !== 201)
              return fail(new Error("Upload returned " + response.statusCode));
            finish(JSON.parse(Buffer.concat(chunks).toString()));
          });
        },
      );
      upload.once("error", fail);
      upload.write(png.subarray(0, 1));
      return { key, upload, result };
    });

    try {
      await vi.waitFor(async () => {
        const files = await readdir(join(root, "private"));
        expect(
          files.filter((item) => item.startsWith(".upload-")),
        ).toHaveLength(2);
      });
      const busy = await app.inject({
        method: "POST",
        url: "/v1/admin/assets",
        headers: headers(randomUUID()),
        payload: png,
      });
      expect(busy.statusCode).toBe(429);
      expect(busy.headers["retry-after"]).toBe("2");
      for (const { upload } of pending) upload.end(png.subarray(1));
      const [first] = await Promise.all(pending.map(({ result }) => result));
      const replay = await app.inject({
        method: "POST",
        url: "/v1/admin/assets",
        headers: headers(pending[0].key),
        payload: png,
      });
      expect(replay.statusCode, replay.body).toBe(201);
      expect(replay.json()).toEqual(first);
    } finally {
      for (const { upload } of pending) upload.destroy();
      await Promise.allSettled(pending.map(({ result }) => result));
    }
  });

  it("publishes Ripple tracks only after the audio is public", async () => {
    const playlist = "/v1/admin/music/ripple";
    const publicPlaylist = "/v1/music/ripple";
    expect((await app.inject(publicPlaylist)).json()).toEqual({ tracks: [] });
    const audio = Buffer.alloc(64);
    audio.write("fLaC");
    const uploaded = await app.inject({
      method: "POST",
      url: "/v1/admin/assets",
      payload: audio,
      headers: { ...mutation(), "content-type": "audio/flac" },
    });
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    const audioAssetId = uploaded.json().asset.id;
    const edited = await app.inject({
      method: "PATCH",
      url: playlist,
      headers: mutation("editor", '"1"'),
      payload: {
        tracks: [
          { id: "first", title: "Song", artist: "Artist", audioAssetId },
        ],
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.headers.etag).toBe('"2"');
    expect(edited.json().collection.publishedRevision).toBeNull();
    const publish = () =>
      app.inject({
        method: "POST",
        url: playlist + "/publish",
        headers: mutation("owner", '"2"'),
      });
    expect((await publish()).statusCode).toBe(422);
    const assetPath = "/v1/admin/assets/" + audioAssetId;
    const publicAudio = await app.inject({
      method: "POST",
      url: assetPath + "/publish",
      headers: mutation("owner", '"1"'),
    });
    expect(publicAudio.statusCode, publicAudio.body).toBe(200);
    expect((await publish()).statusCode).toBe(200);
    expect((await app.inject(publicPlaylist)).json()).toEqual({
      tracks: [
        {
          id: "first",
          title: "Song",
          artist: "Artist",
          url: `https://media.test/media/content/${audioAssetId}.flac`,
        },
      ],
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: assetPath + "/unpublish",
          headers: mutation("owner", '"2"'),
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: playlist + "/unpublish",
          headers: mutation("owner", '"3"'),
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(publicPlaylist)).json()).toEqual({ tracks: [] });
  });

  it("publishes short posts in the local calendar month and removes them on hide", async () => {
    const tweet = await app.inject({
      method: "POST",
      url: "/v1/admin/tweets",
      headers: mutation(),
      payload: {
        content: "Short original",
        visibility: "public",
        publishedAt: "2026-07-01T00:30:00+08:00",
      },
    });
    expect(tweet.statusCode, tweet.body).toBe(201);
    const path = "/v1/admin/tweets/" + tweet.json().tweet.id;
    const month = "/v1/tweets/months/2026-07";
    expect((await app.inject(month)).json().tweets[0].content).toBe(
      "Short original",
    );
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: path,
          headers: mutation("editor", '"1"'),
          payload: { content: "Edited draft" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(month)).json().tweets[0].content).toBe(
      "Short original",
    );
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: path,
          headers: mutation("owner", '"2"'),
          payload: { visibility: "hidden" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject(month)).statusCode).toBe(404);
  });
});
