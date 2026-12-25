import { notFound } from "next/navigation";
import { createClient } from "./supabase/server";
import type { Game, GameFilters, PaginatedResult, Review, AdminReview, GameSubmission, NewsItem, BlogPost, Comment } from "./types";

const PER_PAGE = 48;

/** Largest value of the Postgres type `integer`, used by `games.id`. */
const MAX_INT = 2147483647;

/**
 * Double-quote a value for use inside a PostgREST `.or()` filter string.
 * Unquoted commas and parentheses are read as filter syntax and break the query.
 * Put `%` wildcards inside the value: `name.ilike.${quoteFilterValue(`%${term}%`)}`.
 */
function quoteFilterValue(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

/**
 * True if the database function does not exist (yet), i.e.
 * docs/supabase-community-migration.sql has not been run. The callers then use
 * the old direct table access, so the code can be deployed before the SQL runs.
 *
 * TEMPORARY: once the migration has run on the live database, delete this and
 * every block marked "Fallback". They can't write anything after it anyway.
 */
function isMissingFunction(error: { code: string }): boolean {
  return error.code === "PGRST202";
}

// ================================================================
// GAME QUERIES
// ================================================================

const PLAYTIME_PATTERNS: Record<string, string> = {
  quick:  "^([1-9]|[12][0-9])([ -])",                                   // first num 1–29
  short:  "^([3-5][0-9])([ -])",                                        // first num 30–59
  medium: "^([6-9][0-9]|1[01][0-9])([ -])",                             // first num 60–119
  long:   "^(1[2-9][0-9]|[2-9][0-9]{2}|[0-9]{4,})([ -])",              // first num ≥ 120
};

/**
 * One page of games. Responds with a 404 if the page number is past the end.
 * Any other database error is thrown and stays a 500, so an outage never tells
 * Google that pages are gone.
 */
export async function getGames(filters: GameFilters = {}): Promise<PaginatedResult<Game>> {
  const supabase = await createClient();
  const page = filters.page ?? 1;
  const offset = (page - 1) * PER_PAGE;

  let query = supabase.from("games_with_views").select("*", { count: "exact" });

  // Apply filters
  if (filters.sport) {
    const sportList = filters.sport.split(",").map((s) => s.trim()).filter(Boolean);
    const orParts = sportList.flatMap((s) => [
      `sport.eq.${quoteFilterValue(s)}`,
      `sport.ilike.${quoteFilterValue(`${s};%`)}`,
      `sport.ilike.${quoteFilterValue(`%; ${s}`)}`,
      `sport.ilike.${quoteFilterValue(`%; ${s};%`)}`,
    ]);
    query = query.or(orParts.join(","));
  }
  if (filters.type) {
    const typeList = filters.type.split(",").map((t) => t.trim()).filter(Boolean);
    const orParts = typeList.flatMap((t) => [
      `type.eq.${quoteFilterValue(t)}`,
      `type.ilike.${quoteFilterValue(`${t};%`)}`,
      `type.ilike.${quoteFilterValue(`%; ${t}`)}`,
      `type.ilike.${quoteFilterValue(`%; ${t};%`)}`,
    ]);
    query = query.or(orParts.join(","));
  }
  if (filters.complexity) query = query.eq("complexity", filters.complexity);
  if (filters.source) query = query.eq("source", filters.source);
  if (filters.yearMin) query = query.gte("year", filters.yearMin);
  if (filters.yearMax) query = query.lte("year", filters.yearMax);
  if (filters.search) query = query.ilike("name", `%${filters.search}%`);
  if (filters.players) {
    switch (filters.players) {
      case "solo":
        query = query.lte("recommended_player_count_min", 1).gte("recommended_player_count_max", 1);
        break;
      case "2":
        query = query.lte("recommended_player_count_min", 2).gte("recommended_player_count_max", 2);
        break;
      case "3-4":
        query = query.lte("recommended_player_count_min", 4).gte("recommended_player_count_max", 3);
        break;
      case "5+":
        query = query.gte("recommended_player_count_max", 5);
        break;
    }
  }
  if (filters.designer) {
    const d = filters.designer;
    query = query.or([
      `authors.eq.${quoteFilterValue(d)}`,
      `authors.ilike.${quoteFilterValue(`${d};%`)}`,
      `authors.ilike.${quoteFilterValue(`%; ${d}`)}`,
      `authors.ilike.${quoteFilterValue(`%; ${d};%`)}`,
    ].join(","));
  }
  if (filters.playtimeRange) {
    const pattern = PLAYTIME_PATTERNS[filters.playtimeRange];
    if (pattern) query = query.filter("playtime", "match", pattern);
  }

  // Sorting
  switch (filters.sort) {
    case "year_desc":
      query = query.order("year", { ascending: false, nullsFirst: false });
      break;
    case "views":
      query = query.order("total_views", { ascending: false });
      break;
    default:
      query = query.order("name", { ascending: true });
  }

  // Pagination
  query = query.range(offset, offset + PER_PAGE - 1);

  const { data, error, count } = await query;

  // PGRST103 = requested range not satisfiable. If the offset is exactly the
  // number of games, there is no error, only an empty result.
  if (error?.code === "PGRST103") notFound();
  if (error) throw error;
  if (page > 1 && data.length === 0) notFound();

  // Map total_views from the view into view_count field
  const items = ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const { total_views, community_avg, community_count, ...rest } = row;
    return {
      ...rest,
      view_count: (total_views as number) ?? 0,
      community_avg: (community_avg as number) ?? null,
      community_count: (community_count as number) ?? null,
    } as Game;
  });

  return {
    data: items,
    count: count ?? 0,
    page,
    perPage: PER_PAGE,
    totalPages: Math.ceil((count ?? 0) / PER_PAGE),
  };
}

