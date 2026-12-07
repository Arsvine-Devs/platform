import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  access,
  copyFile,
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { PoolClient } from "pg";
import type { ContentAsset } from "@arsvine/contracts";
import { readEnv } from "@arsvine/env";
import {
  ContentDataError,
  getContentDb,
  mutate,
  requireRevision,
  transaction,
  type Mutation,
} from "./db.js";

type AssetVisibility = ContentAsset["visibility"];
type AssetRow = {
  id: string;
  filename: string;
  media_type: string;
  extension: string;
  byte_length: number;
  sha256: string;
  visibility: AssetVisibility;
  revision: number;
  created_at: Date | string;
};

export async function verifyAssetBindings(
  db: PoolClient,
  ids: readonly string[],
  publicRequired: boolean,
) {
  type Binding = Pick<
    AssetRow,
    "id" | "extension" | "media_type" | "visibility"
  >;
  if (!ids.length) return new Map<string, Binding>();
  const { rows } = await db.query<Binding>(
    `SELECT id, extension, media_type, visibility FROM assets
      WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`,
    [ids],
  );
  if (rows.length !== ids.length) {
    throw new ContentDataError(
      "VALIDATION_FAILED",
      "A referenced asset was not found.",
    );
  }
  if (
    rows.some(
      (row) =>
        row.visibility === "publishing" || row.visibility === "withdrawing",
    )
  ) {
    throw new ContentDataError(
      "RESOURCE_CONFLICT",
      "A referenced asset is changing visibility.",
    );
  }
  if (publicRequired && rows.some((row) => row.visibility !== "public")) {
    throw new ContentDataError(
      "VALIDATION_FAILED",
      "Publish the referenced assets before publishing this public content.",
    );
  }
  return new Map(rows.map((row) => [row.id, row]));
}

export type AssetUpload = {
  path: string;
  byteLength: number;
  filename: string;
  mediaType: string;
  extension: string;
  sha256: string;
};

function directories() {
  const privateRoot = readEnv("CONTENT_ASSET_ROOT");
  const publicRoot = readEnv("CONTENT_PUBLIC_ASSET_ROOT");
  if (
    !privateRoot ||
    !publicRoot ||
    !isAbsolute(privateRoot) ||
    !isAbsolute(publicRoot)
  ) {
    throw new Error("Content asset roots must be absolute.");
  }
  const storage = resolve(privateRoot);
  const exposed = resolve(publicRoot);
  if (
    storage === exposed ||
    exposed.startsWith(storage + sep) ||
    storage.startsWith(exposed + sep)
  ) {
    throw new Error("Content asset roots must be distinct.");
  }
  return { storage, exposed };
}

export function assetUrl(row: Pick<AssetRow, "id" | "extension">) {
  const configured = readEnv("CONTENT_MEDIA_ORIGIN");
  const origin = configured ? new URL(configured) : null;
  if (
    !origin ||
    origin.protocol !== "https:" ||
    (configured !== origin.origin && configured !== origin.origin + "/")
  ) {
    throw new Error("Content media origin must be an HTTPS origin.");
  }
  return new URL(`/media/content/${row.id}.${row.extension}`, origin).href;
}

function assetView(row: AssetRow, visibility = row.visibility): ContentAsset {
  return {
    id: row.id,
    filename: row.filename,
    mediaType: row.media_type,
    size: row.byte_length,
    sha256: row.sha256,
    visibility,
    revision: row.revision,
    createdAt: new Date(row.created_at).toISOString(),
    ...(visibility === "public" ? { url: assetUrl(row) } : {}),
  };
}

function errno(error: unknown, code: string) {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === code
  );
}

function fileName(row: Pick<AssetRow, "id" | "extension">) {
  return row.id + "." + row.extension;
}

async function removeFile(path: string) {
  await unlink(path).catch((error: unknown) => {
    if (!errno(error, "ENOENT")) throw error;
  });
}

export async function stageAssetUpload() {
  const { storage } = directories();
  const directory = await mkdtemp(join(storage, ".upload-"));
  const path = join(directory, "bytes");
  return {
    path,
    async discard() {
      await removeFile(path);
      await rmdir(directory);
    },
  };
}

