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
  date: string;
  updatedAt: string;
  tags: string[];
  variant: ApiPostVariant;
  assets: { id: string; extension: string; visibility: string }[];
};

export const publishedContent = {
  async ready() {
    await getContentDb().query(`
      SELECT (SELECT id FROM posts LIMIT 1), (SELECT id FROM tweets LIMIT 1),
        (SELECT id FROM assets LIMIT 1), (SELECT actor_id FROM mutations LIMIT 1)
    `);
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
    } = await getContentDb().query<{
      accessMode: PostDraft["accessMode"];
      selected: VariantRow | null;
    }>(
      `
      SELECT publication->'draft'->>'accessMode' AS "accessMode",
        row_to_json(chosen) AS selected
      FROM posts
      LEFT JOIN LATERAL (
        SELECT publication->'draft'->>'date' AS date,
          publication->>'updatedAt' AS "updatedAt",
          publication->'draft'->'tags' AS tags,
          variant,
          coalesce((
            SELECT jsonb_agg(jsonb_build_object(
              'id', assets.id, 'extension', assets.extension, 'visibility', assets.visibility
            ))
            FROM assets WHERE id = ANY(ARRAY(
              SELECT jsonb_array_elements_text(publication->'assetIds')::uuid
            ))
          ), '[]'::jsonb) AS assets
        FROM jsonb_array_elements(publication->'draft'->'variants') AS variant
        WHERE variant->>'locale' = $2
          AND publication->'draft'->>'accessMode' = $3
          AND (publication->'draft'->>'accessGroup') IS NOT DISTINCT FROM $4
      ) AS chosen ON true
      WHERE publication IS NOT NULL AND publication->'draft'->>'slug' = $1
    `,
      [slug, locale, mode, group],
    );
    if (!row) return null;
    if (mode === "public" && row.accessMode === "totp") return "protected";
    const { selected } = row;
    if (!selected) return null;

    const assets: Record<string, PublishedAssetReference> = {};
    if (selected.assets.length) {
      const available = new Map(
        selected.assets.map((asset) => [asset.id, asset]),
      );
      for (const id of markdownAssets(selected.variant.bodyMarkdown)) {
        const asset = available.get(id);
        if (asset?.visibility === "public")
          assets[id] = { url: assetUrl(asset) };
        else if (asset && mode === "totp") assets[id] = { private: true };
      }
    }
    const { title, excerpt, bodyMarkdown, originLocale } = selected.variant;

    return {
      slug,
      locale,
      title,
      excerpt,
      bodyMarkdown,
      ...(originLocale ? { originLocale } : {}),
      date: selected.date,
      updatedAt: selected.updatedAt,
      access: { mode, ...(group ? { group } : {}) },
      tags: selected.tags,
      assets,
    };
  },

  tweetMonths: publishedTweetMonths,
  tweets: publishedTweets,
};