/** Null if there is no such game. Throws on database errors, see getGames(). */
export async function getGame(id: number): Promise<Game | null> {
  // The database rejects these with an error, but they are just unknown games.
  if (!Number.isInteger(id) || Math.abs(id) > MAX_INT) return null;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("games")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) throw error;
  return data as Game | null;
}

export async function getRelatedGames(sport: string, excludeId: number): Promise<Game[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("games")
    .select("id, name, sport, type, year, thumbnail_url, average_rating")
    .or([
      `sport.eq.${quoteFilterValue(sport)}`,
      `sport.ilike.${quoteFilterValue(`${sport};%`)}`,
      `sport.ilike.${quoteFilterValue(`%; ${sport}`)}`,
      `sport.ilike.${quoteFilterValue(`%; ${sport};%`)}`,
    ].join(","))
    .neq("id", excludeId)
    .limit(6);

  return (data ?? []) as Game[];
}

export async function getGameCount(): Promise<number> {
  const supabase = await createClient();
  const { count } = await supabase
    .from("games")
    .select("*", { count: "exact", head: true });
  return count ?? 0;
}

// ================================================================
// SPORTS & TYPES (for filter dropdowns)
// ================================================================

/** Fetch ALL rows for a single column, paginating in batches of 1000 to bypass Supabase's default row limit. */
async function fetchAllColumn<T extends Record<string, unknown>>(
  table: string,
  column: string
): Promise<T[]> {
  const supabase = await createClient();
  const BATCH = 1000;
  const rows: T[] = [];
  let offset = 0;

  while (true) {
    const { data } = await supabase
      .from(table)
      .select(column)
      .not(column, "is", null)
      .range(offset, offset + BATCH - 1);

    if (!data || data.length === 0) break;
    rows.push(...(data as unknown as T[]));
    if (data.length < BATCH) break; // last page
    offset += BATCH;
  }

  return rows;
}

export async function getSports(): Promise<{ sport: string; count: number }[]> {
  const data = await fetchAllColumn<{ sport: string }>("games", "sport");

  if (data.length === 0) return [];

  // Count occurrences client-side, splitting semicolon-separated sport values
  const counts: Record<string, number> = {};
  for (const row of data) {
    if (row.sport) {
      for (const s of row.sport.split(";").map((v: string) => v.trim()).filter(Boolean)) {
        counts[s] = (counts[s] ?? 0) + 1;
      }
    }
  }

  return Object.entries(counts)
    .map(([sport, count]) => ({ sport, count }))
    .sort((a, b) => a.sport.localeCompare(b.sport));
}

export async function getTypes(): Promise<{ type: string; count: number }[]> {
  const data = await fetchAllColumn<{ type: string }>("games", "type");

  if (data.length === 0) return [];

  const counts: Record<string, number> = {};
  for (const row of data) {
    if (row.type) {
      for (const t of row.type.split(";").map((v: string) => v.trim()).filter(Boolean)) {
        counts[t] = (counts[t] ?? 0) + 1;
      }
    }
  }

  return Object.entries(counts)
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count);
}

