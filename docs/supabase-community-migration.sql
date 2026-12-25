-- ================================================================
-- Community writes: visitors may only change their own data
-- Run this in: Supabase Dashboard → SQL Editor
--
-- - View counts: visitors can only add 1, via increment_game_view().
-- - Ratings and review votes: visitors can only write the row of their
--   own session, via rate_game() and vote_review().
-- - Session IDs and reviewer emails can't be read through the API.
--   Admins read emails via get_reviews_for_admin().
--
-- - DEPLOY THE CODE FIRST, then run this file. Older code writes to the
--   tables directly and breaks as soon as this has run.
-- - One transaction: it applies completely or not at all.
-- - Safe to run more than once.
-- - On a new database, run it after all other docs/supabase-*.sql files.
--   It needs is_admin() from supabase-admin-migration.sql.
-- ================================================================

BEGIN;

-- ----------------------------------------------------------------
-- 1. PRECONDITION — the functions below need these unique keys
-- EXPLAIN writes nothing. If a key is missing, it fails here with "there
-- is no unique or exclusion constraint" and nothing is changed.
-- ----------------------------------------------------------------
EXPLAIN INSERT INTO public.game_views (game_id) VALUES (0)
  ON CONFLICT (game_id) DO NOTHING;
EXPLAIN INSERT INTO public.ratings (game_id, session_id, stars) VALUES (0, '', 1)
  ON CONFLICT (game_id, session_id) DO NOTHING;
EXPLAIN INSERT INTO public.review_votes (review_id, session_id, vote) VALUES (0, '', 1)
  ON CONFLICT (review_id, session_id) DO NOTHING;

-- ----------------------------------------------------------------
-- 2. FUNCTIONS — the only way for visitors to write
-- SECURITY DEFINER so they can write although visitors can't.
--
-- The session ID works like a password: whoever knows it can change that
-- session's rating or vote. The website keeps it in an httpOnly cookie.
-- ----------------------------------------------------------------

-- Adds 1 to a game's view count. Does nothing if the game doesn't exist.
CREATE OR REPLACE FUNCTION public.increment_game_view(p_game_id integer)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.game_views AS v (game_id, view_count)
  SELECT g.id, 1 FROM public.games g WHERE g.id = p_game_id
  ON CONFLICT (game_id) DO UPDATE SET view_count = v.view_count + 1;
$$;

-- Creates or changes the rating of one session for one game.
CREATE OR REPLACE FUNCTION public.rate_game(p_game_id integer, p_session_id text, p_stars integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_stars IS NULL OR p_stars NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'stars must be between 1 and 5' USING ERRCODE = '22023';
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) NOT BETWEEN 32 AND 64 THEN
    RAISE EXCEPTION 'invalid session ID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ratings (game_id, session_id, stars)
  VALUES (p_game_id, p_session_id, p_stars)
  ON CONFLICT (game_id, session_id) DO UPDATE SET stars = EXCLUDED.stars;
END;
$$;

-- Creates or changes the vote of one session for one review.
-- Sending the same vote again removes it.
CREATE OR REPLACE FUNCTION public.vote_review(p_review_id bigint, p_session_id text, p_vote integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_vote IS NULL OR p_vote NOT IN (1, -1) THEN
    RAISE EXCEPTION 'vote must be 1 or -1' USING ERRCODE = '22023';
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) NOT BETWEEN 32 AND 64 THEN
    RAISE EXCEPTION 'invalid session ID' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.review_votes
  WHERE review_id = p_review_id AND session_id = p_session_id AND vote = p_vote;

  IF NOT FOUND THEN
    INSERT INTO public.review_votes (review_id, session_id, vote)
    VALUES (p_review_id, p_session_id, p_vote)
    ON CONFLICT (review_id, session_id) DO UPDATE SET vote = EXCLUDED.vote;
  END IF;
END;
$$;

-- All reviews including the email. Returns no rows unless the caller is an
-- admin. Needed because column privileges can't tell an admin from another
-- signed-in user: both have the role "authenticated".
CREATE OR REPLACE FUNCTION public.get_reviews_for_admin()
RETURNS SETOF public.reviews
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT * FROM public.reviews WHERE (SELECT public.is_admin());
$$;

