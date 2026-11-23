import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  ApiPost,
  ApiPostVariant,
  PostDraft,
  PostDraftPatch,
} from "@arsvine/contracts";
import { isContentId, markdownAssets } from "./markdown.js";
import { verifyAssetBindings } from "./assets.js";
import {
  type Mutation,
  ContentDataError,
  getContentDb,
  mutate,
  requireRevision,
} from "./db.js";

type PostPublication = {
  draft: PostDraft;
  revision: number;
  publishedAt: string;
  updatedAt: string;
  assetIds: string[];
};

type PostRow = {
  id: string;
  draft: PostDraft;
  publication: PostPublication | null;
  revision: number;
  updated_at: Date;
};

function validate(message: string): never {
  throw new ContentDataError("VALIDATION_FAILED", message);
}

export function normalizeTags(tags: readonly string[] = []) {
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

export function normalizeDate(value: string, label: string) {
  const date = new Date(value);
  const day = value.slice(0, 10);
  const calendar = new Date(day + "T00:00:00.000Z");
  if (
    !Number.isFinite(date.valueOf()) ||
    !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(
      value,
    ) ||
    !Number.isFinite(calendar.valueOf()) ||
    calendar.toISOString().slice(0, 10) !== day
  ) {
    validate(`${label} is invalid.`);
  }
  return date.toISOString();
}

function mergeVariants(
  patch: PostDraftPatch,
  previous: ApiPostVariant[],
  sourceLocale: string,
) {
  const variants = new Map(previous.map((item) => [item.locale, item]));
  const removals = new Set(patch.removeLocales);
  const submitted = new Set<string>();
  for (const locale of removals) variants.delete(locale);

  for (const value of patch.variants ?? []) {
    if (submitted.has(value.locale) || removals.has(value.locale)) {
      validate("Each locale can be edited once per request.");
    }
    submitted.add(value.locale);
    const existing = variants.get(value.locale);
    const title = value.title.trim();
    if (!title) validate("A variant title is required.");
    const bodyMarkdown = value.bodyMarkdown ?? existing?.bodyMarkdown ?? "";
    variants.set(value.locale, {
      locale: value.locale,
      title,
      excerpt: value.excerpt?.trim() ?? existing?.excerpt ?? "",
      originLocale:
        value.originLocale !== undefined
          ? value.originLocale
          : (existing?.originLocale ?? null),
      translationState:
        value.translationState ??
        existing?.translationState ??
        (value.locale === sourceLocale ? "source" : "manual"),
      bodyMarkdown,
    });
  }
  if (variants.size > 16 || !variants.has(sourceLocale)) {
    validate(
      "A post needs a source-language variant and supports up to 16 locales.",
    );
  }
  return [...variants.values()].sort((a, b) =>
    a.locale.localeCompare(b.locale),
  );
}

function draftFields(patch: PostDraftPatch, previous?: PostDraft): PostDraft {
  const slug = (patch.slug ?? previous?.slug)?.trim().toLowerCase();
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return validate("A valid slug is required.");
  }
  const sourceLocale = patch.sourceLocale ?? previous?.sourceLocale;
  if (!sourceLocale) return validate("A source locale is required.");

  const accessMode = patch.accessMode ?? previous?.accessMode ?? "public";
  const requestedGroup =
    patch.accessGroup !== undefined
      ? patch.accessGroup?.trim()
      : previous?.accessGroup;
  const accessGroup = accessMode === "totp" ? (requestedGroup ?? null) : null;
  if (accessMode === "totp" && !accessGroup) {
    return validate("Protected posts require an access group.");
  }
  const date = patch.date
    ? normalizeDate(patch.date, "Post date").slice(0, 10)
    : (previous?.date ?? new Date().toISOString().slice(0, 10));
  return {
    slug,
    sourceLocale,
    accessMode,
    accessGroup,
    date,
    pinned: patch.pinned ?? previous?.pinned ?? false,
    tags: normalizeTags(patch.tags ?? previous?.tags),
    variants: mergeVariants(patch, previous?.variants ?? [], sourceLocale),
  };
}

function assetIds(draft: PostDraft) {
  return [
    ...new Set(
      draft.variants.flatMap((variant) => markdownAssets(variant.bodyMarkdown)),
    ),
  ];
}