// ================================================================
// DESIGNERS
// ================================================================

export async function getDesigners(): Promise<{ designer: string; count: number }[]> {
  const data = await fetchAllColumn<{ authors: string }>("games", "authors");

  if (data.length === 0) return [];

  const counts: Record<string, number> = {};
  for (const row of data) {
    if (row.authors) {
      for (const d of row.authors.split(";").map((v: string) => v.trim()).filter(Boolean)) {
        counts[d] = (counts[d] ?? 0) + 1;
      }
    }
  }

  return Object.entries(counts)
    .map(([designer, count]) => ({ designer, count }))
    .sort((a, b) => a.designer.localeCompare(b.designer));
}

export async function getDesignerStats(
  name: string
): Promise<{
  totalGames: number;
  yearMin: number | null;
  yearMax: number | null;
  topSports: string[];
  topType: string | null;
}> {
  const supabase = await createClient();
  const BATCH = 1000;
  const rows: { sport: string | null; type: string | null; year: number | null }[] = [];
  let offset = 0;

  while (true) {
    const { data } = await supabase
      .from("games")
      .select("sport, type, year")
      .or([
        `authors.eq.${quoteFilterValue(name)}`,
        `authors.ilike.${quoteFilterValue(`${name};%`)}`,
        `authors.ilike.${quoteFilterValue(`%; ${name}`)}`,
        `authors.ilike.${quoteFilterValue(`%; ${name};%`)}`,
      ].join(","))
      .range(offset, offset + BATCH - 1);

    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < BATCH) break;
    offset += BATCH;
  }

  if (rows.length === 0) {
    return { totalGames: 0, yearMin: null, yearMax: null, topSports: [], topType: null };
  }

  // Year range
  const years = rows.map((r) => r.year).filter((y): y is number => y != null && y > 0);
  const yearMin = years.length > 0 ? Math.min(...years) : null;
  const yearMax = years.length > 0 ? Math.max(...years) : null;

  // Top sports
  const sportCounts: Record<string, number> = {};
  for (const row of rows) {
    if (row.sport) {
      for (const s of row.sport.split(";").map((v) => v.trim()).filter(Boolean)) {
        sportCounts[s] = (sportCounts[s] ?? 0) + 1;
      }
    }
  }
  const topSports = Object.entries(sportCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([s]) => s);

  // Top type
  const typeCounts: Record<string, number> = {};
  for (const row of rows) {
    if (row.type) {
      for (const t of row.type.split(";").map((v) => v.trim()).filter(Boolean)) {
        typeCounts[t] = (typeCounts[t] ?? 0) + 1;
      }
    }
  }
  const topType =
    Object.entries(typeCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return { totalGames: rows.length, yearMin, yearMax, topSports, topType };
}

// ================================================================
// SPORT STATS (for enriched sport landing pages)
// ================================================================

export async function getSportStats(sport: string): Promise<{
  totalGames: number;
  yearMin: number | null;
  yearMax: number | null;
  topPublishers: { name: string; count: number }[];
  complexityDistribution: { complexity: string; count: number }[];
  topRated: Game[];
}> {
  const supabase = await createClient();
  const orFilter = [
    `sport.eq.${quoteFilterValue(sport)}`,
    `sport.ilike.${quoteFilterValue(`${sport};%`)}`,
    `sport.ilike.${quoteFilterValue(`%; ${sport}`)}`,
    `sport.ilike.${quoteFilterValue(`%; ${sport};%`)}`,
  ].join(",");

  // Fetch all rows for this sport (just the columns we need for stats)
  const BATCH = 1000;
  const rows: { year: number | null; publisher_name: string | null; complexity: string | null }[] = [];
  let offset = 0;

  while (true) {
    const { data } = await supabase
      .from("games")
      .select("year, publisher_name, complexity")
      .or(orFilter)
      .range(offset, offset + BATCH - 1);

    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < BATCH) break;
    offset += BATCH;
  }

  const totalGames = rows.length;

  // Year range
  const years = rows.map((r) => r.year).filter((y): y is number => y != null && y > 0);
  const yearMin = years.length > 0 ? Math.min(...years) : null;
  const yearMax = years.length > 0 ? Math.max(...years) : null;

  // Top publishers
  const pubCounts: Record<string, number> = {};
  for (const row of rows) {
    if (row.publisher_name) {
      pubCounts[row.publisher_name] = (pubCounts[row.publisher_name] ?? 0) + 1;
    }
  }
  const topPublishers = Object.entries(pubCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));

  // Complexity distribution
  const complexityOrder = ["Simple", "Medium", "Complex", "Expert"];
  const compCounts: Record<string, number> = {};
  for (const row of rows) {
    if (row.complexity && complexityOrder.includes(row.complexity)) {
      compCounts[row.complexity] = (compCounts[row.complexity] ?? 0) + 1;
    }
  }
  const complexityDistribution = complexityOrder
    .filter((c) => compCounts[c])
    .map((complexity) => ({ complexity, count: compCounts[complexity] }));

  // Top rated games (4 highest-rated)
  const { data: topRatedData } = await supabase
    .from("games")
    .select("*")
    .or(orFilter)
    .not("average_rating", "is", null)
    .order("average_rating", { ascending: false })
    .limit(4);

  const topRated = (topRatedData ?? []) as Game[];

  return { totalGames, yearMin, yearMax, topPublishers, complexityDistribution, topRated };
}

