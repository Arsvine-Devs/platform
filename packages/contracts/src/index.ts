export type ApiErrorCode =
  | "AUTH_REQUIRED"
  | "AUTH_INVALID"
  | "AUTH_INVALID_TOKEN"
  | "AUTH_UNAVAILABLE"
  | "CONTROL_API_UNAVAILABLE"
  | "CSRF_INVALID"
  | "INSUFFICIENT_SCOPE"
  | "CORE_DATABASE_UNAVAILABLE"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "NOT_READY"
  | "PRECONDITION_REQUIRED"
  | "PROTECTED_CONTENT"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "IDEMPOTENCY_CONFLICT"
  | "RESOURCE_CONFLICT"
  | "UPLOAD_BUSY"
  | "REVISION_CONFLICT"
  | "VALIDATION_FAILED";

export type ApiError = {
  code: ApiErrorCode;
  message: string;
  requestId?: string;
  details?: Record<string, unknown>;
};

export type ApiErrorEnvelope = { error: ApiError };

export type MeResponse = {
  id: string;
  role: "owner" | "editor" | null;
  scopes: string[];
};

export type ApiPostVariant = {
  locale: string;
  title: string;
  excerpt: string;
  bodyMarkdown: string;
  originLocale: string | null;
  translationState: string;
};

export type PostDraft = {
  slug: string;
  sourceLocale: string;
  pinned: boolean;
  accessMode: "public" | "totp";
  accessGroup: string | null;
  date: string;
  tags: string[];
  variants: ApiPostVariant[];
};

export type PostDraftPatch = Partial<Omit<PostDraft, "variants">> & {
  variants?: (Pick<ApiPostVariant, "locale" | "title"> &
    Partial<Omit<ApiPostVariant, "locale" | "title">>)[];
  removeLocales?: string[];
};

export type ApiPost = Omit<PostDraft, "variants"> & {
  id: string;
  status: "draft" | "published";
  publishedAt: string | null;
  publishedRevision: number | null;
  revision: number;
  updatedAt: string;
  variants: (Omit<ApiPostVariant, "bodyMarkdown"> & {
    bodyMarkdown?: string;
  })[];
};

export type TweetLocale = "zh-CN" | "zh-TW" | "en" | "ja" | "other";

export type ApiTweet = {
  id: string;
  source: string;
  externalId: string | null;
  createdAt: string;
  updatedAt: string;
  content: string;
  lang?: TweetLocale;
  tags?: string[];
  visibility?: "public" | "private" | "hidden";
  pinned?: boolean;
  translations?: Record<string, unknown>;
  origin?: Record<string, unknown>;
  revision: number;
  publishedRevision: number | null;
};

export type TweetDraftPatch = {
  content?: string;
  locale?: TweetLocale;
  tags?: string[];
  visibility?: "public" | "private" | "hidden";
  pinned?: boolean;
  publishedAt?: string;
  source?: "manual" | "x";
  externalId?: string;
  origin?: Record<string, unknown>;
};

export type ContentAsset = {
  id: string;
  filename: string;
  mediaType: string;
  size: number;
  sha256: string;
  visibility: "private" | "publishing" | "public" | "withdrawing";
  revision: number;
  createdAt: string;
  url?: string;
};

export type PublishedAssetReference = { url: string } | { private: true };

export type MusicTrackDraft = {
  id: string;
  title: string;
  artist: string;
  audioAssetId: string;
  artworkAssetId?: string;
};

export type ApiMusicCollection = {
  id: "ripple";
  tracks: MusicTrackDraft[];
  revision: number;
  publishedRevision: number | null;
  updatedAt: string;
};

export type PublishedMusicTrack = Omit<
  MusicTrackDraft,
  "audioAssetId" | "artworkAssetId"
> & {
  url: string;
  artworkUrl?: string;
};

export const API_VERSION = "v1" as const;
