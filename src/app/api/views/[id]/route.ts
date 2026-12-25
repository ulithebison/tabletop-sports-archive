import { NextRequest, NextResponse } from "next/server";
import { incrementViewCount } from "@/lib/queries";
import { createRateLimiter } from "@/lib/rate-limit";

const isAllowed = createRateLimiter(60, 5 * 60 * 1000); // 60 per 5 minutes

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!isAllowed(req)) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;
  const gameId = Number(id);

  if (!Number.isInteger(gameId) || gameId < 1) {
    return NextResponse.json({ error: "Invalid game ID" }, { status: 400 });
  }

  try {
    await incrementViewCount(gameId);
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Failed to track view" }, { status: 500 });
  }
}
