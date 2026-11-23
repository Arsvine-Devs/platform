import type { PoolClient } from "pg";
import type {
  ApiMusicCollection,
  MusicTrackDraft,
  PublishedMusicTrack,
} from "@arsvine/contracts";
import { assetUrl, verifyAssetBindings } from "./assets.js";
import {
  ContentDataError,
  getContentDb,
  mutate,
  requireRevision,
  type Mutation,
} from "./db.js";

type TrackFile = { id: string; extension: string };

type MusicPublication = {
  tracks: (Omit<MusicTrackDraft, "audioAssetId" | "artworkAssetId"> & {
    audio: TrackFile;
    artwork?: TrackFile;
  })[];
  revision: number;
  assetIds: string[];
};

type CollectionRow = {
  id: "ripple";
  draft: MusicTrackDraft[];
  publication: MusicPublication | null;
  revision: number;
  updated_at: Date;
};

function collectionView(row: CollectionRow): ApiMusicCollection {
  return {
    id: row.id,
    tracks: row.draft,
    revision: row.revision,
    publishedRevision: row.publication?.revision ?? null,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function findCollection(
  db: PoolClient | ReturnType<typeof getContentDb>,
  lock = false,
) {
  const {
    rows: [row],
  } = await db.query<CollectionRow>(
    "SELECT * FROM music_collections WHERE id = 'ripple'" +
      (lock ? " FOR UPDATE" : ""),
  );
  return row;
}

export async function getRippleMusicDraft() {
  return collectionView(await findCollection(getContentDb()));
}

function normalizeTracks(tracks: MusicTrackDraft[]) {
  const ids = new Set<string>();
  return tracks.map((track) => {
    const title = track.title.trim();
    const artist = track.artist.trim();
    if (!title || !artist || ids.has(track.id)) {
      throw new ContentDataError(
        "VALIDATION_FAILED",
        "Tracks require distinct IDs, titles and artists.",
      );
    }
    ids.add(track.id);
    return {
      id: track.id,
      title,
      artist,
      audioAssetId: track.audioAssetId.toLowerCase(),
      ...(track.artworkAssetId
        ? { artworkAssetId: track.artworkAssetId.toLowerCase() }
        : {}),
    };
  });
}

async function resolveTracks(
  db: PoolClient,
  tracks: MusicTrackDraft[],
  publicRequired: boolean,
) {
  const ids = [
    ...new Set(
      tracks.flatMap(({ audioAssetId, artworkAssetId }) =>
        artworkAssetId ? [audioAssetId, artworkAssetId] : [audioAssetId],
      ),
    ),
  ];
  const assets = await verifyAssetBindings(db, ids, publicRequired);
  function file(id: string, mimePrefix: string): TrackFile {
    const asset = assets.get(id);
    if (!asset?.media_type.startsWith(mimePrefix)) {
      throw new ContentDataError(
        "VALIDATION_FAILED",
        "A track requires an audio file and optional artwork image.",
      );
    }
    return { id: asset.id, extension: asset.extension };
  }

  return {
    assetIds: ids,
    tracks: tracks.map(({ audioAssetId, artworkAssetId, ...track }) => ({
      ...track,
      audio: file(audioAssetId, "audio/"),
      ...(artworkAssetId ? { artwork: file(artworkAssetId, "image/") } : {}),
    })),
  };
}

export async function updateRippleMusic(
  tracks: MusicTrackDraft[],
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await findCollection(db, true);
    requireRevision(row, mutation);
    const draft = normalizeTracks(tracks);
    await resolveTracks(db, draft, false);
    const {
      rows: [updated],
    } = await db.query<CollectionRow>(
      `UPDATE music_collections SET draft = $1::jsonb, revision = revision + 1,
        updated_by = $2, updated_at = now() WHERE id = 'ripple' RETURNING *`,
      [JSON.stringify(draft), mutation.actor],
    );
    return collectionView(updated);
  });
}

export async function changeRippleMusicPublication(
  publish: boolean,
  mutation: Mutation,
) {
  return mutate(mutation, async (db) => {
    const row = await findCollection(db, true);
    requireRevision(row, mutation);
    if (!publish && !row.publication) return collectionView(row);

    const publication: MusicPublication | null = publish
      ? {
          ...(await resolveTracks(db, row.draft, true)),
          revision: row.revision + 1,
        }
      : null;
    const {
      rows: [updated],
    } = await db.query<CollectionRow>(
      `UPDATE music_collections SET publication = $1::jsonb, revision = revision + 1,
       updated_by = $2, updated_at = now() WHERE id = 'ripple' RETURNING *`,
      [publication && JSON.stringify(publication), mutation.actor],
    );
    return collectionView(updated);
  });
}

export async function listPublicRippleMusic(): Promise<PublishedMusicTrack[]> {
  const row = await findCollection(getContentDb());
  return (
    row.publication?.tracks.map(({ audio, artwork, ...track }) => ({
      ...track,
      url: assetUrl(audio),
      ...(artwork ? { artworkUrl: assetUrl(artwork) } : {}),
    })) ?? []
  );
}
