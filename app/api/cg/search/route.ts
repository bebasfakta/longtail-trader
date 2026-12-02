import { NextResponse } from "next/server";
import { dataSource, searchPools } from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/cg/search?q=bonk
// Server-side proxy for pool search (token name, symbol, or mint address).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) {
    return NextResponse.json(
      { error: "Search query must be at least 2 characters." },
      { status: 400 },
    );
  }

  try {
    const { pools, cached, stale } = await searchPools(q);
    return NextResponse.json({
      query: q,
      pools,
      fetchedAt: new Date().toISOString(),
      source: dataSource(),
      cached,
      stale,
    });
  } catch (err) {
    console.error("[/api/cg/search]", err);
    return NextResponse.json(
      { error: "CoinGecko upstream unavailable. Please retry in a moment." },
      { status: 502 },
    );
  }
}
