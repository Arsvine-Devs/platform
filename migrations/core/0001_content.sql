CREATE TABLE IF NOT EXISTS posts (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  draft jsonb NOT NULL,
  publication jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS posts_publication_slug
  ON posts ((publication->'draft'->>'slug')) WHERE publication IS NOT NULL;

CREATE TABLE IF NOT EXISTS tweets (
  id uuid PRIMARY KEY,
  draft jsonb NOT NULL,
  publication jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by text NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS tweets_external_id
  ON tweets ((draft->>'externalId')) WHERE draft->>'externalId' IS NOT NULL;

CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY,
  filename text NOT NULL,
  media_type text NOT NULL,
  extension text NOT NULL,
  byte_length integer NOT NULL CHECK (byte_length > 0),
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'publishing', 'public', 'withdrawing')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mutations (
  actor_id text NOT NULL,
  idempotency_key text NOT NULL,
  fingerprint text NOT NULL,
  result jsonb,
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS music_collections (
  id text PRIMARY KEY CHECK (id = 'ripple'),
  draft jsonb NOT NULL DEFAULT '[]'::jsonb,
  publication jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO music_collections (id) VALUES ('ripple') ON CONFLICT DO NOTHING;
