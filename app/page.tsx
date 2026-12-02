"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import type { DataSource, PoolRow } from "@/lib/coingecko";
import {
  dexLabel,
  fmtAge,
  fmtPct,
  fmtPrice,
  fmtTime,
  fmtUsd,
  shortAddr,
} from "@/lib/format";

type Feed = "fresh" | "trending";

interface PoolsResponse {
  feed: Feed;
  page: number;
  pools: PoolRow[];
  fetchedAt: string;
  source: DataSource;
  cached: boolean;
  stale: boolean;
}

interface SearchResponse {
  query: string;
  pools: PoolRow[];
  fetchedAt: string;
  source: DataSource;
  cached: boolean;
  stale: boolean;
}

const REFRESH_MS = 30_000;

const LIQ_OPTIONS = [
  { label: "Any", value: 0 },
  { label: "$1K+", value: 1_000 },
  { label: "$10K+", value: 10_000 },
  { label: "$50K+", value: 50_000 },
  { label: "$100K+", value: 100_000 },
];

const VOL_OPTIONS = [
  { label: "Any", value: 0 },
  { label: "$1K+", value: 1_000 },
  { label: "$10K+", value: 10_000 },
  { label: "$100K+", value: 100_000 },
  { label: "$1M+", value: 1_000_000 },
];

const AGE_OPTIONS = [
  { label: "Any age", value: 0 },
  { label: "≤ 15 min", value: 15 },
  { label: "≤ 1 hour", value: 60 },
  { label: "≤ 6 hours", value: 360 },
  { label: "≤ 24 hours", value: 1440 },
];

function ChangeCell({ value }: { value: number | null }) {
  if (value === null) return <span className="text-zinc-500">—</span>;
  const cls = value > 0 ? "text-emerald-400" : value < 0 ? "text-rose-400" : "text-zinc-400";
  return <span className={cls}>{fmtPct(value)}</span>;
}

function TokenCell({ pool }: { pool: PoolRow }) {
  const initials = pool.symbol.slice(0, 2).toUpperCase();
  return (
    <Link
      href={`/token/${pool.mint}?pool=${pool.poolAddress}`}
      className="flex items-center gap-2.5 min-w-0 hover:opacity-80"
      title="Open token detail — chart, trades, risk panel"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-bold text-indigo-300">
        {initials}
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-semibold text-zinc-100">{pool.symbol}</span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
            {dexLabel(pool.dex)}
          </span>
        </div>
        <div className="truncate font-mono text-[11px] text-zinc-500">
          {shortAddr(pool.mint)}
        </div>
      </div>
    </Link>
  );
}

