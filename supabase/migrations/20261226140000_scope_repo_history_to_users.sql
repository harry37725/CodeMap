ALTER TABLE public.repos
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS repos_user_created_at_idx
  ON public.repos(user_id, created_at DESC);

DROP POLICY IF EXISTS "anon_select_repos" ON public.repos;
DROP POLICY IF EXISTS "anon_insert_repos" ON public.repos;
DROP POLICY IF EXISTS "anon_update_repos" ON public.repos;
DROP POLICY IF EXISTS "anon_delete_repos" ON public.repos;
DROP POLICY IF EXISTS "select_own_repos" ON public.repos;
DROP POLICY IF EXISTS "insert_own_repos" ON public.repos;
DROP POLICY IF EXISTS "update_own_repos" ON public.repos;
DROP POLICY IF EXISTS "delete_own_repos" ON public.repos;

CREATE POLICY "select_own_repos" ON public.repos
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "insert_own_repos" ON public.repos
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "update_own_repos" ON public.repos
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "delete_own_repos" ON public.repos
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "anon_select_files" ON public.files;
DROP POLICY IF EXISTS "anon_insert_files" ON public.files;
DROP POLICY IF EXISTS "anon_update_files" ON public.files;
DROP POLICY IF EXISTS "anon_delete_files" ON public.files;
CREATE POLICY "select_files_for_own_repos" ON public.files
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = files.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "insert_files_for_own_repos" ON public.files
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = files.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "update_files_for_own_repos" ON public.files
  FOR UPDATE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = files.repo_id AND r.user_id = auth.uid()
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = files.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "delete_files_for_own_repos" ON public.files
  FOR DELETE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = files.repo_id AND r.user_id = auth.uid()
  ));

DROP POLICY IF EXISTS "anon_select_chunks" ON public.chunks;
DROP POLICY IF EXISTS "anon_insert_chunks" ON public.chunks;
DROP POLICY IF EXISTS "anon_update_chunks" ON public.chunks;
DROP POLICY IF EXISTS "anon_delete_chunks" ON public.chunks;
CREATE POLICY "select_chunks_for_own_repos" ON public.chunks
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = chunks.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "insert_chunks_for_own_repos" ON public.chunks
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = chunks.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "update_chunks_for_own_repos" ON public.chunks
  FOR UPDATE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = chunks.repo_id AND r.user_id = auth.uid()
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = chunks.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "delete_chunks_for_own_repos" ON public.chunks
  FOR DELETE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = chunks.repo_id AND r.user_id = auth.uid()
  ));

DROP POLICY IF EXISTS "anon_select_onboarding_docs" ON public.onboarding_docs;
DROP POLICY IF EXISTS "anon_insert_onboarding_docs" ON public.onboarding_docs;
DROP POLICY IF EXISTS "anon_update_onboarding_docs" ON public.onboarding_docs;
DROP POLICY IF EXISTS "anon_delete_onboarding_docs" ON public.onboarding_docs;
CREATE POLICY "select_onboarding_for_own_repos" ON public.onboarding_docs
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = onboarding_docs.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "insert_onboarding_for_own_repos" ON public.onboarding_docs
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = onboarding_docs.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "update_onboarding_for_own_repos" ON public.onboarding_docs
  FOR UPDATE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = onboarding_docs.repo_id AND r.user_id = auth.uid()
  )) WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = onboarding_docs.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "delete_onboarding_for_own_repos" ON public.onboarding_docs
  FOR DELETE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = onboarding_docs.repo_id AND r.user_id = auth.uid()
  ));

DROP POLICY IF EXISTS "anon_select_graph_edges" ON public.graph_edges;
DROP POLICY IF EXISTS "anon_insert_graph_edges" ON public.graph_edges;
DROP POLICY IF EXISTS "anon_delete_graph_edges" ON public.graph_edges;
CREATE POLICY "select_graph_edges_for_own_repos" ON public.graph_edges
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = graph_edges.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "insert_graph_edges_for_own_repos" ON public.graph_edges
  FOR INSERT TO authenticated WITH CHECK (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = graph_edges.repo_id AND r.user_id = auth.uid()
  ));
CREATE POLICY "delete_graph_edges_for_own_repos" ON public.graph_edges
  FOR DELETE TO authenticated USING (EXISTS (
    SELECT 1 FROM public.repos r WHERE r.id = graph_edges.repo_id AND r.user_id = auth.uid()
  ));
