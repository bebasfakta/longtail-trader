// Live verification for the F3 paper engine (dev-only, not shipped logic).
// Usage: start the dev server (`npm run dev`), then:
//   node scripts/verify-paper-roundtrip.mts [baseUrl]
// Pulls a REAL token from the live trending feed through the app's own
// proxy routes, then runs the pure engine against those live values:
// buy -> sell round-trip, guard rejection, stale-close haircut, reset,
// Wilson CI sanity. Prints PASS/FAIL and exits non-zero on failure.
// Deliberately slow (one request at a time, sleeps between calls) to stay
// inside the keyless tier budget.
import {
  activateLedger,
  buy,
  computeStats,
  createLedger,
  isStale,
  lastMinuteVolumeUsd,
  lastTradeAt,
  resetBank,
  sell,
  wilsonCI,
  SOL_MINT,
} from "../lib/paper.ts";

const BASE = process.argv[2] ?? "http://localhost:3000";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Minimal shapes of the app's own proxy responses (the script only reads
// the fields it asserts on).
interface FeedPool {
  mint: string;
  symbol: string;
  poolAddress: string;
  priceUsd: number | null;
  tradesM5: number;
  volumeH24Usd: number | null;
}
interface FeedApi {
  pools: FeedPool[];
  source: string;
}
interface TapeTradeApi {
  timestamp: string;
  volumeUsd: number | null;
}
interface DetailApi {
  pool: unknown;
  trades: TapeTradeApi[];
}
interface PricesApi {
  solPriceUsd: number | null;
  prices: { mint: string; priceUsd: number | null }[];
}

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`);
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.json() as Promise<T>;
}

async function main() {
  console.log(`Base: ${BASE}\n`);

  // 1. Live trending feed through the app proxy.
  const feed = await getJson<FeedApi>("/api/cg/pools?feed=trending&page=1");
  check("trending feed returns pools", Array.isArray(feed.pools) && feed.pools.length > 0, `${feed.pools?.length ?? 0} pools, source=${feed.source}`);
  await sleep(1000);

  // SOL price first — the guard sizes orders against it.
  const solOnly = await getJson<PricesApi>(`/api/cg/prices?mints=${SOL_MINT}`);
  const solPrice = solOnly.solPriceUsd;
  check("prices route returns SOL price", typeof solPrice === "number" && solPrice > 0, `SOL $${solPrice}`);
  if (typeof solPrice !== "number") throw new Error("SOL price missing");
  await sleep(1000);

  // Pick a pool with a LIVE minute: candidates sorted by 5m trades, try
  // each one's detail until one has enough last-minute volume for a small
  // order (>= 2 x 0.05 SOL). A token with no trade in the last 60s is
  // correctly un-buyable — the guard is supposed to reject it.
  const candidates = feed.pools
    .filter((p) => p.priceUsd && p.priceUsd > 0 && p.tradesM5 > 0 && (p.volumeH24Usd ?? 0) > 1000)
    .sort((a, b) => b.tradesM5 - a.tradesM5)
    .slice(0, 4);
  let pool: FeedPool | null = null;
  let detail: DetailApi | null = null;
  let lmVol: number | null = null;
  let lastTrade: string | null = null;
  for (const cand of candidates) {
    const d = await getJson<DetailApi>(`/api/cg/detail?pool=${cand.poolAddress}&mint=${cand.mint}`);
    const v = lastMinuteVolumeUsd(d.trades);
    await sleep(1000);
    if (v !== null && v >= 2 * 0.05 * solPrice) {
      pool = cand;
      detail = d;
      lmVol = v;
      lastTrade = lastTradeAt(d.trades);
      break;
    }
    console.log(`  candidate ${cand.symbol}: last-minute volume $${(v ?? 0).toFixed(2)} — too thin, trying next`);
  }
  if (!pool || !detail) {
    console.log("SKIP  no pool in this snapshot had a live minute — the guard would (correctly) reject every buy. Re-run in a minute.");
    process.exit(0);
  }
  console.log(`Token: ${pool.symbol} (${pool.mint.slice(0, 8)}…), price $${pool.priceUsd}, 5m trades ${pool.tradesM5}, 24h vol $${pool.volumeH24Usd}`);
  check("detail returns pool + trades", !!detail.pool && Array.isArray(detail.trades), `${detail.trades.length} trades on tape`);

  // 3. Batch prices (token + SOL) through the new /api/cg/prices route.
  const prices = await getJson<PricesApi>(`/api/cg/prices?mints=${SOL_MINT},${pool.mint}`);
  const tokenPrice = prices.prices?.find((p) => p.mint === pool.mint)?.priceUsd ?? null;
  check("prices route returns token price", typeof tokenPrice === "number" && tokenPrice > 0, `$${tokenPrice}`);
  if (typeof tokenPrice !== "number") {
    throw new Error("Live token price missing — cannot run the engine round-trip");
  }
  await sleep(1000);

  // 4. Engine: activate -> buy -> sell round-trip with live values.
  console.log(`Last-minute volume: ${lmVol === null ? "unknown (empty tape)" : `$${lmVol.toFixed(2)}`}, last trade: ${lastTrade ?? "none"}`);

  let ledger = createLedger("TestWallet1111111111111111111111111111111111");
  check("fresh ledger: 10 SOL bank", ledger.balanceSol === 10 && ledger.positions.length === 0);
  const unactivated = buy(ledger, {
    mint: pool.mint, symbol: pool.symbol, poolAddress: pool.poolAddress,
    quotedPriceUsd: tokenPrice, solPriceUsd: solPrice, sizeSol: 0.1,
    reason: "test", lastMinuteVolumeUsd: lmVol,
  });
  check("buy before activation is rejected", !unactivated.ok);

  ledger = activateLedger(ledger, "test-signature-base58");
  check("activation recorded", ledger.activated && ledger.journal.length === 1);

  // Size the buy so the guard can pass: at most half the last-minute volume.
  let sizeSol = 0.1;
  if (lmVol !== null && lmVol > 0) {
    const maxByGuard = lmVol / 2 / solPrice;
    if (maxByGuard < sizeSol) sizeSol = Math.max(0.01, Math.floor(maxByGuard * 100) / 100);
  }
  const buyRes = buy(ledger, {
    mint: pool.mint, symbol: pool.symbol, poolAddress: pool.poolAddress,
    quotedPriceUsd: tokenPrice, solPriceUsd: solPrice, sizeSol,
    reason: "live round-trip test", lastMinuteVolumeUsd: lmVol,
  });
  check("live buy fills", buyRes.ok, buyRes.ok ? `size ${buyRes.receipt.sizeSol} SOL, tokens ${buyRes.receipt.tokenAmount.toFixed(0)}, exec $${buyRes.receipt.execPriceUsd}` : buyRes.error);
  if (!buyRes.ok) throw new Error("buy failed, cannot continue round-trip");
  ledger = buyRes.state;
  check("balance debited", Math.abs(ledger.balanceSol - (10 - sizeSol)) < 1e-9, `balance ${ledger.balanceSol}`);
  check("position open", ledger.positions.length === 1);

  const posId = ledger.positions[0].id;
  const sellRes = sell(ledger, {
    positionId: posId, quotedPriceUsd: tokenPrice, solPriceUsd: solPrice,
    lastTradeAt: lastTrade, reason: "live round-trip test close",
  });
  check("live sell fills", sellRes.ok, sellRes.ok ? `received ${sellRes.receipt.sizeSol.toFixed(4)} SOL, realised ${sellRes.receipt.realisedPnlSol!.toFixed(4)} SOL${sellRes.receipt.haircutApplied ? " (haircut applied)" : ""}` : sellRes.error);
  if (!sellRes.ok) throw new Error("sell failed");
  ledger = sellRes.state;
  check("position closed", ledger.positions.length === 0);
  check("journal has buy + sell + activate", ledger.journal.length === 3);

  const stats = computeStats(ledger, {
    [pool.mint]: { priceUsd: tokenPrice, lastTradeAt: lastTrade },
  }, solPrice);
  check("stats: 1 closed trade, realised PnL set", stats.closedTrades === 1 && Number.isFinite(stats.realisedPnlSol), `realised ${stats.realisedPnlSol.toFixed(4)} SOL, win rate ${stats.winRate}, n=${stats.closedTrades}`);
  check("stats: win-rate CI present with n=1", stats.winRateCiLow !== null && stats.winRateCiHigh !== null, `CI ${(stats.winRateCiLow! * 100).toFixed(0)}–${(stats.winRateCiHigh! * 100).toFixed(0)}%`);
  check("stats: max drawdown >= 0", stats.maxDrawdownSol >= 0, `${stats.maxDrawdownSol.toFixed(4)} SOL`);

  // 5. Guard rejection: find a THIN pool (few 5m trades) and place an order
  // the guard must reject — size above last-minute-volume / (2 x SOL price),
  // but still inside the paper balance. A liquid token cannot trigger the
  // guard with a 10 SOL bank, so the thin pool is what makes this testable.
  const thin = feed.pools.find(
    (p) => p.mint !== pool.mint && p.priceUsd && p.priceUsd > 0 && p.tradesM5 > 0 && p.tradesM5 <= 5,
  );
  if (!thin) {
    console.log("SKIP  guard test — no thin pool in this feed snapshot");
  } else {
    await sleep(1000);
    const thinDetail = await getJson<DetailApi>(`/api/cg/detail?pool=${thin.poolAddress}&mint=${thin.mint}`);
    const lmVolThin = lastMinuteVolumeUsd(thinDetail.trades);
    const threshold = (lmVolThin ?? 0) / (2 * solPrice); // max size (SOL) the guard allows
    const guardSize = Math.min(ledger.balanceSol - 0.1, threshold * 2 + 0.05);
    console.log(`Thin pool: ${thin.symbol}, last-minute volume $${(lmVolThin ?? 0).toFixed(2)}, guard allows up to ${threshold.toFixed(4)} SOL, testing ${guardSize.toFixed(4)} SOL`);
    if (guardSize <= threshold) {
      console.log("SKIP  guard test — balance too small to exceed the guard on this pool");
    } else {
      const huge = buy(ledger, {
        mint: thin.mint, symbol: thin.symbol, poolAddress: thin.poolAddress,
        quotedPriceUsd: thin.priceUsd, solPriceUsd: solPrice, sizeSol: guardSize,
        reason: "guard test", lastMinuteVolumeUsd: lmVolThin,
      });
      check("guard rejects oversized order on thin pool", !huge.ok, huge.ok ? "filled (BAD)" : huge.error.slice(0, 100));
    }
    await sleep(1000);
  }

  // 6. Stale-close haircut: last trade 30 min ago -> 20% haircut, explicit.
  const buy2 = buy(ledger, {
    mint: pool.mint, symbol: pool.symbol, poolAddress: pool.poolAddress,
    quotedPriceUsd: tokenPrice, solPriceUsd: solPrice, sizeSol: 0.05,
    reason: "haircut test", lastMinuteVolumeUsd: null, // guard skipped on purpose
  });
  check("second buy fills (guard skipped, tape unknown)", buy2.ok);
  if (buy2.ok) {
    const staleTrade = new Date(Date.now() - 30 * 60_000).toISOString();
    check("30-min-old trade is stale", isStale(staleTrade));
    const sell2 = sell(buy2.state, {
      positionId: buy2.state.positions[0].id, quotedPriceUsd: tokenPrice,
      solPriceUsd: solPrice, lastTradeAt: staleTrade, reason: "haircut test close",
    });
    check("stale sell applies 20% haircut", sell2.ok && sell2.receipt.haircutApplied && sell2.receipt.haircutUsd > 0,
      sell2.ok ? `haircut $${sell2.receipt.haircutUsd.toFixed(2)}` : sell2.error);
    ledger = sell2.ok ? sell2.state : buy2.state;
  }

  // 7. Reset: bank restored, positions discarded, journal keeps history.
  const reset = resetBank(ledger);
  check("reset restores 10 SOL bank", reset.balanceSol === 10 && reset.positions.length === 0);
  check("reset is logged in the journal", reset.journal.some((e) => e.kind === "reset"));
  const statsAfterReset = computeStats(reset, {}, solPrice);
  check("stats restart after reset", statsAfterReset.closedTrades === 0 && statsAfterReset.realisedPnlSol === 0);

  // 8. Wilson CI sanity (pure math).
  const ci = wilsonCI(1, 1);
  check("Wilson CI for 1/1 is wide, not 100%", !!ci && ci.low < 0.3 && ci.high === 1, ci ? `${(ci.low * 100).toFixed(0)}–${(ci.high * 100).toFixed(0)}%` : "null");
  const ci2 = wilsonCI(50, 100);
  check("Wilson CI for 50/100 is ~40–60%", !!ci2 && ci2.low > 0.35 && ci2.high < 0.65, ci2 ? `${(ci2.low * 100).toFixed(0)}–${(ci2.high * 100).toFixed(0)}%` : "null");

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("ERROR", e);
  process.exit(1);
});