export default function Home() {
  const [feed, setFeed] = useState<Feed>("fresh");
  const [pools, setPools] = useState<PoolRow[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [source, setSource] = useState<DataSource | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<PoolRow[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [minLiq, setMinLiq] = useState(0);
  const [minVol, setMinVol] = useState(0);
  const [maxAgeMin, setMaxAgeMin] = useState(0);
  const [hideDead, setHideDead] = useState(false);
  const [dexSel, setDexSel] = useState<string[]>([]);

  const searchingRef = useRef(false);
  searchingRef.current = searchResults !== null;

  const fetchFeed = useCallback(async (f: Feed, p: number, append: boolean) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/cg/pools?feed=${f}&page=${p}`);
      const json = (await res.json()) as PoolsResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
      setPools((prev) => (append ? [...prev, ...json.pools] : json.pools));
      setPage(p);
      setHasMore(json.pools.length === 20);
      setFetchedAt(json.fetchedAt);
      setSource(json.source);
      setIsStale(json.stale);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load pools.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  // Initial load + tab switch.
  useEffect(() => {
    void fetchFeed(feed, 1, false);
  }, [feed, fetchFeed]);

  // Auto-refresh the active feed every 30s (paused while a search is open).
  useEffect(() => {
    const t = setInterval(() => {
      if (!searchingRef.current) void fetchFeed(feed, 1, false);
    }, REFRESH_MS);
    return () => clearInterval(t);
  }, [feed, fetchFeed]);

  // Debounced search (token name, symbol, or mint address).
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/cg/search?q=${encodeURIComponent(q)}`);
        const json = (await res.json()) as SearchResponse & { error?: string };
        if (!res.ok) throw new Error(json.error ?? `Search failed (${res.status})`);
        setSearchResults(json.pools);
        setFetchedAt(json.fetchedAt);
        setSource(json.source);
        setIsStale(json.stale);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [query]);

  const basePools = searchResults ?? pools;

  const availableDexes = useMemo(() => {
    const set = new Set<string>();
    for (const p of basePools) set.add(p.dex);
    return [...set].sort();
  }, [basePools]);

  const filtered = useMemo(() => {
    return basePools.filter((p) => {
      if ((p.liquidityUsd ?? 0) < minLiq) return false;
      if ((p.volumeH24Usd ?? 0) < minVol) return false;
      if (maxAgeMin > 0) {
        if (!p.poolCreatedAt) return false;
        if (Date.now() - new Date(p.poolCreatedAt).getTime() > maxAgeMin * 60_000) return false;
      }
      if (hideDead && p.tradesM5 === 0) return false;
      if (dexSel.length > 0 && !dexSel.includes(p.dex)) return false;
      return true;
    });
  }, [basePools, minLiq, minVol, maxAgeMin, hideDead, dexSel]);

  const toggleDex = (dex: string) =>
    setDexSel((prev) =>
      prev.includes(dex) ? prev.filter((d) => d !== dex) : [...prev, dex],
    );

  const activeFilters =
    (minLiq > 0 ? 1 : 0) +
    (minVol > 0 ? 1 : 0) +
    (maxAgeMin > 0 ? 1 : 0) +
    (hideDead ? 1 : 0) +
    dexSel.length;

  const resetFilters = () => {
    setMinLiq(0);
    setMinVol(0);
    setMaxAgeMin(0);
    setHideDead(false);
    setDexSel([]);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800 bg-zinc-900/60">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">
              Longtail Paper Trader{" "}
              <span className="rounded bg-amber-500/15 px-2 py-0.5 align-middle text-[11px] font-semibold text-amber-300">
                PAPER ONLY
              </span>
            </h1>
            <p className="text-sm text-zinc-400">
              Solana long-tail screener — learn the trenches without losing SOL.
              No real trading, no financial advice.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
            <WalletMultiButton />
            <Link
              href="/portfolio"
              className="rounded-full border border-zinc-700 px-2.5 py-1 font-semibold text-zinc-300 hover:text-white"
            >
              Portfolio
            </Link>
            <span className="rounded-full border border-zinc-700 px-2.5 py-1 text-zinc-300">
              Data as of {fetchedAt ? fmtTime(fetchedAt) : "—"}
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
              onClick={() => void fetchFeed(feed, 1, false)}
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
        {/* Tabs + search */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex rounded-lg border border-zinc-700 bg-zinc-900 p-1">
            {(
              [
                { id: "fresh", label: "Fresh launches" },
                { id: "trending", label: "Trending" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setFeed(t.id);
                  setQuery("");
                }}
                disabled={searchResults !== null}
                className={`rounded-md px-3 py-1.5 text-sm font-semibold ${
                  feed === t.id && searchResults === null
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-300 hover:text-white"
                } disabled:opacity-50`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="relative min-w-56 flex-1">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search token name, symbol, or mint address…"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 text-zinc-400 hover:text-white"
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>
          <span className="text-xs text-zinc-500">
            {searchResults !== null
              ? searching
                ? "Searching…"
                : `${filtered.length} result${filtered.length === 1 ? "" : "s"} for “${query.trim()}”`
              : `Showing ${filtered.length} of ${basePools.length} pools · auto-refresh 30s`}
          </span>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
          <label className="text-xs text-zinc-400">
            Min liquidity
            <select
              value={minLiq}
              onChange={(e) => setMinLiq(Number(e.target.value))}
              className="mt-1 block rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
            >
              {LIQ_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-zinc-400">
            Min 24h volume
            <select
              value={minVol}
              onChange={(e) => setMinVol(Number(e.target.value))}
              className="mt-1 block rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
            >
              {VOL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs text-zinc-400">
            Max pool age
            <select
              value={maxAgeMin}
              onChange={(e) => setMaxAgeMin(Number(e.target.value))}
              className="mt-1 block rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
            >
              {AGE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={hideDead}
              onChange={(e) => setHideDead(e.target.checked)}
              className="h-4 w-4 accent-indigo-600"
            />
            Hide dead pools (no trades in 5m)
          </label>
          {availableDexes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pb-1">
              <span className="text-xs text-zinc-400">DEX:</span>
              {availableDexes.map((dex) => (
                <button
                  key={dex}
                  onClick={() => toggleDex(dex)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                    dexSel.includes(dex)
                      ? "border-indigo-500 bg-indigo-600 text-white"
                      : "border-zinc-700 text-zinc-300 hover:border-zinc-500"
                  }`}
                >
                  {dexLabel(dex)}
                </button>
              ))}
            </div>
          )}
          {activeFilters > 0 && (
            <button
              onClick={resetFilters}
              className="mb-1 rounded-md border border-zinc-700 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white"
            >
              Reset filters ({activeFilters})
            </button>
          )}
        </div>

        {/* Table */}
        <div className="mt-4 overflow-x-auto rounded-lg border border-zinc-800">
          {error ? (
            <div className="bg-zinc-900 p-8 text-center">
              <p className="font-semibold text-rose-300">Couldn’t load pools</p>
              <p className="mt-1 text-sm text-zinc-400">{error}</p>
              <button
                onClick={() => void fetchFeed(feed, 1, false)}
                className="mt-4 rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
              >
                Retry
              </button>
            </div>
          ) : loading && pools.length === 0 && searchResults === null ? (
            <div className="space-y-2 bg-zinc-900 p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded bg-zinc-800" />
              ))}
              <p className="pt-2 text-center text-xs text-zinc-500">
                Loading live Solana pools from CoinGecko…
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="bg-zinc-900 p-8 text-center text-sm text-zinc-400">
              No pools match these filters. Try widening them or clearing the search.
            </div>
          ) : (
            <table className="w-full min-w-[900px] border-collapse bg-zinc-900 text-sm">
              <thead>
                <tr className="border-b border-zinc-800 text-left text-xs uppercase tracking-wide text-zinc-500">
                  <th className="px-3 py-2.5 font-medium">Token</th>
                  <th className="px-3 py-2.5 text-right font-medium">Price</th>
                  <th className="px-3 py-2.5 text-right font-medium">5m</th>
                  <th className="px-3 py-2.5 text-right font-medium">1h</th>
                  <th className="px-3 py-2.5 text-right font-medium">24h</th>
                  <th className="px-3 py-2.5 text-right font-medium">Liquidity</th>
                  <th className="px-3 py-2.5 text-right font-medium">FDV</th>
                  <th className="px-3 py-2.5 text-right font-medium">24h vol</th>
                  <th className="px-3 py-2.5 text-right font-medium">Age</th>
                  <th className="px-3 py-2.5 text-center font-medium">Trades 5m</th>
                  <th className="px-3 py-2.5 text-right font-medium">Links</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
                  <tr
                    key={p.id}
                    className="border-b border-zinc-800/60 hover:bg-zinc-800/40"
                  >
                    <td className="px-3 py-2.5">
                      <TokenCell pool={p} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-100">
                      {fmtPrice(p.priceUsd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      <ChangeCell value={p.changeM5} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      <ChangeCell value={p.changeH1} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      <ChangeCell value={p.changeH24} />
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                      {fmtUsd(p.liquidityUsd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                      {fmtUsd(p.fdvUsd)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                      {fmtUsd(p.volumeH24Usd)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-zinc-300">
                      {fmtAge(p.poolCreatedAt)}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      {p.tradesM5 > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-zinc-300">
                          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                          {p.tradesM5}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-zinc-500">
                          <span className="inline-block h-2 w-2 rounded-full bg-zinc-600" />
                          0 · dead
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Link
                        href={`/token/${p.mint}?pool=${p.poolAddress}`}
                        className="font-semibold text-indigo-400 hover:text-indigo-300"
                      >
                        Details →
                      </Link>
                      {" · "}
                      <a
                        href={`https://www.geckoterminal.com/solana/pools/${p.poolAddress}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-indigo-400 hover:text-indigo-300"
                      >
                        Chart ↗
                      </a>
                      {p.mint && (
                        <>
                          {" · "}
                          <a
                            href={`https://solscan.io/token/${p.mint}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-indigo-400 hover:text-indigo-300"
                          >
                            Solscan ↗
                          </a>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Load more */}
        {searchResults === null && !loading && !error && hasMore && (
          <div className="mt-4 text-center">
            <button
              onClick={() => void fetchFeed(feed, page + 1, true)}
              disabled={loadingMore}
              className="rounded-md border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-200 hover:border-zinc-500 disabled:opacity-50"
            >
              {loadingMore ? "Loading…" : "Load more pools"}
            </button>
          </div>
        )}

        <p className="mt-6 text-center text-xs text-zinc-500">
          Click a token for its detail view (chart, trades tape, risk panel,
          paper trading). Your paper portfolio lives on the{" "}
          <Link href="/portfolio" className="font-semibold text-indigo-400 hover:text-indigo-300">
            Portfolio page
          </Link>
          .
        </p>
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
