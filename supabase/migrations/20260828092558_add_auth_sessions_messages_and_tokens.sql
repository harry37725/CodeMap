/*
# Add auth-scoped issue solver sessions, encrypted GitHub tokens, and feedback messages

## Overview
This migration converts the issue solver from single-tenant (anon-accessible) to
multi-user (authenticated, owner-scoped). It adds:
1. A `user_id` column to `issue_solver_sessions` so each session belongs to a logged-in user.
2. A new `github_tokens` table for storing each user's GitHub PAT, encrypted at rest via
   Supabase Vault (pgsodium). Only a SECURITY DEFINER function can read/decrypt the token;
   the raw encrypted payload is never exposed to the client.
3. A new `issue_solver_messages` table for the feedback conversation thread tied to each
   session, with a `context` column distinguishing pre-approval (Feature 2) from post-PR
   (Feature 3) messages.

## Tables & Columns

### issue_solver_sessions (modified)
- `user_id uuid NOT NULL DEFAULT auth.uid()` — owner of the session. Backfill is not required
  since this is a fresh addition; existing rows (if any) will get NULL and be invisible to
  the new authenticated-only policies, which is acceptable for a transition.
- Existing columns unchanged.

### github_tokens (new)
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id uuid NOT NULL DEFAULT auth.uid()` — owner, keyed to auth.users
- `encrypted_token bytea NOT NULL` — the GitHub PAT encrypted via pgcrypto PGP symmetric
  encryption using a Vault-stored key. Never selected directly by the client.
- `github_login text` — the GitHub username the token belongs to (for display)
- `created_at timestamptz DEFAULT now()`
- `updated_at timestamptz DEFAULT now()`
- Unique on `user_id` (one stored token per user)

### issue_solver_messages (new)
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `session_id uuid NOT NULL` — FK to issue_solver_sessions ON DELETE CASCADE
- `user_id uuid NOT NULL DEFAULT auth.uid()` — owner, for RLS
- `role text NOT NULL CHECK (role IN ('user','assistant'))`
- `content text NOT NULL DEFAULT ''`
- `diff_snapshot text` — nullable; set on assistant turns that produced a new diff
- `context text NOT NULL DEFAULT 'pre_approval' CHECK (context IN ('pre_approval','post_pr'))`
- `created_at timestamptz DEFAULT now()`

## Security Changes
- `issue_solver_sessions`: REPLACE the existing anon-open policies with authenticated-only,
  owner-scoped policies (SELECT/INSERT/UPDATE/DELETE via auth.uid() = user_id). The `user_id`
  column defaults to auth.uid() so client inserts omitting it still succeed.
- `github_tokens`: RLS enabled. No direct SELECT/INSERT/UPDATE/DELETE policies for authenticated
  (the table is write-only via SECURITY DEFINER function `upsert_github_token` and read-only
  via SECURITY DEFINER function `get_github_token`). A single DELETE policy allows a user to
  delete their own token row.
- `issue_solver_messages`: RLS enabled, authenticated-only, owner-scoped via auth.uid() = user_id.
- `upsert_github_token(p_token text, p_github_login text)`: SECURITY DEFINER function that
  encrypts the PAT and upserts into github_tokens for the calling user. Revoked from anon.
- `get_github_token()`: SECURITY DEFINER function that decrypts and returns the calling user's
  stored PAT. Revoked from anon. Only callable by authenticated users.
- `delete_github_token()`: SECURITY DEFINER function that deletes the calling user's token row.
  Revoked from anon.

## Important Notes
1. The encryption key is stored in Supabase Vault under the secret name `github_token_key`.
   If it does not exist, the migration creates a random key and stores it. This key is never
   exposed to the client.
2. Existing anon-key access to issue_solver_sessions is removed. The frontend must sign in
   before creating or viewing sessions. The repo-analysis section (repos/files/chunks/etc.)
   remains anon-accessible so anonymous repo analysis continues to work.
3. The edge functions use the service role key, so they bypass RLS — they must be updated
   separately to respect user_id ownership (done in the application code changes).
*/

-- ─── issue_solver_sessions: add user_id ─────────────────────────────────────
ALTER TABLE issue_solver_sessions
  ADD COLUMN IF NOT EXISTS user_id uuid DEFAULT auth.uid();

-- ─── github_tokens table ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS github_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  encrypted_token bytea NOT NULL,
  github_login text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id)
);

ALTER TABLE github_tokens ENABLE ROW LEVEL SECURITY;

