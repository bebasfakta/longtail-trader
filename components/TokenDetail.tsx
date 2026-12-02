"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import PriceChart from "@/components/PriceChart";
import PaperTrading from "@/components/PaperTrading";
import type {
  Candle,
  DataSource,
  OhlcvTimeframe,
  PoolRow,
  TokenInfo,
  TopHolder,
  Trade,
} from "@/lib/coingecko";
import {
  dexLabel,
  fmtAge,
  fmtPct,
  fmtPrice,
  fmtTime,
  fmtUsd,
  shortAddr,
} from "@/lib/format";

interface DetailResponse {
  pool: PoolRow;
  info: TokenInfo | null;
  infoUnavailable: boolean;
  topHolders: TopHolder[] | null;
  topHoldersUnavailable: boolean;
  trades: Trade[];
  tradesUnavailable: boolean;
  fetchedAt: string;
  source: DataSource;
  cached: boolean;
  stale: boolean;
}

interface OhlcvResponse {
  pool: string;
  timeframe: OhlcvTimeframe;
  candles: Candle[];
  fetchedAt: string;
  source: DataSource;
  cached: boolean;
  stale: boolean;
}

type ChipTone = "green" | "amber" | "red" | "grey";

const TONE_CLASSES: Record<ChipTone, string> = {
  green: "border-emerald-500/40 bg-emerald-500/10",
  amber: "border-amber-500/40 bg-amber-500/10",
  red: "border-rose-500/40 bg-rose-500/10",
  grey: "border-zinc-700 bg-zinc-800/50",
};

const TONE_DOT: Record<ChipTone, string> = {
  green: "bg-emerald-400",
  amber: "bg-amber-400",
  red: "bg-rose-400",
  grey: "bg-zinc-500",
};

function RiskChip({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  tone: ChipTone;
}) {
  return (
    <div className={`rounded-lg border p-3 ${TONE_CLASSES[tone]}`}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-300">
        <span className={`inline-block h-2 w-2 rounded-full ${TONE_DOT[tone]}`} />
        {label}
      </div>
      <div className="mt-1 font-mono text-sm font-semibold text-zinc-100">
        {value}
      </div>
      {note && <div className="mt-0.5 text-xs leading-snug text-zinc-400">{note}</div>}
    </div>
  );
}

function ChangeCell({ value }: { value: number | null }) {
  if (value === null) return <span className="text-zinc-500">—</span>;
  const cls =
    value > 0 ? "text-emerald-400" : value < 0 ? "text-rose-400" : "text-zinc-400";
  return <span className={cls}>{fmtPct(value)}</span>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-0.5 truncate font-mono text-sm font-semibold text-zinc-100">
        {value}
      </div>
    </div>
  );
}

function authorityChip(
  label: string,
  value: string | null,
  goodWhen: string,
): { value: string; note: string; tone: ChipTone } {
  if (value === null || value === undefined) {
    return { value: "Unknown", note: "Not reported by the API.", tone: "grey" };
  }
  const v = value.toLowerCase();
  if (v === goodWhen) {
    return {
      value: "No",
      note:
        label === "Mint authority"
          ? "No mint authority — supply cannot be inflated by minting."
          : "No freeze authority — holders cannot be frozen out.",
      tone: "green",
    };
  }
  if (v === "yes") {
    return {
      value: "Yes",
      note:
        label === "Mint authority"
          ? "An authority can still mint new tokens."
          : "An authority can freeze holder accounts.",
      tone: "red",
    };
  }
  return { value, note: "Reported value, not a yes/no.", tone: "amber" };
}