function postView(row: PostRow, body = true): ApiPost {
  const { draft, publication } = row;
  return {
    ...draft,
    id: row.id,
    status: publication ? "published" : "draft",
    revision: row.revision,
    publishedRevision: publication?.revision ?? null,
    publishedAt: publication?.publishedAt ?? null,
    updatedAt: row.updated_at.toISOString(),
    variants: body
      ? draft.variants
      : draft.variants.map(({ bodyMarkdown: _bodyMarkdown, ...rest }) => rest),
  };
}

export async function listPosts() {
  const { rows } = await getContentDb().query<PostRow>(`
    SELECT id, revision, updated_at,
      jsonb_set(draft, '{variants}', (
        SELECT jsonb_agg(variant - 'bodyMarkdown')
        FROM jsonb_array_elements(draft->'variants') AS variant
      )) AS draft,
      CASE WHEN publication IS NOT NULL THEN publication - 'draft' END AS publication
    FROM posts
    ORDER BY (draft->>'pinned')::boolean DESC, updated_at DESC, id
  `);
  return rows.map((row) => postView(row, false));
}

export async function findPost(idOrSlug: string) {
  const {
    rows: [row],
  } = await getContentDb().query<PostRow>(
    `SELECT id, draft, publication - 'draft' AS publication, revision, updated_at
     FROM posts WHERE ${isContentId(idOrSlug) ? "id" : "slug"} = $1`,
    [idOrSlug],
  );
  return row ? postView(row) : null;
}

async function lockPost(db: PoolClient, id: string, mutation: Mutation) {
  const {
    rows: [row],
  } = await db.query<PostRow>("SELECT * FROM posts WHERE id = $1 FOR UPDATE", [
    id,
  ]);
  requireRevision(row, mutation);
  return row;
}

export async function createPost(patch: PostDraftPatch, mutation: Mutation) {
  return mutate(mutation, async (db) => {
    const draft = draftFields(patch);
    await verifyAssetBindings(db, assetIds(draft), false);
    const {
      rows: [row],
    } = await db.query<PostRow>(
      `INSERT INTO posts (id, slug, draft, created_by, updated_by)
       VALUES ($1, $2, $3::jsonb, $4, $4) RETURNING *`,
      [randomUUID(), draft.slug, JSON.stringify(draft), mutation.actor],
    );
    return postView(row);
  });
}

export async function updatePost(
  id: string,
  patch: PostDraftPatch,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await lockPost(db, id, mutation);
    const draft = draftFields(patch, row.draft);
    await verifyAssetBindings(db, assetIds(draft), false);
    const {
      rows: [updated],
    } = await db.query<PostRow>(
      `UPDATE posts SET slug = $2, draft = $3::jsonb, revision = revision + 1,
        updated_by = $4, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, draft.slug, JSON.stringify(draft), mutation.actor],
    );
    return postView(updated);
  });
}

export async function changePostPublication(
  id: string,
  publish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await lockPost(db, id, mutation);
    if (!publish && !row.publication) return postView(row);

    const ids = publish ? assetIds(row.draft) : [];
    if (publish)
      await verifyAssetBindings(db, ids, row.draft.accessMode === "public");
    const now = new Date().toISOString();
    const publication: PostPublication | null = publish
      ? {
          draft: row.draft,
          revision: row.revision + 1,
          assetIds: ids,
          publishedAt: row.publication?.publishedAt ?? now,
          updatedAt: now,
        }
      : null;
    const {
      rows: [updated],
    } = await db.query<PostRow>(
      `UPDATE posts SET publication = $2::jsonb, revision = revision + 1,
        updated_by = $3, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, publication && JSON.stringify(publication), mutation.actor],
    );
    return postView(updated);
  });
}

export async function deletePost(
  id: string,
  canPublish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await lockPost(db, id, mutation);
    if (row.publication && !canPublish) {
      throw new ContentDataError(
        "INSUFFICIENT_SCOPE",
        "Deleting a published post requires publication permission.",
      );
    }
    await db.query("DELETE FROM posts WHERE id = $1", [id]);
    return { deleted: id };
  });
}
