import { NextResponse } from "next/server";
import { dataSource, getTokenPrices, isSolAddress } from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SOL_MINT = "So11111111111111111111111111111111111111112";

// GET /api/cg/prices?mints=<mint1,mint2,...> (max 20)
// Batch price refresh for open paper positions (F3) + the SOL/USD price the
// engine uses to size orders in SOL. 20s server-side TTL keeps the keyless
// tier inside its budget: one batched call instead of one per position.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const raw = (url.searchParams.get("mints") ?? "").trim();
  if (!raw) {
    return NextResponse.json(
      { error: "At least one token mint is required (?mints=a,b)." },
      { status: 400 },
    );
  }
  const mints = raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
  if (mints.length > 20) {
    return NextResponse.json(
      { error: "At most 20 mints per request." },
      { status: 400 },
    );
  }
  if (mints.some((m) => !isSolAddress(m))) {
    return NextResponse.json(
      { error: "One or more mints are not valid Solana addresses." },
      { status: 400 },
    );
  }

  try {
    const res = await getTokenPrices(mints);
    // The SOL price is the unit the paper bank is denominated in; surface it
    // explicitly so the client never has to guess which entry it is.
    const sol = res.prices.find((p) => p.mint === SOL_MINT)?.priceUsd ?? null;
    return NextResponse.json({
      prices: res.prices,
      solPriceUsd: sol,
      fetchedAt: new Date().toISOString(),
      source: dataSource(),
      cached: res.cached,
      stale: res.stale,
    });
  } catch (err) {
    console.error("[/api/cg/prices]", err);
    return NextResponse.json(
      { error: "CoinGecko upstream unavailable. Please retry in a moment." },
      { status: 502 },
    );
  }
}
