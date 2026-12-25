# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev      # Start dev server on http://localhost:3000
npm run build    # Production build (run this to verify no TS/lint errors)
npm run lint     # ESLint via next lint
npm run start    # Start production server (after build)
```

There are no tests. `npm run build` is the primary verification step.

## Stack

- **Next.js 15** (App Router) + **TypeScript** + **Tailwind CSS 3** + **shadcn/ui** (Radix primitives)
- **Supabase** (`@supabase/ssr`) — postgres + auth; project: `hfbkmqzffrletmqwzvme.supabase.co`
- **Deploy**: Hetzner server via Coolify (Railpack build), Supabase Cloud free tier
- Path alias: `@/` maps to `src/`

## Architecture

### Server / Client Component Split
All data-fetching pages are React Server Components. Client components (`"use client"`) are used only where interactivity is required (filters, rating widget, review form). The `<Suspense>` wrapper is used around client components embedded in server pages.

### Supabase Clients
- `src/lib/supabase/server.ts` — RSC/Route Handler client (uses `@supabase/ssr` + cookies)
- `src/lib/supabase/client.ts` — browser client (singleton)
- **Always import the server client in RSCs and API routes; never import it in client components.**

### Query Layer
All Supabase queries are centralized in `src/lib/queries.ts`. Add new queries there rather than inline in pages.

Key gotcha: `sport` and `type` columns in the DB store **semicolon-separated values** (e.g. `"Baseball; Football"`). `getSports()` / `getTypes()` split these client-side to count correctly. `getGames()` uses `.or()` with `ilike` patterns to filter across semicolons. Multi-select in the URL uses **comma-separated values** (`?sport=Baseball,Basketball`).

### Routing
| Pattern | Notes |
|---|---|
| `/games` | `dynamic = "force-dynamic"` — all filters via URL search params |
| `/games/[id]` | Rendered per request (reading cookies makes it dynamic, despite `revalidate = 3600`); each render adds 1 view via `incrementViewCount()`. `POST /api/views/[id]` does the same but nothing in the app calls it: don't add a caller, views would count twice |
| `/browse/sport/[sport]` | Static-ish, reads single sport param |
| `/admin/*` | Admins only, via `requireAdmin()` in every page, layout and server action (except `/admin/login`) |

**No `loading.tsx` at the root or above public pages.** It makes the server send a "Loading…" shell first: content arrives in a hidden div, unknown games return 200 instead of 404, and Google misses the canonical. Use a local `<Suspense>` instead; under `/fdf` or `/admin` a `loading.tsx` is fine. `htmlLimitedBots` in `next.config.ts` keeps metadata in `<head>` and belongs to the same fix.

### Admin Auth
An admin is a signed-in user whose ID is in the `public.admins` table. Being signed in is not enough. There is no middleware; access is enforced twice:

- **Code**: `requireAdmin()` in `src/lib/supabase/require-admin.ts` (`auth.getUser()` + `is_admin()` RPC) returns `{ supabase, user }` or redirects to `/admin/login`. Call it first in every page and layout under `src/app/admin/(authenticated)/` and in every admin server action, including inline ones. The layout check does not protect pages or actions.
- **Database**: RLS policies for admin reads and writes require `(SELECT public.is_admin())`, see `docs/supabase-admin-migration.sql`. Never add a policy that gives `authenticated` admin rights with `USING (true)`: policies are combined with OR.

`/admin/login` is outside the `(authenticated)` group and must not call `requireAdmin()` (redirect loop). Admins are added by hand in the Supabase SQL Editor; this repo is public, so never commit a real user ID.

### Community Writes
Visitors can't write to `game_views`, `ratings` and `review_votes` directly, only through database functions (`docs/supabase-community-migration.sql`), called from `src/lib/queries.ts`: `increment_game_view()`, `rate_game()`, `vote_review()`.

- Session IDs (cookies `rating_session`, `vote_session`) work like passwords. Never select or return `session_id`.
- On `ratings`, `review_votes` and `reviews` only some columns are readable. Always name the columns: `select("*")` fails, also for admins and with `count`. A new column needs a `GRANT SELECT (column)`.
- `reviews.email` is readable by admins only, via `getPendingReviews()` → `get_reviews_for_admin()`.
- Blocks marked "Fallback" in `queries.ts` only serve a database without this migration. Remove them, with `isMissingFunction()`, once it has run on the live database.

### Pages Layout
Root layout (`src/app/layout.tsx`) wraps all pages with `<Header>` and `<Footer>` and loads Google Fonts as CSS variables.

## Key Paths

| Purpose | Path |
|---|---|
| TypeScript types | `src/lib/types.ts` |
| All Supabase queries | `src/lib/queries.ts` |
| Design tokens (CSS vars) | `docs/design/design-tokens.css` |
| Filters sidebar (client) | `src/components/games/GameFilters.tsx` |
| Game detail mockup | `docs/design/game-detail-mockup.html` |

## Database

**`games` table** (6808 rows, source = `"bgg"` or `"manual"`): `id`, `name`, `sport`, `type`, `year`, `complexity` (`"Simple"/"Medium"/"Complex"/"Expert"`), `playtime`, `players`, `recommended_player_count_min/max`, `thumbnail_url`, `image_url`, `video_url`, `download_1/2/3_name/url`, `average_rating`, `bgg_url`, `publisher_name`, `publisher_website`, `description`, plus many BGG stat fields.

**Community tables** (created via `docs/supabase-migrations.sql` and `docs/supabase-review-votes-migration.sql`): `game_views`, `ratings`, `reviews`, `review_votes`, `game_submissions`, `comments`, `news`. Community content (`reviews`, `game_submissions`) uses `status: "pending" | "approved" | "rejected"` — starts pending, approved via admin.

**Pagination**: 48 games per page, server-side via Supabase `.range()`. Never fetch all 6k+ games to the client.

## Design System — "The Press Box"

- **Colors**: warm ink background `#0d0b08`, gold accent `#d4a843`; Tailwind extended colors: `ink-*`, `gold-*`, `ember-*`
- **Fonts**: Oswald (headings), Inter (body), DM Mono (stats/numbers), Lora (descriptions) — loaded as CSS vars `--font-oswald`, `--font-inter`, `--font-dm-mono`, `--font-lora`
- **CSS variables**: defined in `docs/design/design-tokens.css`, merged into `src/app/globals.css`. Use `var(--color-*)` for colors in inline styles where Tailwind classes don't cover the token.
- **Key utility classes**: `.pb-card`, `.accent-rule`, `.section-label`, `.sport-badge`
- **Dark mode**: default is dark; `:root` in `globals.css` is the dark theme. `data-theme` attribute on `<html>` toggled via localStorage.

## Conventions

- URL IDs are **numeric** (`/games/123`), no slugs
- Image CDN: `cf.geekdo-images.com` (configured in `next.config.*`)
- New DB tables → Supabase SQL editor only (no ORM migrations)
- The service role key bypasses all policies. It is only for the local import script (`scripts/bgg_pipeline/`, git-ignored) and belongs in that folder's `.env`, never in the web app
- Use `next/image` for all game images
- ISR pages export `export const revalidate = 3600`
- Dynamic pages (with user-specific filters) export `export const dynamic = "force-dynamic"`