// ================================================================
// RECENT ADDITIONS
// ================================================================

export async function getRecentGames(limit = 48): Promise<Game[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("games_with_views")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  return ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const { total_views, community_avg, community_count, ...rest } = row;
    return {
      ...rest,
      view_count: (total_views as number) ?? 0,
      community_avg: (community_avg as number) ?? null,
      community_count: (community_count as number) ?? null,
    } as Game;
  });
}

// ================================================================
// VIEW COUNTS
// ================================================================

/** Adds 1 to a game's view count. Throws if the count could not be saved. */
export async function incrementViewCount(gameId: number): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("increment_game_view", { p_game_id: gameId });
  if (!error) return;
  if (!isMissingFunction(error)) throw error;

  // Fallback, see isMissingFunction()
  const { data: existing } = await supabase
    .from("game_views")
    .select("view_count")
    .eq("game_id", gameId)
    .maybeSingle();

  const { error: writeError } = existing
    ? await supabase
        .from("game_views")
        .update({ view_count: existing.view_count + 1 })
        .eq("game_id", gameId)
    : await supabase.from("game_views").insert({ game_id: gameId, view_count: 1 });
  if (writeError) throw writeError;
}

export async function getTopGames(limit = 8): Promise<(Game & { view_count: number })[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("games_with_views")
    .select("*")
    .gt("total_views", 0)
    .order("total_views", { ascending: false })
    .limit(limit);

  if (!data) return [];

  return ((data as Record<string, unknown>[]).map((row) => {
    const { total_views, community_avg, community_count, ...rest } = row;
    return {
      ...rest,
      view_count: (total_views as number) ?? 0,
      community_avg: (community_avg as number) ?? null,
      community_count: (community_count as number) ?? null,
    } as Game;
  })) as (Game & { view_count: number })[];
}

// ================================================================
// COMMUNITY RATINGS
// ================================================================

export async function getGameRating(gameId: number): Promise<{ avg: number; count: number }> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("ratings")
    .select("stars")
    .eq("game_id", gameId);

  if (!data || data.length === 0) return { avg: 0, count: 0 };

  const sum = data.reduce((acc: number, r: { stars: number }) => acc + r.stars, 0);
  return {
    avg: Math.round((sum / data.length) * 10) / 10,
    count: data.length,
  };
}

/** Creates or changes this session's rating. Throws if it could not be saved. */
export async function rateGame(gameId: number, sessionId: string, stars: number): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("rate_game", {
    p_game_id: gameId,
    p_session_id: sessionId,
    p_stars: stars,
  });
  if (!error) return;
  if (!isMissingFunction(error)) throw error;

  // Fallback, see isMissingFunction()
  const { data: existing } = await supabase
    .from("ratings")
    .select("id")
    .eq("game_id", gameId)
    .eq("session_id", sessionId)
    .maybeSingle();

  const { error: writeError } = existing
    ? await supabase.from("ratings").update({ stars }).eq("id", existing.id)
    : await supabase
        .from("ratings")
        .insert({ game_id: gameId, session_id: sessionId, stars });
  if (writeError) throw writeError;
}

// ================================================================
// REVIEWS
// ================================================================

export async function getApprovedReviews(gameId: number): Promise<Review[]> {
  const supabase = await createClient();
  // Name the columns: the API roles may not read `email`, so "*" fails.
  const { data } = await supabase
    .from("reviews")
    .select("id, game_id, author, body, stars, status, created_at")
    .eq("game_id", gameId)
    .eq("status", "approved")
    .order("created_at", { ascending: false });

  return (data ?? []) as Review[];
}

