import { NextResponse } from "next/server";
import {
  dataSource,
  getOhlcv,
  isSolAddress,
  type OhlcvTimeframe,
} from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// GET /api/cg/ohlcv?pool=<pool address>&timeframe=minute|hour|day
// Candlesticks for the token detail chart. Kept separate from /detail so a
// timeframe switch does not re-fetch pool info, holders and trades.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const poolAddress = (url.searchParams.get("pool") ?? "").trim();
  const tfParam = url.searchParams.get("timeframe") ?? "minute";
  const timeframe: OhlcvTimeframe =
    tfParam === "hour" || tfParam === "day" ? tfParam : "minute";

  if (!isSolAddress(poolAddress)) {
    return NextResponse.json(
      { error: "A valid Solana pool address is required (?pool=)." },
      { status: 400 },
    );
  }

  try {
    const { candles, cached, stale } = await getOhlcv(poolAddress, timeframe);
    return NextResponse.json({
      pool: poolAddress,
      timeframe,
      candles,
      fetchedAt: new Date().toISOString(),
      source: dataSource(),
      cached,
      stale,
    });
  } catch (err) {
    console.error("[/api/cg/ohlcv]", err);
    return NextResponse.json(
      { error: "CoinGecko upstream unavailable. Please retry in a moment." },
      { status: 502 },
    );
  }
}