-- Supabase grants new functions to anon and authenticated by default, so
-- revoking from PUBLIC alone is not enough.
REVOKE ALL ON FUNCTION public.increment_game_view(integer)     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rate_game(integer, text, integer)  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vote_review(bigint, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_reviews_for_admin()            FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.increment_game_view(integer)     TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_game(integer, text, integer)  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vote_review(bigint, text, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reviews_for_admin()            TO authenticated;

-- ----------------------------------------------------------------
-- 3. DROP THE DIRECT WRITE POLICIES
-- ----------------------------------------------------------------

-- game_views
DROP POLICY IF EXISTS "game_views_anon_upsert" ON public.game_views;
DROP POLICY IF EXISTS "game_views_anon_update" ON public.game_views;
DROP POLICY IF EXISTS "game_views_authenticated_insert" ON public.game_views;
DROP POLICY IF EXISTS "game_views_authenticated_update" ON public.game_views;

-- ratings
DROP POLICY IF EXISTS "ratings_anon_insert" ON public.ratings;
DROP POLICY IF EXISTS "ratings_anon_update" ON public.ratings;
DROP POLICY IF EXISTS "ratings_authenticated_insert" ON public.ratings;
DROP POLICY IF EXISTS "ratings_authenticated_update" ON public.ratings;

-- review_votes
DROP POLICY IF EXISTS "Anon insert access" ON public.review_votes;
DROP POLICY IF EXISTS "Anon update own votes" ON public.review_votes;
DROP POLICY IF EXISTS "Anon delete own votes" ON public.review_votes;

-- ----------------------------------------------------------------
-- 4. PRIVILEGES
-- Without the privilege, a policy has no effect. So this also closes the
-- tables if the live database has a write policy that is in no SQL file.
--
-- A SELECT privilege on the whole table includes every column, so it has
-- to be revoked before single columns are granted. Queries on ratings,
-- review_votes and reviews must therefore name their columns: "*" fails.
-- A new column is not readable until it is added here.
-- ----------------------------------------------------------------

-- game_views: read only
REVOKE ALL ON public.game_views FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.game_views TO anon, authenticated;

-- ratings: read only, without session_id
REVOKE ALL ON public.ratings FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, game_id, stars, created_at)
  ON public.ratings TO anon, authenticated;

-- review_votes: read only, without session_id
REVOKE ALL ON public.review_votes FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, review_id, vote, created_at)
  ON public.review_votes TO anon, authenticated;

-- reviews: read without email. INSERT (visitors) and UPDATE (admins) stay
-- as they are and are limited by the existing policies.
REVOKE SELECT ON public.reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, game_id, author, body, stars, status, created_at)
  ON public.reviews TO anon, authenticated;

