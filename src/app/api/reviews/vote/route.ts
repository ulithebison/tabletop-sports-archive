import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getReviewVoteScores, voteOnReview } from "@/lib/queries";

const COOKIE_NAME = "vote_session";

async function getOrCreateSession(): Promise<string> {
  const cookieStore = await cookies();
  const existing = cookieStore.get(COOKIE_NAME)?.value;
  if (existing) return existing;

  const id = crypto.randomUUID();
  cookieStore.set(COOKIE_NAME, id, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 365, // 1 year
    path: "/",
  });
  return id;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const reviewId = Number(body.review_id);
    const vote = Number(body.vote);

    if (!reviewId || (vote !== 1 && vote !== -1)) {
      return NextResponse.json(
        { error: "Invalid review_id or vote (must be 1 or -1)" },
        { status: 400 }
      );
    }

    const sessionId = await getOrCreateSession();
    await voteOnReview(reviewId, sessionId, vote);

    // Return updated score
    const { [reviewId]: score } = await getReviewVoteScores([reviewId]);

    return NextResponse.json({ success: true, score });
  } catch {
    return NextResponse.json(
      { error: "Failed to process vote" },
      { status: 500 }
    );
  }
}
