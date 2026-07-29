/*
# Add graph_edges table for dependency graph visualization

Stores resolved import relationships as { source, target } file-id pairs
so the frontend can render a node-link graph without re-resolving imports.

1. New Table
- `graph_edges`
  - `id` (uuid, primary key)
  - `repo_id` (uuid, fk -> repos.id ON DELETE CASCADE, not null)
  - `source` (uuid, fk -> files.id ON DELETE CASCADE, not null) — the importing file
  - `target` (uuid, fk -> files.id ON DELETE CASCADE, not null) — the imported file
  - UNIQUE (source, target) — no duplicate edges

2. Indexes
- `graph_edges(repo_id)` for repo-scoped queries.
- `graph_edges(source)` and `graph_edges(target)` for neighbor lookups.

3. Security
- RLS enabled, anon + authenticated full CRUD (single-tenant shared data).
*/

CREATE TABLE IF NOT EXISTS graph_edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  source uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  target uuid NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  UNIQUE (source, target)
);

ALTER TABLE graph_edges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_select_graph_edges" ON graph_edges;
CREATE POLICY "anon_select_graph_edges" ON graph_edges FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_graph_edges" ON graph_edges;
CREATE POLICY "anon_insert_graph_edges" ON graph_edges FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_graph_edges" ON graph_edges;
CREATE POLICY "anon_delete_graph_edges" ON graph_edges FOR DELETE
  TO anon, authenticated USING (true);

CREATE INDEX IF NOT EXISTS graph_edges_repo_id_idx ON graph_edges(repo_id);
CREATE INDEX IF NOT EXISTS graph_edges_source_idx ON graph_edges(source);
CREATE INDEX IF NOT EXISTS graph_edges_target_idx ON graph_edges(target);