export default function TokenDetail({ mint }: { mint: string }) {
  const searchParams = useSearchParams();
  const poolAddress = searchParams.get("pool") ?? "";

  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [ohlcvFetchedAt, setOhlcvFetchedAt] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<OhlcvTimeframe>("minute");
  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<DataSource | null>(null);
  const [isStale, setIsStale] = useState(false);

  const fetchDetail = useCallback(async () => {
    const res = await fetch(
      `/api/cg/detail?pool=${encodeURIComponent(poolAddress)}&mint=${encodeURIComponent(mint)}`,
    );
    const json = (await res.json()) as DetailResponse & { error?: string };
    if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
    setDetail(json);
    setSource(json.source);
    setIsStale(json.stale);
  }, [poolAddress, mint]);

  const fetchOhlcv = useCallback(async (tf: OhlcvTimeframe) => {
    setChartLoading(true);
    try {
      const res = await fetch(
        `/api/cg/ohlcv?pool=${encodeURIComponent(poolAddress)}&timeframe=${tf}`,
      );
      const json = (await res.json()) as OhlcvResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
      setCandles(json.candles);
      setOhlcvFetchedAt(json.fetchedAt);
    } catch {
      setCandles([]);
    } finally {
      setChartLoading(false);
    }
  }, [poolAddress]);

  // Initial load.
  useEffect(() => {
    if (!poolAddress) {
      setLoading(false);
      setError("No pool address given — open a token from the discovery feed.");
      return;
    }
    setLoading(true);
    setError(null);
    Promise.all([fetchDetail(), fetchOhlcv(timeframe)])
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load token."))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolAddress, mint]);

  // Auto-refresh detail every 30s, candles every 60s.
  useEffect(() => {
    if (!poolAddress) return;
    const d = setInterval(() => void fetchDetail().catch(() => {}), 30_000);
    const c = setInterval(() => void fetchOhlcv(timeframe), 60_000);
    return () => {
      clearInterval(d);
      clearInterval(c);
    };
  }, [poolAddress, fetchDetail, fetchOhlcv, timeframe]);

  const onTimeframeChange = useCallback(
    (tf: OhlcvTimeframe) => {
      setTimeframe(tf);
      void fetchOhlcv(tf);
    },
    [fetchOhlcv],
  );

  const risk = useMemo(() => {
    if (!detail) return null;
    const { pool, info, topHolders, topHoldersUnavailable } = detail;

    const mintChip = authorityChip("Mint authority", info?.mintAuthority ?? null, "no");
    const freezeChip = authorityChip(
      "Freeze authority",
      info?.freezeAuthority ?? null,
      "no",
    );

    const honeypot = info?.isHoneypot ?? null;
    const honeypotChip =
      honeypot === null
        ? { value: "Unknown", note: "Not reported by the API.", tone: "grey" as ChipTone }
        : honeypot.toLowerCase() === "no"
          ? { value: "No", note: "Not flagged as a honeypot.", tone: "green" as ChipTone }
          : honeypot.toLowerCase() === "yes"
            ? { value: "Yes", note: "Flagged as a honeypot — selling may fail.", tone: "red" as ChipTone }
            : { value: "Unknown", note: "Honeypot status not determined.", tone: "amber" as ChipTone };

    const gt = info?.gtScore ?? null;
    const gtChip =
      gt === null
        ? { value: "—", note: "No GT score for this token.", tone: "grey" as ChipTone }
        : {
            value: `${gt.toFixed(1)} / 100`,
            note:
              info?.gtScoreDetails
                ? `Pool ${fmtScore(info.gtScoreDetails.pool)} · Tx ${fmtScore(info.gtScoreDetails.transaction)} · Creation ${fmtScore(info.gtScoreDetails.creation)} · Info ${fmtScore(info.gtScoreDetails.info)} · Holders ${fmtScore(info.gtScoreDetails.holders)}`
                : "CoinGecko GT score (pool, transactions, creation, info, holders).",
            tone: (gt >= 60 ? "green" : gt >= 30 ? "amber" : "red") as ChipTone,
          };

    const top10 =
      topHolders && topHolders.length > 0
        ? topHolders
            .slice(0, 10)
            .reduce((sum, h) => sum + (h.pctOfSupply ?? 0), 0)
        : null;
    const holdersChip =
      topHoldersUnavailable || top10 === null
        ? {
            value: "Not available",
            note: topHoldersUnavailable
              ? "Top-holder data needs a CoinGecko Pro/Analyst key — the keyless tier does not serve it."
              : "No holder data returned for this token.",
            tone: "grey" as ChipTone,
          }
        : {
            value: `${top10.toFixed(1)}%`,
            note: `Top 10 holders own ${top10.toFixed(1)}% of supply${info?.holdersCount ? ` · ${info.holdersCount} holders` : ""}. High concentration = a few wallets can move the price.`,
            tone: (top10 >= 50 ? "red" : top10 >= 30 ? "amber" : "green") as ChipTone,
          };

    const liq = pool.liquidityUsd ?? 0;
    const fdv = pool.fdvUsd ?? 0;
    const ratio = fdv > 0 ? liq / fdv : null;
    const liqChip =
      ratio === null
        ? { value: "—", note: "Liquidity or FDV missing.", tone: "grey" as ChipTone }
        : {
            value: `${(ratio * 100).toFixed(1)}%`,
            note: `Liquidity ${fmtUsd(liq)} vs FDV ${fmtUsd(fdv)}. Thin liquidity relative to valuation slips more on sells.`,
            tone: (ratio < 0.01 ? "red" : ratio < 0.05 ? "amber" : "green") as ChipTone,
          };

    const ageMs = pool.poolCreatedAt
      ? Date.now() - new Date(pool.poolCreatedAt).getTime()
      : null;
    const ageChip =
      ageMs === null
        ? { value: "—", note: "Pool creation time missing.", tone: "grey" as ChipTone }
        : {
            value: fmtAge(pool.poolCreatedAt),
            note:
              ageMs < 15 * 60_000
                ? "Pool is minutes old — most new long-tail pools die fast."
                : ageMs < 60 * 60_000
                  ? "Pool is under an hour old — still very new."
                  : "Pool has survived its first hour.",
            tone: (ageMs < 15 * 60_000 ? "red" : ageMs < 60 * 60_000 ? "amber" : "green") as ChipTone,
          };

    const dev = info?.developerHoldingPct ?? null;
    const devChip =
      dev === null
        ? { value: "—", note: "Developer holding not reported.", tone: "grey" as ChipTone }
        : {
            value: `${dev.toFixed(1)}%`,
            note: "Share of supply still held by the developer wallet.",
            tone: (dev > 10 ? "red" : dev > 5 ? "amber" : "green") as ChipTone,
          };

    return { mintChip, freezeChip, honeypotChip, gtChip, holdersChip, liqChip, ageChip, devChip };
  }, [detail]);

  function fmtScore(v: number | null): string {
    return v === null ? "—" : v.toFixed(0);
  }

  const pool = detail?.pool ?? null;
  const info = detail?.info ?? null;
  const topHolders = detail?.topHolders ?? null;
  const trades = detail?.trades ?? [];
  const tradesUnavailable = detail?.tradesUnavailable ?? false;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800 bg-zinc-900/60">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-4">
          <Link
            href="/"
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-sm text-zinc-300 hover:text-white"
          >
            ← Back to feed
          </Link>
          <Link
            href="/portfolio"
            className="rounded-md border border-zinc-700 px-2.5 py-1.5 text-sm text-zinc-300 hover:text-white"
          >
            Portfolio
          </Link>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <WalletMultiButton />
            <span className="rounded-full border border-zinc-700 px-2.5 py-1 text-zinc-300">
              Data as of {detail ? fmtTime(detail.fetchedAt) : "—"}
            </span>
            {source && (
              <span
                className="rounded-full border border-zinc-700 px-2.5 py-1 text-zinc-300"
                title={
                  source === "coingecko-pro"
                    ? "Using the CoinGecko Pro API key (Analyst plan)"
                    : "No API key set — using the keyless GeckoTerminal mirror"
                }
              >
                {source === "coingecko-pro" ? "CoinGecko Pro key" : "Keyless demo tier"}
              </span>
            )}
            <button
              onClick={() => {
                setLoading(true);
                Promise.all([fetchDetail(), fetchOhlcv(timeframe)])
                  .catch(() => {})
                  .finally(() => setLoading(false));
              }}
              className="rounded-full bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              disabled={loading}
            >
              Refresh
            </button>
          </div>
        </div>
        {isStale && (
          <div className="border-t border-amber-500/30 bg-amber-500/10 px-4 py-2 text-center text-xs text-amber-200">
            Live data is temporarily unavailable — showing the last cached snapshot.
          </div>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5">
        {error ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-8 text-center">
            <p className="font-semibold text-rose-300">Couldn’t load this token</p>
            <p className="mt-1 text-sm text-zinc-400">{error}</p>
            <button
              onClick={() => window.location.reload()}
              className="mt-4 rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
            >
              Retry
            </button>
          </div>
        ) : loading && !detail ? (
          <div className="space-y-3">
            <div className="h-24 animate-pulse rounded-lg bg-zinc-900" />
            <div className="h-[360px] animate-pulse rounded-lg bg-zinc-900" />
            <div className="h-40 animate-pulse rounded-lg bg-zinc-900" />
            <p className="text-center text-xs text-zinc-500">
              Loading token detail from CoinGecko…
            </p>
          </div>
        ) : (
          pool && (
            <>
              {/* Header */}
              <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  {info?.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={info.imageUrl}
                      alt={info.symbol ?? pool.symbol}
                      className="h-12 w-12 rounded-full bg-zinc-800 object-cover"
                    />
                  ) : (
                    <span className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-500/20 text-lg font-bold text-indigo-300">
                      {pool.symbol.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-xl font-bold tracking-tight">
                        {info?.symbol ?? pool.symbol}
                      </h1>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
                        {dexLabel(pool.dex)}
                      </span>
                      {info?.gtVerified && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300">
                          GT verified
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-xs text-zinc-500">
                      {info?.name ?? pool.name} · mint {shortAddr(mint, 6, 6)}
                    </p>
                    {info?.description && (
                      <p className="mt-1 max-w-2xl text-sm text-zinc-400">
                        {info.description}
                      </p>
                    )}
                  </div>
                  <div className="ml-auto text-right">
                    <div className="font-mono text-2xl font-bold text-zinc-100">
                      {fmtPrice(pool.priceUsd)}
                    </div>
                    <div className="mt-0.5 flex gap-3 font-mono text-sm">
                      <span>
                        5m <ChangeCell value={pool.changeM5} />
                      </span>
                      <span>
                        1h <ChangeCell value={pool.changeH1} />
                      </span>
                      <span>
                        24h <ChangeCell value={pool.changeH24} />
                      </span>
                    </div>
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <Stat label="Liquidity" value={fmtUsd(pool.liquidityUsd)} />
                  <Stat label="FDV" value={fmtUsd(pool.fdvUsd)} />
                  <Stat
                    label="Market cap"
                    value={fmtUsd(pool.marketCapUsd ?? pool.fdvUsd)}
                  />
                  <Stat label="24h volume" value={fmtUsd(pool.volumeH24Usd)} />
                  <Stat label="Pool age" value={fmtAge(pool.poolCreatedAt)} />
                  <Stat
                    label="Trades 5m"
                    value={`${pool.tradesM5} (${pool.tradesH1} in 1h)`}
                  />
                </div>
                <div className="mt-4 flex flex-wrap gap-3 text-sm">
                  <a
                    href={`https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-indigo-400 hover:text-indigo-300"
                  >
                    GeckoTerminal ↗
                  </a>
                  <a
                    href={`https://solscan.io/token/${mint}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-indigo-400 hover:text-indigo-300"
                  >
                    Solscan token ↗
                  </a>
                  <a
                    href={`https://solscan.io/account/${pool.poolAddress}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-indigo-400 hover:text-indigo-300"
                  >
                    Solscan pool ↗
                  </a>
                  {info?.twitterHandle && (
                    <a
                      href={`https://x.com/${info.twitterHandle}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-400 hover:text-indigo-300"
                    >
                      X ↗
                    </a>
                  )}
                  {info?.telegramHandle && (
                    <a
                      href={`https://t.me/${info.telegramHandle}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-indigo-400 hover:text-indigo-300"
                    >
                      Telegram ↗
                    </a>
                  )}
                  <span className="ml-auto rounded bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-300">
                    PAPER ONLY — no real trading
                  </span>
                </div>
              </div>

              {/* Chart */}
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
                <h2 className="text-sm font-semibold text-zinc-200">Price chart</h2>
                <div className="mt-3">
                  <PriceChart
                    candles={candles}
                    timeframe={timeframe}
                    onTimeframeChange={onTimeframeChange}
                    loading={chartLoading}
                    fetchedAt={ohlcvFetchedAt}
                  />
                </div>
              </div>

              {/* Risk panel */}
              {risk && (
                <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
                  <h2 className="text-sm font-semibold text-zinc-200">Risk panel</h2>
                  <p className="mt-1 text-xs text-zinc-500">
                    Facts only — this panel never calls a token “safe”. Green
                    means the raw fact looks better, red means it looks worse;
                    decide for yourself.
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <RiskChip label="Mint authority" {...risk.mintChip} />
                    <RiskChip label="Freeze authority" {...risk.freezeChip} />
                    <RiskChip label="Honeypot flag" {...risk.honeypotChip} />
                    <RiskChip label="GT score" {...risk.gtChip} />
                    <RiskChip
                      label="Top-10 holder share"
                      {...risk.holdersChip}
                    />
                    <RiskChip label="Liquidity / FDV" {...risk.liqChip} />
                    <RiskChip label="Pool age" {...risk.ageChip} />
                    <RiskChip label="Developer holding" {...risk.devChip} />
                  </div>
                  {topHolders && topHolders.length > 0 && (
                    <details className="mt-3 text-sm">
                      <summary className="cursor-pointer text-indigo-400 hover:text-indigo-300">
                        Show top holders ({topHolders.length})
                      </summary>
                      <div className="mt-2 overflow-x-auto">
                        <table className="w-full min-w-[520px] border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-zinc-800 text-left text-zinc-500">
                              <th className="py-1.5 pr-2 font-medium">#</th>
                              <th className="py-1.5 pr-2 font-medium">Wallet</th>
                              <th className="py-1.5 pr-2 text-right font-medium">Balance</th>
                              <th className="py-1.5 text-right font-medium">% of supply</th>
                            </tr>
                          </thead>
                          <tbody>
                            {topHolders.slice(0, 10).map((h, i) => (
                              <tr key={h.address || i} className="border-b border-zinc-800/60">
                                <td className="py-1.5 pr-2 text-zinc-400">{i + 1}</td>
                                <td className="py-1.5 pr-2 font-mono text-zinc-200">
                                  {shortAddr(h.address, 6, 6)}
                                </td>
                                <td className="py-1.5 pr-2 text-right font-mono text-zinc-200">
                                  {h.balance ?? "—"}
                                </td>
                                <td className="py-1.5 text-right font-mono text-zinc-200">
                                  {h.pctOfSupply !== null ? `${h.pctOfSupply.toFixed(2)}%` : "—"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </details>
                  )}
                  {detail?.infoUnavailable && (
                    <p className="mt-3 text-xs text-amber-300">
                      Token info (mint/freeze authority, GT score) could not be
                      loaded right now — the pool data above is still live.
                    </p>
                  )}
                </div>
              )}

              {/* Trades tape */}
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
                <h2 className="text-sm font-semibold text-zinc-200">Recent trades</h2>
                {tradesUnavailable ? (
                  <p className="mt-2 text-sm text-amber-300">
                    The trades feed could not be loaded right now. Try refreshing.
                  </p>
                ) : trades.length === 0 ? (
                  <p className="mt-2 text-sm text-zinc-400">
                    No recent trades reported for this pool.
                  </p>
                ) : (
                  <div className="mt-3 max-h-80 overflow-y-auto">
                    <table className="w-full min-w-[640px] border-collapse text-sm">
                      <thead className="sticky top-0 bg-zinc-900">
                        <tr className="border-b border-zinc-800 text-left text-xs uppercase tracking-wide text-zinc-500">
                          <th className="py-2 pr-2 font-medium">Time</th>
                          <th className="py-2 pr-2 font-medium">Side</th>
                          <th className="py-2 pr-2 text-right font-medium">Price</th>
                          <th className="py-2 pr-2 text-right font-medium">Token amount</th>
                          <th className="py-2 pr-2 text-right font-medium">SOL</th>
                          <th className="py-2 pr-2 text-right font-medium">Volume</th>
                          <th className="py-2 text-right font-medium">Wallet</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trades.slice(0, 30).map((t) => (
                          <tr
                            key={t.txHash}
                            className="border-b border-zinc-800/60 hover:bg-zinc-800/40"
                          >
                            <td className="py-1.5 pr-2 font-mono text-xs text-zinc-400">
                              {fmtTime(t.timestamp)}
                            </td>
                            <td className="py-1.5 pr-2">
                              <span
                                className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                  t.kind === "buy"
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                                }`}
                              >
                                {t.kind.toUpperCase()}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono text-zinc-100">
                              {fmtPrice(t.priceUsd)}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono text-zinc-200">
                              {t.tokenAmount !== null
                                ? t.tokenAmount.toLocaleString("en-US", {
                                    maximumFractionDigits: 0,
                                  })
                                : "—"}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono text-zinc-200">
                              {t.solAmount !== null ? t.solAmount.toFixed(4) : "—"}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono text-zinc-200">
                              {fmtUsd(t.volumeUsd)}
                            </td>
                            <td className="py-1.5 text-right">
                              <a
                                href={`https://solscan.io/tx/${t.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="font-mono text-xs text-indigo-400 hover:text-indigo-300"
                              >
                                {shortAddr(t.wallet)}
                              </a>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="mt-2 text-xs text-zinc-500">
                  Showing up to 30 most recent trades · tape refreshes with the
                  page (every 30s).
                </p>
              </div>

              {/* Paper trading (F3) */}
              <PaperTrading
                token={{
                  mint,
                  symbol: pool.symbol,
                  poolAddress: pool.poolAddress,
                  priceUsd: pool.priceUsd,
                  trades,
                }}
              />
            </>
          )
        )}
      </main>

      <footer className="border-t border-zinc-800 py-4 text-center text-xs text-zinc-500">
        <a
          href="https://www.coingecko.com"
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-zinc-300 hover:text-white"
        >
          Powered by CoinGecko
        </a>
        {" · "}All pool, price and volume data: CoinGecko API (onchain, Solana
        network).{" · "}Practice tool — paper trading only, no financial advice.
      </footer>
    </div>
  );
}
