import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { fileTypeFromFile } from "file-type";
import {
  adminAssetFile,
  changeAssetPublication,
  createAsset,
  findAsset,
  listAssets,
  protectedPostAsset,
  stageAssetUpload,
} from "@arsvine/core-db";
import type { authenticate } from "./access.js";
import {
  mutationFor,
  notFound,
  protectedGroup,
  RequestError,
  withRevision,
} from "./http.js";

const mediaTypes = new Map([
  ["image/avif", "avif"],
  ["image/gif", "gif"],
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["audio/mpeg", "mp3"],
  ["audio/flac", "flac"],
  ["audio/mp4", "m4a"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
]);
const maxUpload = 32 * 1024 * 1024;
const concurrentUploads = 2;
const uuid = Type.String({ format: "uuid" });
const idSchema = Type.Object({ id: uuid });
const slugSchema = Type.String({ minLength: 1, maxLength: 160 });

function oversizedUpload(): never {
  throw new RequestError(
    413,
    "VALIDATION_FAILED",
    "Files must be at most 32 MiB.",
  );
}

async function receiveAsset(source: Readable, path: string) {
  const hash = createHash("sha256");
  let byteLength = 0;
  async function* measure() {
    for await (const chunk of source.iterator({
      destroyOnReturn: false,
    }) as AsyncIterable<Buffer>) {
      byteLength += chunk.length;
      if (byteLength > maxUpload) oversizedUpload();
      hash.update(chunk);
      yield chunk;
    }
  }

  await pipeline(
    measure(),
    createWriteStream(path, { mode: 0o600, flags: "wx" }),
  );
  return { byteLength, sha256: hash.digest("hex") };
}

function byteRange(header: string, size: number) {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const first = parts[1] ? Number(parts[1]) : null;
  const last = parts[2] ? Number(parts[2]) : null;
  if (
    (first !== null && !Number.isSafeInteger(first)) ||
    (last !== null && !Number.isSafeInteger(last))
  )
    return null;

  const start = first ?? Math.max(0, size - (last ?? 0));
  const end =
    first === null || last === null ? size - 1 : Math.min(size - 1, last);
  return start <= end ? { start, end } : null;
}

function sendFile(
  reply: FastifyReply,
  file: { path: string; type: string; size: number },
  rangeHeader: string | undefined,
) {
  reply.header("Accept-Ranges", "bytes").type(file.type);
  if (rangeHeader) {
    const range = byteRange(rangeHeader, file.size);
    if (!range) {
      return reply
        .code(416)
        .header("Content-Range", `bytes */${file.size}`)
        .send();
    }
    const { start, end } = range;
    return reply
      .code(206)
      .header("Content-Range", `bytes ${start}-${end}/${file.size}`)
      .header("Content-Length", end - start + 1)
      .send(createReadStream(file.path, range));
  }
  return reply
    .header("Content-Length", file.size)
    .send(createReadStream(file.path));
}

export async function registerAssetRoutes(
  app: FastifyInstance,
  options: { auth: ReturnType<typeof authenticate> },
) {
  const { auth } = options;
  const prefix = "/v1/admin/assets";
  const read = auth("assets:read", "assets");
  const publish = auth("assets:publish", "assets", ["assets:read"]);
  const protectedRead = auth("content:protected:read", "posts");
  const uploads = new Set<FastifyRequest>();
  const releaseUpload = async (request: FastifyRequest) => {
    uploads.delete(request);
  };
  app.addHook("onResponse", releaseUpload);
  app.addHook("onRequestAbort", releaseUpload);
  app.addContentTypeParser([...mediaTypes.keys()], (_request, body, done) =>
    done(null, body),
  );

  app.get(prefix, { onRequest: read }, async () => ({
    assets: await listAssets(),
  }));
  app.post<{ Body: Readable }>(
    prefix,
    {
      onRequest: [
        auth("assets:write", "assets"),
        async (request, reply) => {
          const key = request.headers["idempotency-key"];
          if (typeof key !== "string" || !/^[!-~]{1,160}$/.test(key)) {
            throw new RequestError(
              400,
              "IDEMPOTENCY_KEY_REQUIRED",
              "Send a valid Idempotency-Key.",
            );
          }
          if (Number(request.headers["content-length"]) > maxUpload)
            oversizedUpload();
          if (uploads.size >= concurrentUploads) {
            reply.header("Retry-After", "2");
            throw new RequestError(
              429,
              "UPLOAD_BUSY",
              "Try uploading again in a moment.",
            );
          }
          uploads.add(request);
        },
      ],
      bodyLimit: maxUpload,
    },
    async (request, reply) => {
      const type = request.headers["content-type"]
        ?.split(";", 1)[0]
        .trim()
        .toLowerCase();
      const extension = type ? mediaTypes.get(type) : undefined;
      if (!type || !extension || !(request.body instanceof Readable)) {
        throw new RequestError(
          415,
          "VALIDATION_FAILED",
          "Upload a supported image, audio, or video file.",
        );
      }
      const supplied = request.headers["x-filename"];
      if (
        supplied !== undefined &&
        (typeof supplied !== "string" ||
          supplied.length > 200 ||
          /[\p{Cc}/\\]/u.test(supplied))
      ) {
        throw new RequestError(
          400,
          "VALIDATION_FAILED",
          "Provide a file name without a path.",
        );
      }
      const filename =
        typeof supplied === "string"
          ? supplied.trim() || "asset." + extension
          : "asset." + extension;
      const upload = await stageAssetUpload();
      let asset;
      try {
        const { byteLength, sha256 } = await receiveAsset(
          request.body,
          upload.path,
        );
        const actual = await fileTypeFromFile(upload.path).catch(
          () => undefined,
        );
        if (!byteLength || actual?.mime !== type) {
          throw new RequestError(
            415,
            "VALIDATION_FAILED",
            "The file does not match its media type.",
          );
        }
        asset = await createAsset(
          {
            path: upload.path,
            byteLength,
            filename,
            mediaType: type,
            extension,
            sha256,
          },
          mutationFor(request, { key: true, body: { sha256, filename, type } }),
        );
      } finally {
        await upload.discard();
        if (!request.body.readableEnded) request.body.resume();
      }
      withRevision(reply, asset);
      return reply
        .code(201)
        .header("Location", prefix + "/" + asset.id)
        .send({ asset });
    },
  );
  app.get<{ Params: { id: string } }>(
    prefix + "/:id",
    { onRequest: read, schema: { params: idSchema } },
    async ({ params }, reply) => {
      const asset = await findAsset(params.id);
      if (!asset) return notFound();
      withRevision(reply, asset);
      return { asset };
    },
  );
  app.get<{ Params: { id: string } }>(
    prefix + "/:id/file",
    { onRequest: read, schema: { params: idSchema } },
    async (request, reply) => {
      const file = await adminAssetFile(request.params.id);
      return file ? sendFile(reply, file, request.headers.range) : notFound();
    },
  );
  for (const action of ["publish", "unpublish"] as const) {
    app.post<{ Params: { id: string } }>(
      prefix + "/:id/" + action,
      { onRequest: publish, schema: { params: idSchema } },
      async (request, reply) => {
        const asset = await changeAssetPublication(
          request.params.id,
          action === "publish",
          mutationFor(request, { revision: true, key: true }),
        );
        withRevision(reply, asset);
        return { asset };
      },
    );
  }

  app.get<{ Params: { slug: string; id: string } }>(
    "/v1/internal/posts/:slug/assets/:id",
    {
      onRequest: protectedRead,
      schema: { params: Type.Object({ slug: slugSchema, id: uuid }) },
    },
    async (request, reply) => {
      const file = await protectedPostAsset(
        request.params.slug,
        request.params.id,
        protectedGroup(request),
      );
      return file ? sendFile(reply, file, request.headers.range) : notFound();
    },
  );
}
