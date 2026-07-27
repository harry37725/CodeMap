/*
# Create CodeMap schema (repos + files)

1. New Tables
- `repos`
  - `id` (uuid, primary key)
  - `github_url` (text, not null) — the full GitHub repo URL submitted by the user
  - `status` (text, not null, default 'pending') — one of pending/processing/complete/failed
  - `created_at` (timestamptz, default now())
- `files`
  - `id` (uuid, primary key)
  - `repo_id` (uuid, fk -> repos.id ON DELETE CASCADE, not null)
  - `filepath` (text, not null) — repo-relative path of the source file
  - `imports` (jsonb, not null default '[]') — array of raw import strings extracted from the file
  - `centrality_score` (double precision, default 0) — PageRank score
  - `in_degree` (integer, not null default 0) — number of files that depend on this file
  - `out_degree` (integer, not null default 0) — number of files this file depends on

2. Security
- Enable RLS on both tables.
- Single-tenant app (no sign-in): allow anon + authenticated full CRUD on both tables,
  because the data is intentionally shared/public across all visitors.

3. Indexes
- `files(repo_id)` for fast lookups of a repo's files.
- `repos(status)` and `repos(created_at)` for history listing.
*/

CREATE TABLE IF NOT EXISTS repos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  github_url text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  filepath text NOT NULL,
  imports jsonb NOT NULL DEFAULT '[]'::jsonb,
  centrality_score double precision NOT NULL DEFAULT 0,
  in_degree integer NOT NULL DEFAULT 0,
  out_degree integer NOT NULL DEFAULT 0
);

ALTER TABLE repos ENABLE ROW LEVEL SECURITY;
ALTER TABLE files ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_select_repos" ON repos;
CREATE POLICY "anon_select_repos" ON repos FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_repos" ON repos;
CREATE POLICY "anon_insert_repos" ON repos FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_repos" ON repos;
CREATE POLICY "anon_update_repos" ON repos FOR UPDATE
  TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_repos" ON repos;
CREATE POLICY "anon_delete_repos" ON repos FOR DELETE
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_select_files" ON files;
CREATE POLICY "anon_select_files" ON files FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_files" ON files;
CREATE POLICY "anon_insert_files" ON files FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_files" ON files;
CREATE POLICY "anon_update_files" ON files FOR UPDATE
  TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_files" ON files;
CREATE POLICY "anon_delete_files" ON files FOR DELETE
  TO anon, authenticated USING (true);

CREATE INDEX IF NOT EXISTS files_repo_id_idx ON files(repo_id);
CREATE INDEX IF NOT EXISTS repos_status_idx ON repos(status);
CREATE INDEX IF NOT EXISTS repos_created_at_idx ON repos(created_at DESC);
