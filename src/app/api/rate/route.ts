import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { randomUUID } from "crypto";
import { getGameRating, rateGame } from "@/lib/queries";
import { createRateLimiter } from "@/lib/rate-limit";

const isAllowed = createRateLimiter(30, 5 * 60 * 1000); // 30 per 5 minutes

export async function POST(req: NextRequest) {
  if (!isAllowed(req)) {
    return NextResponse.json(
      { error: "Too many ratings. Please wait a few minutes." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const gameId = Number(body.game_id);
    const stars = Number(body.stars);

    if (!Number.isInteger(gameId) || gameId < 1 || !Number.isInteger(stars) || stars < 1 || stars > 5) {
      return NextResponse.json({ error: "Invalid data" }, { status: 400 });
    }

    // Get or create session ID from cookie
    const cookieStore = await cookies();
    const sessionId = cookieStore.get("rating_session")?.value || randomUUID();

    await rateGame(gameId, sessionId, stars);

    // Get updated average
    const { avg, count } = await getGameRating(gameId);

    const response = NextResponse.json({ success: true, avg, count });

    // Set session cookie (1 year)
    response.cookies.set("rating_session", sessionId, {
      maxAge: 60 * 60 * 24 * 365,
      httpOnly: true,
      sameSite: "lax",
    });

    return response;
  } catch {
    return NextResponse.json({ error: "Failed to save rating" }, { status: 500 });
  }
}