/**
 * Pending reviews including the reviewer's email. Call requireAdmin() first;
 * the database returns no rows to anyone who is not an admin.
 */
export async function getPendingReviews(): Promise<{ reviews: AdminReview[]; total: number }> {
  const supabase = await createClient();
  let { data, count, error } = await supabase
    .rpc("get_reviews_for_admin", {}, { count: "exact" })
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  // Fallback, see isMissingFunction()
  if (error && isMissingFunction(error)) {
    ({ data, count, error } = await supabase
      .from("reviews")
      .select("*", { count: "exact" })
      .eq("status", "pending")
      .order("created_at", { ascending: false }));
  }
  if (error) throw new Error(`Loading pending reviews failed: ${error.message}`);

  return { reviews: (data ?? []) as AdminReview[], total: count ?? 0 };
}

// ================================================================
// REVIEW VOTES
// ================================================================

export async function getReviewVoteScores(
  reviewIds: number[]
): Promise<Record<number, number>> {
  if (reviewIds.length === 0) return {};

  const supabase = await createClient();
  const { data } = await supabase
    .from("review_votes")
    .select("review_id, vote")
    .in("review_id", reviewIds);

  const scores: Record<number, number> = {};
  for (const id of reviewIds) scores[id] = 0;

  if (data) {
    for (const row of data) {
      scores[row.review_id] = (scores[row.review_id] ?? 0) + row.vote;
    }
  }

  return scores;
}

/**
 * Creates or changes this session's vote; the same vote again removes it.
 * Throws if the vote could not be saved.
 */
export async function voteOnReview(
  reviewId: number,
  sessionId: string,
  vote: 1 | -1
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("vote_review", {
    p_review_id: reviewId,
    p_session_id: sessionId,
    p_vote: vote,
  });
  if (!error) return;
  if (!isMissingFunction(error)) throw error;

  // Fallback, see isMissingFunction()
  const { data: existing } = await supabase
    .from("review_votes")
    .select("id, vote")
    .eq("review_id", reviewId)
    .eq("session_id", sessionId)
    .maybeSingle();

  const votes = supabase.from("review_votes");
  const { error: writeError } = !existing
    ? await votes.insert({ review_id: reviewId, session_id: sessionId, vote })
    : existing.vote === vote
      ? await votes.delete().eq("id", existing.id)
      : await votes.update({ vote }).eq("id", existing.id);
  if (writeError) throw writeError;
}

// ================================================================
// GAME SUBMISSIONS (Admin)
// ================================================================

export async function getPendingSubmissions(): Promise<GameSubmission[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("game_submissions")
    .select("*")
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  return (data ?? []) as GameSubmission[];
}

// ================================================================
// COMMENTS
// ================================================================

export async function getComments(gameId: number): Promise<Comment[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("comments")
    .select("*")
    .eq("game_id", gameId)
    .order("created_at", { ascending: false });

  return (data ?? []) as Comment[];
}

export async function getBlogPostComments(blogPostId: number): Promise<Comment[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("comments")
    .select("*")
    .eq("blog_post_id", blogPostId)
    .order("created_at", { ascending: false });

  return (data ?? []) as Comment[];
}

// ================================================================
// NEWS
// ================================================================

export async function getNews(limit = 5): Promise<NewsItem[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("news")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  return (data ?? []) as NewsItem[];
}

export async function getAllNews(): Promise<NewsItem[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("news")
    .select("*")
    .order("created_at", { ascending: false });

  return (data ?? []) as NewsItem[];
}

// ================================================================
// BLOG POSTS
// ================================================================

export async function getBlogPosts(limit?: number): Promise<BlogPost[]> {
  const supabase = await createClient();
  let query = supabase
    .from("blog_posts")
    .select("*")
    .eq("status", "published")
    .order("published_at", { ascending: false });

  if (limit) query = query.limit(limit);

  const { data } = await query;
  return (data ?? []) as BlogPost[];
}

/** Null if there is no such published post. Throws on database errors, see getGames(). */
export async function getBlogPost(slug: string): Promise<BlogPost | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("blog_posts")
    .select("*")
    .eq("slug", slug)
    .eq("status", "published")
    .maybeSingle();

  if (error) throw error;
  return data as BlogPost | null;
}