-- Make the API see the new functions immediately.
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ----------------------------------------------------------------
-- 5. CHECK — privileges and policies (read-only)
-- Can also be run on its own, before or after the migration.
--
-- After the migration, no result may start with "PROBLEM".
-- Problems come first.
--   1 privilege    what anon and authenticated may do (expected: see result)
--   2 function     who may call the functions
--   3 other column any other column in public, views included, that is
--                  called like an email or session ID and that anon or
--                  authenticated may read. "protected by RLS" means the
--                  policies decide which rows are visible. Expected:
--                  game_submissions.submitter_email (admins only).
--   4 policy       all policies on the four tables. A write policy marked
--                  "no effect" is not in the SQL files: the missing
--                  privilege blocks it, but it should be dropped.
-- ----------------------------------------------------------------
WITH roles(role_name) AS (
  VALUES ('anon'), ('authenticated')
),
expected(table_name, privilege, column_name, allowed) AS (
  VALUES
    ('game_views',   'SELECT', 'view_count', true),
    ('game_views',   'INSERT', NULL,         false),
    ('game_views',   'UPDATE', NULL,         false),
    ('game_views',   'DELETE', NULL,         false),
    ('ratings',      'SELECT', 'stars',      true),
    ('ratings',      'SELECT', 'session_id', false),
    ('ratings',      'INSERT', NULL,         false),
    ('ratings',      'UPDATE', NULL,         false),
    ('ratings',      'DELETE', NULL,         false),
    ('review_votes', 'SELECT', 'vote',       true),
    ('review_votes', 'SELECT', 'session_id', false),
    ('review_votes', 'INSERT', NULL,         false),
    ('review_votes', 'UPDATE', NULL,         false),
    ('review_votes', 'DELETE', NULL,         false),
    ('reviews',      'SELECT', 'body',       true),
    ('reviews',      'SELECT', 'email',      false),
    ('reviews',      'INSERT', NULL,         true)
),
privileges AS (
  SELECT
    e.*,
    r.role_name,
    CASE
      WHEN e.column_name IS NOT NULL THEN
        has_column_privilege(r.role_name, 'public.' || e.table_name, e.column_name, e.privilege)
      WHEN e.privilege = 'DELETE' THEN
        has_table_privilege(r.role_name, 'public.' || e.table_name, e.privilege)
      ELSE
        has_any_column_privilege(r.role_name, 'public.' || e.table_name, e.privilege)
    END AS actual
  FROM expected e CROSS JOIN roles r
),
functions(signature, role_name, allowed) AS (
  VALUES
    ('public.increment_game_view(integer)',     'anon',          true),
    ('public.increment_game_view(integer)',     'authenticated', true),
    ('public.rate_game(integer,text,integer)',  'anon',          true),
    ('public.rate_game(integer,text,integer)',  'authenticated', true),
    ('public.vote_review(bigint,text,integer)', 'anon',          true),
    ('public.vote_review(bigint,text,integer)', 'authenticated', true),
    ('public.get_reviews_for_admin()',          'anon',          false),
    ('public.get_reviews_for_admin()',          'authenticated', true)
),
report(section, object, detail, role_name, result) AS (
  SELECT
    '1 privilege',
    table_name,
    privilege || COALESCE(' ' || column_name, ''),
    role_name,
    CASE WHEN actual = allowed THEN 'ok: ' ELSE 'PROBLEM: ' END
      || CASE WHEN actual THEN 'allowed' ELSE 'not allowed' END
  FROM privileges

  UNION ALL
  SELECT
    '2 function',
    signature,
    'EXECUTE',
    role_name,
    CASE
      WHEN to_regprocedure(signature) IS NULL THEN 'PROBLEM: function is missing'
      WHEN has_function_privilege(role_name, to_regprocedure(signature), 'EXECUTE') = allowed
        THEN 'ok: ' || CASE WHEN allowed THEN 'allowed' ELSE 'not allowed' END
      ELSE 'PROBLEM: ' || CASE WHEN allowed THEN 'not allowed' ELSE 'allowed' END
    END
  FROM functions

  UNION ALL
  SELECT
    '3 other column',
    c.relname::text,
    'SELECT ' || a.attname,
    r.role_name,
    CASE
      WHEN c.relkind IN ('r', 'p') AND c.relrowsecurity THEN 'check: protected by RLS'
      ELSE 'PROBLEM: readable without RLS'
    END
  FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  CROSS JOIN roles r
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (a.attname ILIKE '%email%' OR a.attname ILIKE '%session%')
    AND (c.relname, a.attname) NOT IN
      (('ratings', 'session_id'), ('review_votes', 'session_id'), ('reviews', 'email'))
    AND has_column_privilege(r.role_name, c.oid, a.attnum, 'SELECT')

  UNION ALL
  SELECT
    '4 policy',
    t.tablename::text,
    COALESCE(p.cmd || ' "' || p.policyname || '"'
      || COALESCE(' USING ' || p.qual, '')
      || COALESCE(' WITH CHECK ' || p.with_check, ''), 'no policies'),
    array_to_string(p.roles, ', '),
    CASE
      WHEN NOT t.rowsecurity THEN 'PROBLEM: RLS is off'
      WHEN p.cmd <> 'SELECT'
        AND p.roles && ARRAY['public', 'anon', 'authenticated']::name[]
        AND t.tablename <> 'reviews'
        THEN CASE
          WHEN EXISTS (
            SELECT 1 FROM privileges x
            WHERE x.table_name = t.tablename AND x.privilege <> 'SELECT' AND x.actual
          ) THEN 'PROBLEM: visitors can write'
          ELSE 'check: no effect, drop it'
        END
      ELSE 'ok'
    END
  FROM pg_tables t
  LEFT JOIN pg_policies p
    ON p.schemaname = t.schemaname AND p.tablename = t.tablename
  WHERE t.schemaname = 'public'
    AND t.tablename IN ('game_views', 'ratings', 'review_votes', 'reviews')
)
SELECT result, section, object, detail, role_name AS roles
FROM report
ORDER BY
  CASE WHEN result LIKE 'PROBLEM%' THEN 0 WHEN result LIKE 'check%' THEN 1 ELSE 2 END,
  section, object, detail, role_name;
