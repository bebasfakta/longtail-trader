import { NextResponse } from "next/server";
import {
  dataSource,
  getPool,
  getPoolTrades,
  getTokenInfo,
  getTopHolders,
  isSolAddress,
} from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/cg/detail?pool=<pool address>&mint=<token mint>
// One call for the whole token detail view: pool data, token info
// (mint/freeze authority, GT scores), top holders, recent trades.
// Each section is fetched independently — if a section's upstream endpoint
// is unavailable on the current tier (e.g. top_holders on the keyless tier),
// that section comes back null/unavailable instead of failing the page.
// The pool itself is required: if it cannot be loaded, the route 502s.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const poolAddress = (url.searchParams.get("pool") ?? "").trim();
  let mint = (url.searchParams.get("mint") ?? "").trim();

  if (!isSolAddress(poolAddress)) {
    return NextResponse.json(
      { error: "A valid Solana pool address is required (?pool=)." },
      { status: 400 },
    );
  }
  if (mint && !isSolAddress(mint)) {
    return NextResponse.json(
      { error: "Invalid token mint address (?mint=)." },
      { status: 400 },
    );
  }

  try {
    const poolRes = await getPool(poolAddress);
    if (!poolRes.pool) {
      return NextResponse.json(
        { error: "Pool not found." },
        { status: 404 },
      );
    }
    if (!mint) mint = poolRes.pool.mint;

    const [infoRes, holdersRes, tradesRes] = await Promise.allSettled([
      getTokenInfo(mint),
      getTopHolders(mint),
      getPoolTrades(poolAddress, mint),
    ]);

    const info =
      infoRes.status === "fulfilled" ? infoRes.value.info : null;
    const holders =
      holdersRes.status === "fulfilled"
        ? holdersRes.value
        : { holders: null, unavailable: true, cached: false, stale: false };
    const trades =
      tradesRes.status === "fulfilled" ? tradesRes.value.trades : [];

    return NextResponse.json({
      pool: poolRes.pool,
      info,
      infoUnavailable: infoRes.status === "rejected",
      topHolders: holders.holders,
      topHoldersUnavailable: holders.unavailable,
      trades,
      tradesUnavailable: tradesRes.status === "rejected",
      fetchedAt: new Date().toISOString(),
      source: dataSource(),
      cached: poolRes.cached,
      stale: poolRes.stale,
    });
  } catch (err) {
    console.error("[/api/cg/detail]", err);
    return NextResponse.json(
      { error: "CoinGecko upstream unavailable. Please retry in a moment." },
      { status: 502 },
    );
  }
}
