import type {
  ApiPostVariant,
  PostDraft,
  PublishedAssetReference,
} from "@arsvine/contracts";
import { assetUrl } from "./assets.js";
import { getContentDb } from "./db.js";
import { markdownAssets } from "./markdown.js";
import { publishedTweetMonths, publishedTweets } from "./tweets.js";

type PostIndexRow = Omit<PostDraft, "variants"> & {
  updatedAt: string;
  variants: Pick<
    ApiPostVariant,
    "locale" | "title" | "excerpt" | "originLocale"
  >[];
};

function postMetadata(row: PostIndexRow) {
  const protectedPost = row.accessMode === "totp";
  return {
    slug: row.slug,
    date: row.date,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    access: {
      mode: row.accessMode,
      ...(protectedPost && row.accessGroup ? { group: row.accessGroup } : {}),
    },
    tags: protectedPost ? [] : row.tags,
    availableLocales: row.variants.map(({ locale }) => locale),
    ...(!protectedPost
      ? {
          variants: Object.fromEntries(
            row.variants.map(({ locale, title, excerpt, originLocale }) => [
              locale,
              { title, excerpt, ...(originLocale ? { originLocale } : {}) },
            ]),
          ),
        }
      : {}),
  };
}

const indexQuery = `
  SELECT publication->'draft'->>'slug' AS slug,
    publication->'draft'->>'date' AS date,
    (publication->'draft'->>'pinned')::boolean AS pinned,
    publication->'draft'->>'accessMode' AS "accessMode",
    publication->'draft'->>'accessGroup' AS "accessGroup",
    publication->>'updatedAt' AS "updatedAt",
    publication->'draft'->'tags' AS tags,
    (SELECT jsonb_agg(
      CASE WHEN publication->'draft'->>'accessMode' = 'totp'
        THEN jsonb_build_object('locale', variant->>'locale')
        ELSE variant - 'bodyMarkdown' END
      ORDER BY variant->>'locale'
    ) FROM jsonb_array_elements(publication->'draft'->'variants') AS variant) AS variants
  FROM posts WHERE publication IS NOT NULL
`;

type VariantRow = {
  slug: string;
  date: string;
  updatedAt: string;
  accessMode: PostDraft["accessMode"];
  accessGroup: string | null;
  tags: string[];
  variant: ApiPostVariant;
  assets: { id: string; extension: string; visibility: string }[];
};

export const publishedContent = {
  async ready() {
    const {
      rows: [state],
    } = await getContentDb().query<{ music: string | null }>(`
      SELECT (SELECT id FROM posts LIMIT 1), (SELECT id FROM tweets LIMIT 1),
        (SELECT id FROM assets LIMIT 1), (SELECT actor_id FROM mutations LIMIT 1),
        (SELECT id FROM music_collections WHERE id = 'ripple') AS music
    `);
    if (!state.music)
      throw new Error("The Ripple music collection is unavailable.");
  },

  async posts() {
    const { rows } = await getContentDb().query<PostIndexRow>(
      indexQuery + " ORDER BY pinned DESC, date DESC, slug",
    );
    return rows.map(postMetadata);
  },

  async post(slug: string) {
    const {
      rows: [row],
    } = await getContentDb().query<PostIndexRow>(
      indexQuery + " AND publication->'draft'->>'slug' = $1",
      [slug],
    );
    return row ? postMetadata(row) : null;
  },

  async variant(
    slug: string,
    locale: string,
    mode: PostDraft["accessMode"],
    group: string | null = null,
  ) {
    const {
      rows: [row],
    } = await getContentDb().query<VariantRow>(
      `
      SELECT $1::text AS slug, publication->'draft'->>'date' AS date,
        publication->>'updatedAt' AS "updatedAt",
        publication->'draft'->>'accessMode' AS "accessMode",
        publication->'draft'->>'accessGroup' AS "accessGroup",
        publication->'draft'->'tags' AS tags,
        variant,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', assets.id, 'extension', assets.extension, 'visibility', assets.visibility
        )) FROM assets WHERE (publication->'assetIds') ? assets.id::text), '[]'::jsonb) AS assets
      FROM posts
      CROSS JOIN LATERAL jsonb_array_elements(publication->'draft'->'variants') AS variant
      WHERE publication->'draft'->>'slug' = $1
        AND variant->>'locale' = $2
        AND publication->'draft'->>'accessMode' = $3
        AND (publication->'draft'->>'accessGroup') IS NOT DISTINCT FROM $4
    `,
      [slug, locale, mode, group],
    );
    if (!row) return null;

    const assets: Record<string, PublishedAssetReference> = {};
    const available = new Map(row.assets.map((asset) => [asset.id, asset]));
    for (const id of markdownAssets(row.variant.bodyMarkdown)) {
      const asset = available.get(id);
      if (asset?.visibility === "public") assets[id] = { url: assetUrl(asset) };
      else if (asset && mode === "totp") assets[id] = { private: true };
    }
    const { title, excerpt, bodyMarkdown, originLocale } = row.variant;

    return {
      slug,
      locale,
      title,
      excerpt,
      bodyMarkdown,
      ...(originLocale ? { originLocale } : {}),
      date: row.date,
      updatedAt: row.updatedAt,
      access: { mode, ...(group ? { group } : {}) },
      tags: row.tags,
      assets,
    };
  },

  tweetMonths: publishedTweetMonths,
  tweets: publishedTweets,
};
