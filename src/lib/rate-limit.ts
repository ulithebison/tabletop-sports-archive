import type { NextRequest } from "next/server";

/**
 * Simple per-IP rate limit, kept in memory (resets on server restart).
 * It only slows down requests to our own API routes. It does not cover calls
 * made directly to Supabase with the public key.
 *
 * Create one limiter per route at module level. Calling it counts the request
 * and returns false once the limit is exceeded.
 */
export function createRateLimiter(max: number, windowMs: number) {
  const entries = new Map<string, { count: number; resetAt: number }>();

  return function isAllowed(req: NextRequest): boolean {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const now = Date.now();
    const entry = entries.get(ip);

    if (entry && now < entry.resetAt) {
      entry.count++;
      return entry.count <= max;
    }

    // Drop expired entries now and then, so the map can't grow forever
    if (entries.size >= 1000) {
      for (const [key, { resetAt }] of entries) {
        if (now >= resetAt) entries.delete(key);
      }
    }
    entries.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  };
}