async function syncPath(path: string) {
  // Windows can flush a regular file only through a writable handle.
  const handle = await open(path, process.platform === "win32" ? "r+" : "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function fileSha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function materialize(
  row: AssetRow,
  storage: string,
  destination: string,
) {
  // Copy across the service's storage mounts before linking within the public mount.
  const stage = join(dirname(destination), ".publishing");
  // The public directory supplies the media group through its inherited setgid bit.
  await mkdir(stage, { mode: 0o700, recursive: true });
  const temporary = join(stage, randomUUID());
  try {
    await copyFile(join(storage, row.id), temporary);
    await chmod(temporary, 0o640);
    await syncPath(temporary);
    await link(temporary, destination);
  } catch (error) {
    if (!errno(error, "EEXIST")) throw error;
    const info = await lstat(destination);
    if (
      !info.isFile() ||
      info.size !== row.byte_length ||
      (await fileSha256(destination)) !== row.sha256
    ) {
      throw new Error("The asset destination contains unexpected bytes.");
    }
  } finally {
    await removeFile(temporary);
  }
}

export async function createAsset(upload: AssetUpload, mutation: Mutation) {
  const row = await mutate(mutation, async (db) => {
    const { storage } = directories();
    const id = randomUUID();
    // The private file is placed before commit. An interrupted upload can leave
    // an unreferenced private file, which has no read or publication route.
    await syncPath(upload.path);
    await link(upload.path, join(storage, id));
    if (process.platform !== "win32") await syncPath(storage);
    const {
      rows: [asset],
    } = await db.query<AssetRow>(
      `INSERT INTO assets
        (id, filename, media_type, extension, byte_length, sha256, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        id,
        upload.filename,
        upload.mediaType,
        upload.extension,
        upload.byteLength,
        upload.sha256,
        mutation.actor,
      ],
    );
    return asset;
  });
  return assetView(row);
}

export async function listAssets() {
  const { rows } = await getContentDb().query<AssetRow>(
    "SELECT * FROM assets ORDER BY created_at DESC, id",
  );
  return rows.map((row) => assetView(row));
}

async function findAssetRow(id: string, database = getContentDb()) {
  const {
    rows: [row],
  } = await database.query<AssetRow>("SELECT * FROM assets WHERE id = $1", [
    id,
  ]);
  return row;
}

export async function findAsset(id: string) {
  const row = await findAssetRow(id);
  return row ? assetView(row) : null;
}

async function lockAsset(db: PoolClient, id: string) {
  const {
    rows: [row],
  } = await db.query<AssetRow>(
    "SELECT * FROM assets WHERE id = $1 FOR UPDATE",
    [id],
  );
  return row;
}

async function finishAssetPublication(
  desired: AssetRow,
  pending: AssetVisibility,
  visibility: AssetVisibility,
) {
  await transaction(async (db) => {
    const current = await lockAsset(db, desired.id);
    if (
      !current ||
      current.revision !== desired.revision ||
      current.visibility !== pending
    )
      return;

    const { storage, exposed } = directories();
    const path = join(exposed, fileName(current));
    if (visibility === "public") {
      await materialize(current, storage, path);
    } else {
      await removeFile(path);
    }
    if (process.platform !== "win32") await syncPath(exposed);
    await db.query("UPDATE assets SET visibility = $2 WHERE id = $1", [
      current.id,
      visibility,
    ]);
  });
}

export async function changeAssetPublication(
  id: string,
  publish: boolean,
  mutation: Mutation,
) {
  // Persist the authorization and retry key before changing the public filesystem.
  const visibility = publish ? "public" : "private";
  const pending = publish ? "publishing" : "withdrawing";
  const asset = await mutate(mutation, async (db) => {
    const row = await lockAsset(db, id);
    requireRevision(row, mutation);
    if (row.visibility === visibility || row.visibility === pending) return row;
    if (row.visibility === "publishing" || row.visibility === "withdrawing") {
      throw new ContentDataError(
        "RESOURCE_CONFLICT",
        "Finish the asset's current visibility change first.",
      );
    }
    if (!publish) {
      const referenced = await db.query(
        `SELECT 1 WHERE EXISTS (
          SELECT 1 FROM posts WHERE publication->'draft'->>'accessMode' = 'public'
            AND (publication->'assetIds') ? $1
        )`,
        [id],
      );
      if (referenced.rowCount) {
        throw new ContentDataError(
          "RESOURCE_CONFLICT",
          "Published content uses this asset.",
        );
      }
    }
    if (publish) assetUrl(row);
    const {
      rows: [updated],
    } = await db.query<AssetRow>(
      `UPDATE assets SET visibility = $2, revision = revision + 1
       WHERE id = $1 RETURNING *`,
      [id, pending],
    );
    return updated;
  });

  if (asset.visibility === pending)
    await finishAssetPublication(asset, pending, visibility);
  return assetView(asset, visibility);
}

async function fileInfo(row: AssetRow) {
  const path = join(directories().storage, row.id);
  const info = await lstat(path);
  if (!info.isFile() || info.size !== row.byte_length) {
    throw new Error("The private asset file is unavailable.");
  }
  return {
    path,
    type: row.media_type,
    size: row.byte_length,
    extension: row.extension,
  };
}

export async function adminAssetFile(id: string) {
  const asset = await findAssetRow(id);
  return asset ? fileInfo(asset) : null;
}

export async function protectedPostAsset(
  slug: string,
  id: string,
  group: string,
) {
  const {
    rows: [asset],
  } = await getContentDb().query<AssetRow>(
    `SELECT assets.* FROM assets WHERE assets.id = $2::uuid AND EXISTS (
      SELECT 1 FROM posts WHERE publication->'draft'->>'slug' = $1
        AND publication->'draft'->>'accessMode' = 'totp'
        AND publication->'draft'->>'accessGroup' = $3
        AND (publication->'assetIds') ? $2::text
    )`,
    [slug, id, group],
  );
  return asset ? fileInfo(asset) : null;
}

export async function checkAssetStorage() {
  const { storage, exposed } = directories();
  const [privateDir, publicDir] = await Promise.all([
    stat(storage),
    stat(exposed),
  ]);
  if (!privateDir.isDirectory() || !publicDir.isDirectory()) {
    throw new Error("Content asset roots must be directories.");
  }
  await Promise.all(
    [storage, exposed].map((root) =>
      access(root, constants.W_OK | constants.X_OK),
    ),
  );
}