export async function getBlogPostCount(): Promise<number> {
  const supabase = await createClient();
  const { count } = await supabase
    .from("blog_posts")
    .select("*", { count: "exact", head: true })
    .eq("status", "published");
  return count ?? 0;
}

// ================================================================
// SEARCH
// ================================================================

export async function searchGames(
  term: string,
  limit = 8
): Promise<{ id: number; name: string; sport: string | null; year: number | null; thumbnail_url: string | null }[]> {
  const supabase = await createClient();
  const pattern = quoteFilterValue(`%${term}%`);
  const { data } = await supabase
    .from("games")
    .select("id, name, sport, year, thumbnail_url")
    .or(`name.ilike.${pattern},publisher_name.ilike.${pattern}`)
    .order("name", { ascending: true })
    .limit(limit);

  return (data ?? []) as { id: number; name: string; sport: string | null; year: number | null; thumbnail_url: string | null }[];
}

// ================================================================
// STATS / AGGREGATE QUERIES
// ================================================================

export async function getGamesByDecade(): Promise<{ decade: string; count: number }[]> {
  const data = await fetchAllColumn<{ year: number }>("games", "year");
  const buckets: Record<string, number> = {};

  for (const row of data) {
    if (row.year && row.year > 0) {
      const decade = `${Math.floor(row.year / 10) * 10}s`;
      buckets[decade] = (buckets[decade] ?? 0) + 1;
    }
  }

  return Object.entries(buckets)
    .map(([decade, count]) => ({ decade, count }))
    .sort((a, b) => a.decade.localeCompare(b.decade));
}

export async function getComplexityDistribution(): Promise<{ complexity: string; count: number }[]> {
  const data = await fetchAllColumn<{ complexity: string }>("games", "complexity");
  const order = ["Simple", "Medium", "Complex", "Expert"];
  const counts: Record<string, number> = {};

  for (const row of data) {
    if (row.complexity && order.includes(row.complexity)) {
      counts[row.complexity] = (counts[row.complexity] ?? 0) + 1;
    }
  }

  return order
    .filter((c) => counts[c])
    .map((complexity) => ({ complexity, count: counts[complexity] }));
}

export async function getTopPublishers(limit = 15): Promise<{ publisher: string; count: number }[]> {
  const data = await fetchAllColumn<{ publisher_name: string }>("games", "publisher_name");
  const counts: Record<string, number> = {};

  for (const row of data) {
    if (row.publisher_name) {
      counts[row.publisher_name] = (counts[row.publisher_name] ?? 0) + 1;
    }
  }

  return Object.entries(counts)
    .map(([publisher, count]) => ({ publisher, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export async function getPlayerCountDistribution(): Promise<{ category: string; count: number }[]> {
  const supabase = await createClient();
  const BATCH = 1000;
  const rows: { recommended_player_count_min: number | null; recommended_player_count_max: number | null }[] = [];
  let offset = 0;

  while (true) {
    const { data } = await supabase
      .from("games")
      .select("recommended_player_count_min, recommended_player_count_max")
      .range(offset, offset + BATCH - 1);

    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < BATCH) break;
    offset += BATCH;
  }

  const buckets: Record<string, number> = { Solo: 0, "2 Players": 0, "3-4 Players": 0, "5+ Players": 0 };

  for (const row of rows) {
    const min = row.recommended_player_count_min;
    const max = row.recommended_player_count_max;
    if (min == null && max == null) continue;
    if ((min ?? 99) <= 1 && (max ?? 0) >= 1) buckets["Solo"]++;
    if ((min ?? 99) <= 2 && (max ?? 0) >= 2) buckets["2 Players"]++;
    if ((min ?? 99) <= 4 && (max ?? 0) >= 3) buckets["3-4 Players"]++;
    if ((max ?? 0) >= 5) buckets["5+ Players"]++;
  }

  return Object.entries(buckets).map(([category, count]) => ({ category, count }));
}

export async function getYearRange(): Promise<{ min: number | null; max: number | null }> {
  const supabase = await createClient();

  const [{ data: minData }, { data: maxData }] = await Promise.all([
    supabase.from("games").select("year").not("year", "is", null).order("year", { ascending: true }).limit(1),
    supabase.from("games").select("year").not("year", "is", null).order("year", { ascending: false }).limit(1),
  ]);

  return {
    min: minData?.[0]?.year ?? null,
    max: maxData?.[0]?.year ?? null,
  };
}
