/*
# Create issue_solver_sessions table

1. New Tables
- `issue_solver_sessions`
  - `id` (uuid, primary key)
  - `repo_id` (uuid, fk -> repos.id ON DELETE CASCADE, not null)
  - `github_url` (text, not null) — the repo URL being analyzed
  - `issue_number` (integer, nullable) — GitHub issue number if provided
  - `issue_text` (text, not null) — the issue title+body or free-text description
  - `stage` (text, not null, default 'ingestion') — tracks progress: 'ingestion' | 'issue' | 'locate' | 'fix' | 'fork' | 'pr' | 'done'
  - `analysis` (jsonb, nullable) — Stage 3 output: explanation + implicated files
  - `proposed_diff` (text, nullable) — Stage 4 output: unified diff
  - `diff_reasoning` (text, nullable) — reasoning behind the proposed fix
  - `fix_approved` (boolean, default false) — user approved the diff (Stage 4 gate)
  - `branch_name` (text, nullable) — branch created on fork
  - `branch_url` (text, nullable) — link to branch on GitHub
  - `commit_sha` (text, nullable) — commit SHA of the pushed change
  - `fork_approved` (boolean, default false) — user approved opening PR (Stage 5b gate)
  - `pr_url` (text, nullable) — link to the opened pull request
  - `pr_number` (integer, nullable) — PR number on GitHub
  - `error` (text, nullable) — last error message if any stage failed
  - `created_at` (timestamptz, default now())
  - `updated_at` (timestamptz, default now())

2. Security
- Enable RLS on `issue_solver_sessions`.
- Single-tenant (no sign-in): allow anon + authenticated full CRUD (data is intentionally shared/public).

3. Indexes
- `issue_solver_sessions(repo_id)` for repo-scoped lookups.
- `issue_solver_sessions(stage)` for filtering by progress.
*/

CREATE TABLE IF NOT EXISTS issue_solver_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id uuid NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
  github_url text NOT NULL,
  issue_number integer,
  issue_text text NOT NULL DEFAULT '',
  stage text NOT NULL DEFAULT 'ingestion' CHECK (stage IN ('ingestion', 'issue', 'locate', 'fix', 'fork', 'pr', 'done')),
  analysis jsonb,
  proposed_diff text,
  diff_reasoning text,
  fix_approved boolean NOT NULL DEFAULT false,
  branch_name text,
  branch_url text,
  commit_sha text,
  fork_approved boolean NOT NULL DEFAULT false,
  pr_url text,
  pr_number integer,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE issue_solver_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anon_select_issue_solver_sessions" ON issue_solver_sessions;
CREATE POLICY "anon_select_issue_solver_sessions" ON issue_solver_sessions FOR SELECT
  TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "anon_insert_issue_solver_sessions" ON issue_solver_sessions;
CREATE POLICY "anon_insert_issue_solver_sessions" ON issue_solver_sessions FOR INSERT
  TO anon, authenticated WITH CHECK (true);

DROP POLICY IF EXISTS "anon_update_issue_solver_sessions" ON issue_solver_sessions;
CREATE POLICY "anon_update_issue_solver_sessions" ON issue_solver_sessions FOR UPDATE
  TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "anon_delete_issue_solver_sessions" ON issue_solver_sessions;
CREATE POLICY "anon_delete_issue_solver_sessions" ON issue_solver_sessions FOR DELETE
  TO anon, authenticated USING (true);

CREATE INDEX IF NOT EXISTS issue_solver_sessions_repo_id_idx ON issue_solver_sessions(repo_id);
CREATE INDEX IF NOT EXISTS issue_solver_sessions_stage_idx ON issue_solver_sessions(stage);
