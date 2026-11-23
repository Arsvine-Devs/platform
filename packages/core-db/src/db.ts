import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { readEnv } from "@arsvine/env";

let pool: Pool | undefined;

export function getContentDb(): Pool {
  const url = readEnv("CONTENT_DATABASE_URL");
  if (!url) throw new Error("Missing CONTENT_DATABASE_URL");
  pool ??= new Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 3000,
  });
  return pool;
}

export class ContentDataError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "REVISION_CONFLICT"
      | "IDEMPOTENCY_CONFLICT"
      | "RESOURCE_CONFLICT"
      | "INSUFFICIENT_SCOPE"
      | "VALIDATION_FAILED",
    message: string,
  ) {
    super(message);
  }
}

export async function transaction<T>(
  perform: (db: PoolClient) => Promise<T>,
  pool = getContentDb(),
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await perform(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    db.release();
  }
}

export type Mutation = {
  actor: string;
  key?: string;
  fingerprint: string;
  expectedRevision?: number;
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function mutationFingerprint(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export async function mutate<T>(
  mutation: Mutation,
  perform: (db: PoolClient) => Promise<T>,
) {
  return transaction(async (db) => {
    if (!mutation.key) return perform(db);

    const { actor, key, fingerprint } = mutation;
    const created = await db.query(
      `INSERT INTO mutations (actor_id, idempotency_key, fingerprint)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [actor, key, fingerprint],
    );
    if (!created.rowCount) {
      const {
        rows: [previous],
      } = await db.query<{
        fingerprint: string;
        result: T;
      }>(
        "SELECT fingerprint, result FROM mutations WHERE actor_id = $1 AND idempotency_key = $2",
        [actor, key],
      );
      if (previous.fingerprint !== fingerprint) {
        throw new ContentDataError(
          "IDEMPOTENCY_CONFLICT",
          "This idempotency key already belongs to a different request.",
        );
      }
      return previous.result;
    }
    const result = await perform(db);
    await db.query(
      "UPDATE mutations SET result = $3::jsonb WHERE actor_id = $1 AND idempotency_key = $2",
      [actor, key, JSON.stringify(result)],
    );
    return result;
  });
}

export function requireRevision(
  row: { revision: number } | undefined,
  mutation: Mutation,
) {
  if (!row) throw new ContentDataError("NOT_FOUND", "Content was not found.");
  if (row.revision !== mutation.expectedRevision) {
    throw new ContentDataError(
      "REVISION_CONFLICT",
      "Content revision has changed.",
    );
  }
}

export function isPostgresConflict(error: unknown) {
  return (
    !!error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "23505"
  );
}
