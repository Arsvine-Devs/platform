import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { ApiTweet, TweetDraftPatch } from "@arsvine/contracts";
import {
  ContentDataError,
  getContentDb,
  mutate,
  requireRevision,
  type Mutation,
} from "./db.js";
import { normalizeDate, normalizeTags } from "./posts.js";

type TweetDraft = {
  content: string;
  source: "manual" | "x";
  externalId: string | null;
  createdAt: string;
  lang?: ApiTweet["lang"];
  tags: string[];
  pinned: boolean;
  visibility: "public" | "private" | "hidden";
  origin?: Record<string, unknown>;
};

type TweetPublication = {
  draft: TweetDraft;
  revision: number;
  updatedAt: string;
};

type TweetRow = {
  id: string;
  draft: TweetDraft;
  publication: TweetPublication | null;
  revision: number;
  updated_at: Date;
};

function validate(message: string): never {
  throw new ContentDataError("VALIDATION_FAILED", message);
}

function checkPublish(canPublish: boolean) {
  if (!canPublish) {
    throw new ContentDataError(
      "INSUFFICIENT_SCOPE",
      "Changing the published tweet requires publication permission.",
    );
  }
}

function draftFields(
  patch: TweetDraftPatch,
  previous?: TweetDraft,
): TweetDraft {
  const content = patch.content?.trim() ?? previous?.content;
  if (!content) return validate("Tweet content is required.");
  const externalId = patch.externalId?.trim() || previous?.externalId || null;
  const source = patch.source ?? previous?.source ?? "manual";
  const origin = patch.origin ?? previous?.origin;
  if (origin?.canonicalUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(String(origin.canonicalUrl));
    } catch {
      return validate("Tweet source URL is invalid.");
    }
    if (
      url.protocol !== "https:" ||
      !["x.com", "twitter.com", "www.x.com", "www.twitter.com"].includes(
        url.hostname,
      )
    ) {
      return validate("Tweet source URL is invalid.");
    }
  }
  return {
    content,
    source,
    externalId,
    createdAt: patch.publishedAt
      ? normalizeDate(patch.publishedAt, "Tweet date")
      : (previous?.createdAt ?? new Date().toISOString()),
    lang: patch.locale ?? previous?.lang,
    tags: normalizeTags(patch.tags ?? previous?.tags),
    pinned: patch.pinned ?? previous?.pinned ?? false,
    visibility: patch.visibility ?? previous?.visibility ?? "private",
    ...(origin ? { origin } : {}),
  };
}

function tweetView(row: TweetRow): ApiTweet {
  return {
    ...row.draft,
    id: row.id,
    updatedAt: row.updated_at.toISOString(),
    revision: row.revision,
    publishedRevision: row.publication?.revision ?? null,
  };
}

export async function listTweets() {
  const { rows } = await getContentDb().query<TweetRow>(
    "SELECT * FROM tweets ORDER BY (draft->>'createdAt') DESC, id",
  );
  return rows.map(tweetView);
}

export async function findTweet(id: string) {
  const {
    rows: [row],
  } = await getContentDb().query<TweetRow>(
    "SELECT * FROM tweets WHERE id = $1",
    [id],
  );
  return row ? tweetView(row) : null;
}

async function lockTweet(db: PoolClient, id: string, mutation: Mutation) {
  const {
    rows: [row],
  } = await db.query<TweetRow>(
    "SELECT * FROM tweets WHERE id = $1 FOR UPDATE",
    [id],
  );
  requireRevision(row, mutation);
  return row;
}

function publishedTweet(draft: TweetDraft, revision: number): TweetPublication {
  return { draft, revision, updatedAt: new Date().toISOString() };
}

export async function createTweet(
  patch: TweetDraftPatch,
  canPublish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const draft = draftFields(patch);
    const publication =
      draft.visibility === "public" ? publishedTweet(draft, 1) : null;
    if (publication) checkPublish(canPublish);

    const {
      rows: [row],
    } = await db.query<TweetRow>(
      `INSERT INTO tweets (id, draft, publication, created_by, updated_by)
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $4) RETURNING *`,
      [
        randomUUID(),
        JSON.stringify(draft),
        publication && JSON.stringify(publication),
        mutation.actor,
      ],
    );
    return tweetView(row);
  });
}

export async function updateTweet(
  id: string,
  patch: TweetDraftPatch,
  canPublish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await lockTweet(db, id, mutation);
    const draft = draftFields(patch, row.draft);
    let publication = row.publication;
    if (patch.visibility !== undefined) {
      if (row.publication || patch.visibility === "public")
        checkPublish(canPublish);
      publication =
        patch.visibility === "public"
          ? publishedTweet(draft, row.revision + 1)
          : null;
    }
    const {
      rows: [updated],
    } = await db.query<TweetRow>(
      `UPDATE tweets SET draft = $2::jsonb, publication = $3::jsonb,
       revision = revision + 1, updated_by = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        JSON.stringify(draft),
        publication && JSON.stringify(publication),
        mutation.actor,
      ],
    );
    return tweetView(updated);
  });
}

export async function deleteTweet(
  id: string,
  canPublish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await lockTweet(db, id, mutation);
    if (row.publication) checkPublish(canPublish);
    await db.query("DELETE FROM tweets WHERE id = $1", [id]);
    return { deleted: id };
  });
}

const tweetMonth =
  "to_char(((publication->'draft'->>'createdAt')::timestamptz) AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM')";

export async function publishedTweetMonths() {
  const { rows } = await getContentDb().query<{
    month: string;
    count: number;
    updatedAt: string;
  }>(`
    SELECT ${tweetMonth} AS month, count(*)::int AS count,
      max(publication->>'updatedAt') AS "updatedAt"
    FROM tweets WHERE publication IS NOT NULL GROUP BY month ORDER BY month DESC
  `);
  return rows;
}

export async function publishedTweets(month: string) {
  const { rows } = await getContentDb().query<{
    id: string;
    publication: TweetPublication;
  }>(
    `SELECT id, publication FROM tweets WHERE publication IS NOT NULL AND ${tweetMonth} = $1
     ORDER BY (publication->'draft'->>'pinned')::boolean DESC, publication->'draft'->>'createdAt' DESC, id`,
    [month],
  );
  return rows.map(({ id, publication: { draft, updatedAt } }) => ({
    id,
    createdAt: draft.createdAt,
    updatedAt,
    content: draft.content,
    tags: draft.tags,
    pinned: draft.pinned,
    ...(draft.lang ? { lang: draft.lang } : {}),
    ...(draft.origin ? { origin: draft.origin } : {}),
    translations: {},
  }));
}
