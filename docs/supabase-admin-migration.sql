-- ================================================================
-- Admin access: only users listed in public.admins may moderate
-- Run this in: Supabase Dashboard → SQL Editor
--
-- Replaces the policies that let EVERY authenticated user write to
-- games, news, blog_posts, comments, reviews and game_submissions.
--
-- - One transaction: it applies completely or not at all.
-- - Safe to run more than once.
-- - On a new database, run it after all other docs/supabase-*.sql files.
--   Do not run supabase-rls-fix.sql after it: policies are combined with
--   OR, so one leftover "authenticated ... USING (true)" policy opens the
--   table again.
-- ================================================================

BEGIN;

-- ----------------------------------------------------------------
-- 1. ADMINS — who may use /admin
-- RLS is on and there are deliberately no policies: the table can't be
-- read or changed through the API, only via is_admin() or the dashboard.
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;

-- Add yourself. Get the ID from Authentication → Users → User UID.
-- Uncomment and replace the ID in the SQL Editor only. This repo is
-- public: never commit the real ID.
--
-- INSERT INTO public.admins (user_id)
-- VALUES ('00000000-0000-0000-0000-000000000000')
-- ON CONFLICT (user_id) DO NOTHING;

-- ----------------------------------------------------------------
-- 2. is_admin() — true if the caller is listed in public.admins
-- SECURITY DEFINER so it can read the table despite RLS.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admins WHERE user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;

-- ----------------------------------------------------------------
-- 3. ADMIN POLICIES
-- Each block drops the old policy and the new one (for re-runs), then
-- creates the new one. "(SELECT public.is_admin())" makes Postgres check
-- once per query instead of once per row.
--
-- Not touched: public reads, and the visitor policies for reviews,
-- comments, submissions, ratings and views (anon and authenticated).
-- ----------------------------------------------------------------

-- games
-- The first three were found in the live database but were in no SQL file.
DROP POLICY IF EXISTS "Anon insert games" ON public.games;
DROP POLICY IF EXISTS "Auth update games" ON public.games;
DROP POLICY IF EXISTS "Auth delete games" ON public.games;

DROP POLICY IF EXISTS "games_authenticated_insert" ON public.games;
DROP POLICY IF EXISTS "games_admin_insert" ON public.games;
CREATE POLICY "games_admin_insert"
  ON public.games FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "games_authenticated_update" ON public.games;
DROP POLICY IF EXISTS "games_admin_update" ON public.games;
CREATE POLICY "games_admin_update"
  ON public.games FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "games_authenticated_delete" ON public.games;
DROP POLICY IF EXISTS "games_admin_delete" ON public.games;
CREATE POLICY "games_admin_delete"
  ON public.games FOR DELETE TO authenticated
  USING ((SELECT public.is_admin()));

-- news
DROP POLICY IF EXISTS "news_authenticated_select" ON public.news;
DROP POLICY IF EXISTS "news_admin_select" ON public.news;
CREATE POLICY "news_admin_select"
  ON public.news FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "news_authenticated_insert" ON public.news;
DROP POLICY IF EXISTS "news_admin_insert" ON public.news;
CREATE POLICY "news_admin_insert"
  ON public.news FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "news_authenticated_update" ON public.news;
DROP POLICY IF EXISTS "news_admin_update" ON public.news;
CREATE POLICY "news_admin_update"
  ON public.news FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "news_authenticated_delete" ON public.news;
DROP POLICY IF EXISTS "news_admin_delete" ON public.news;
CREATE POLICY "news_admin_delete"
  ON public.news FOR DELETE TO authenticated
  USING ((SELECT public.is_admin()));

-- blog_posts (drafts are visible to admins only)
DROP POLICY IF EXISTS "Auth manage" ON public.blog_posts;
DROP POLICY IF EXISTS "blog_posts_admin_all" ON public.blog_posts;
CREATE POLICY "blog_posts_admin_all"
  ON public.blog_posts FOR ALL TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

-- comments
DROP POLICY IF EXISTS "comments_authenticated_select" ON public.comments;
DROP POLICY IF EXISTS "comments_admin_select" ON public.comments;
CREATE POLICY "comments_admin_select"
  ON public.comments FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "comments_authenticated_delete" ON public.comments;
DROP POLICY IF EXISTS "comments_admin_delete" ON public.comments;
CREATE POLICY "comments_admin_delete"
  ON public.comments FOR DELETE TO authenticated
  USING ((SELECT public.is_admin()));

-- reviews (pending and rejected rows are visible to admins only)
DROP POLICY IF EXISTS "reviews_authenticated_select" ON public.reviews;
DROP POLICY IF EXISTS "reviews_admin_select" ON public.reviews;
CREATE POLICY "reviews_admin_select"
  ON public.reviews FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "reviews_authenticated_update" ON public.reviews;
DROP POLICY IF EXISTS "reviews_admin_update" ON public.reviews;
CREATE POLICY "reviews_admin_update"
  ON public.reviews FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

-- game_submissions (all rows are visible to admins only)
DROP POLICY IF EXISTS "submissions_authenticated_select" ON public.game_submissions;
DROP POLICY IF EXISTS "submissions_admin_select" ON public.game_submissions;
CREATE POLICY "submissions_admin_select"
  ON public.game_submissions FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

DROP POLICY IF EXISTS "submissions_authenticated_update" ON public.game_submissions;
DROP POLICY IF EXISTS "submissions_admin_update" ON public.game_submissions;
CREATE POLICY "submissions_admin_update"
  ON public.game_submissions FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()))
  WITH CHECK ((SELECT public.is_admin()));

COMMIT;

-- ----------------------------------------------------------------
-- 4. CHECK — list every policy in public (read-only)
-- Can also be run on its own, before or after the migration.
--
-- Look for live policies that are not in the docs/supabase-*.sql files.
-- Any INSERT/UPDATE/DELETE/ALL policy for {anon}, {authenticated} or
-- {public} on the six tables above that does not mention is_admin() still
-- lets non-admins write. Expected exceptions:
--   - the visitor inserts on reviews, comments and game_submissions
--   - "Service full" on blog_posts (checks for the service role)
-- A table with rls_enabled = false ignores its policies completely.
-- admins must appear once, with rls_enabled = true and no policy.
-- ----------------------------------------------------------------
SELECT
  t.tablename,
  t.rowsecurity AS rls_enabled,
  p.policyname,
  p.cmd,
  p.roles,
  p.permissive,
  p.qual        AS using_expression,
  p.with_check  AS check_expression
FROM pg_tables t
LEFT JOIN pg_policies p
  ON p.schemaname = t.schemaname AND p.tablename = t.tablename
WHERE t.schemaname = 'public'
ORDER BY t.tablename, p.cmd, p.policyname;
