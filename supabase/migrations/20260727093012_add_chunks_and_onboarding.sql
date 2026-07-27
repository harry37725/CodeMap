/*
# Add chunks + onboarding_docs tables (pgvector)

1. Extensions
- Enable `vector` (pgvector) for embedding storage and similarity search.

2. New Tables
- `chunks`
  - `id` (uuid, primary key)
  - `repo_id` (uuid, fk -> repos.id ON DELETE CASCADE, not null)
  - `file_id` (uuid, fk -> files.id ON DELETE CASCADE, not null)
  - `chunk_type` (text, not null) — 'function' | 'class' | 'file'
  - `name` (text, nullable) — function/class name, null for file-level chunks
  - `code` (text, not null) — the chunk's source code
  - `start_line` (integer, not null)
  - `end_line` (integer, not null)
  - `embedding` (vector(384), nullable) — 384-dim embedding from all-MiniLM-L6-v2
- `onboarding_docs`
  - `id` (uuid, primary key)
  - `repo_id` (uuid, fk -> repos.id ON DELETE CASCADE, not null, unique — one doc per repo)
  - `content` (text, not null) — markdown onboarding document
  - `created_at` (timestamptz, default now())

3. Indexes
- `chunks(repo_id)` for repo-scoped queries.
- `chunks(file_id)` for file-scoped queries.
- HNSW index on `chunks.embedding` using vector_cosine_ops for fast cosine similarity search.

4. Security
- Enable RLS on both tables.
- Single-tenant (no sign-in): allow anon + authenticated full CRUD on both tables (data is intentionally shared/public).
*/

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  file_id uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  chunk_type text NOT NULL CHECK (chunk_type IN ('function', 'class', 'file')),
  name text,
  code text NOT NULL,
  start_line integer NOT NULL,
  end_line integer NOT NULL,
  embedding vector(384)
);

CREATE TABLE IF NOT EXISTS onboarding_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id)
);

ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding_docs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_select_chunks" ON chunks;
CREATE POLICY "anon_select_chunks" ON chunks FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_chunks" ON chunks;
CREATE POLICY "anon_insert_chunks" ON chunks FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_chunks" ON chunks;
CREATE POLICY "anon_update_chunks" ON chunks FOR UPDATE
  TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_chunks" ON chunks;
CREATE POLICY "anon_delete_chunks" ON chunks FOR DELETE
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_select_onboarding_docs" ON onboarding_docs;
CREATE POLICY "anon_select_onboarding_docs" ON onboarding_docs FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_onboarding_docs" ON onboarding_docs;
CREATE POLICY "anon_insert_onboarding_docs" ON onboarding_docs FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_onboarding_docs" ON onboarding_docs;
CREATE POLICY "anon_update_onboarding_docs" ON onboarding_docs FOR UPDATE
  TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_onboarding_docs" ON onboarding_docs;
CREATE POLICY "anon_delete_onboarding_docs" ON onboarding_docs FOR DELETE
  TO anon, authenticated USING (true);

CREATE INDEX IF NOT EXISTS chunks_repo_id_idx ON chunks(repo_id);
CREATE INDEX IF NOT EXISTS chunks_file_id_idx ON chunks(file_id);

CREATE INDEX IF NOT EXISTS chunks_embedding_idx ON chunks
  USING hnsw (embedding vector_cosine_ops);
