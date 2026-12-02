import { NextResponse } from "next/server";
import { dataSource, getPools, type FeedKind } from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/cg/pools?feed=fresh|trending&page=1
// Server-side proxy: the CoinGecko key (if set) never leaves the server.
// Responses are cached server-side for 30s; the client polls at most every 30s.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const feedParam = url.searchParams.get("feed");
  const feed: FeedKind = feedParam === "fresh" ? "fresh" : "trending";
  const page = parseInt(url.searchParams.get("page") ?? "1", 10) || 1;

  try {
    const { pools, cached, stale } = await getPools(feed, page);
    return NextResponse.json({
      feed,
      page,
      pools,
      fetchedAt: new Date().toISOString(),
      source: dataSource(),
      cached,
      stale,
    });
  } catch (err) {
    console.error("[/api/cg/pools]", err);
    return NextResponse.json(
      { error: "CoinGecko upstream unavailable. Please retry in a moment." },
      { status: 502 },
    );
  }
}