-- Users can delete their own token (for "change token" flow)
DROP POLICY IF EXISTS "delete_own_github_token" ON github_tokens;
CREATE POLICY "delete_own_github_token" ON github_tokens
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ─── issue_solver_messages table ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS issue_solver_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES issue_solver_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL DEFAULT '',
  diff_snapshot text,
  context text NOT NULL DEFAULT 'pre_approval' CHECK (context IN ('pre_approval','post_pr')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE issue_solver_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "select_own_messages" ON issue_solver_messages;
CREATE POLICY "select_own_messages" ON issue_solver_messages
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_messages" ON issue_solver_messages;
CREATE POLICY "insert_own_messages" ON issue_solver_messages
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_messages" ON issue_solver_messages;
CREATE POLICY "update_own_messages" ON issue_solver_messages
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_messages" ON issue_solver_messages;
CREATE POLICY "delete_own_messages" ON issue_solver_messages
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS issue_solver_messages_session_idx ON issue_solver_messages(session_id, created_at);

-- ─── Replace issue_solver_sessions policies: authenticated-only, owner-scoped ─
DROP POLICY IF EXISTS "anon_select_issue_solver_sessions" ON issue_solver_sessions;
DROP POLICY IF EXISTS "anon_insert_issue_solver_sessions" ON issue_solver_sessions;
DROP POLICY IF EXISTS "anon_update_issue_solver_sessions" ON issue_solver_sessions;
DROP POLICY IF EXISTS "anon_delete_issue_solver_sessions" ON issue_solver_sessions;

DROP POLICY IF EXISTS "select_own_sessions" ON issue_solver_sessions;
CREATE POLICY "select_own_sessions" ON issue_solver_sessions
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_sessions" ON issue_solver_sessions;
CREATE POLICY "insert_own_sessions" ON issue_solver_sessions
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_sessions" ON issue_solver_sessions;
CREATE POLICY "update_own_sessions" ON issue_solver_sessions
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_sessions" ON issue_solver_sessions;
CREATE POLICY "delete_own_sessions" ON issue_solver_sessions
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ─── Vault key for token encryption ────────────────────────────────────────
-- Store a symmetric encryption key in Vault if it doesn't exist yet.
-- We use vault.create_secret to store a random key; the key is never exposed to clients.
DO $$
DECLARE
  v_key_exists boolean;
  v_key text;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'github_token_key'
  ) INTO v_key_exists;

  IF NOT v_key_exists THEN
    v_key := encode(extensions.gen_random_bytes(32), 'hex');
    PERFORM vault.create_secret(v_key, 'github_token_key', 'Symmetric key for encrypting GitHub tokens');
  END IF;
END $$;

-- ─── SECURITY DEFINER functions for token management ──────────────────────

-- Upsert (encrypt and store) the calling user's GitHub token
CREATE OR REPLACE FUNCTION upsert_github_token(p_token text, p_github_login text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_key text;
  v_encrypted bytea;
BEGIN
  IF p_token IS NULL OR p_token = '' THEN
    RAISE EXCEPTION 'Token cannot be empty';
  END IF;

  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'github_token_key' LIMIT 1;
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'Encryption key not found in Vault';
  END IF;

  v_encrypted := extensions.pgp_sym_encrypt(p_token, v_key);

  INSERT INTO github_tokens (user_id, encrypted_token, github_login, updated_at)
  VALUES (auth.uid(), v_encrypted, p_github_login, now())
  ON CONFLICT (user_id) DO UPDATE
    SET encrypted_token = EXCLUDED.encrypted_token,
        github_login = EXCLUDED.github_login,
        updated_at = now();
END;
$$;

REVOKE EXECUTE ON FUNCTION upsert_github_token(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION upsert_github_token(text, text) TO authenticated;

-- Decrypt and return the calling user's stored GitHub token
CREATE OR REPLACE FUNCTION get_github_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_key text;
  v_encrypted bytea;
  v_decrypted text;
BEGIN
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'github_token_key' LIMIT 1;
  IF v_key IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT encrypted_token INTO v_encrypted FROM github_tokens WHERE user_id = auth.uid() LIMIT 1;
  IF v_encrypted IS NULL THEN
    RETURN NULL;
  END IF;

  v_decrypted := extensions.pgp_sym_decrypt(v_encrypted, v_key);
  RETURN v_decrypted;
END;
$$;

REVOKE EXECUTE ON FUNCTION get_github_token() FROM anon;
GRANT EXECUTE ON FUNCTION get_github_token() TO authenticated;

-- Delete the calling user's token
CREATE OR REPLACE FUNCTION delete_github_token()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  DELETE FROM github_tokens WHERE user_id = auth.uid();
END;
$$;

REVOKE EXECUTE ON FUNCTION delete_github_token() FROM anon;
GRANT EXECUTE ON FUNCTION delete_github_token() TO authenticated;

-- ─── updated_at trigger for github_tokens ─────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS github_tokens_updated_at ON github_tokens;
CREATE TRIGGER github_tokens_updated_at BEFORE UPDATE ON github_tokens
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();