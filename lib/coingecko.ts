// Server-side CoinGecko access — NEVER import this module from client code.
// The API key (when present) lives in process.env.COINGECKO_API_KEY and is only
// ever sent from the server. Without a key we fall back to the keyless
// GeckoTerminal mirror, which serves the same onchain endpoints at a lower
// rate limit. All responses are cached server-side with a short TTL so the
// browser can never burn the upstream quota.
//
// Path mapping lesson (F1): the CoinGecko Pro API prefixes onchain paths with
// /onchain, but the keyless GeckoTerminal mirror does NOT (its paths are
// /networks/...). Every fetcher below maps the path per provider.

export type FeedKind = "fresh" | "trending";

export interface PoolRow {
  id: string; // "solana_<pool address>"
  poolAddress: string;
  name: string; // "SYMBOL / QUOTE"
  symbol: string;
  quoteSymbol: string;
  mint: string; // base token mint address
  dex: string; // dex id, e.g. "pump-fun", "raydium", "meteora"
  priceUsd: number | null;
  changeM5: number | null;
  changeH1: number | null;
  changeH24: number | null;
  liquidityUsd: number | null; // reserve_in_usd
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volumeH24Usd: number | null;
  volumeH1Usd: number | null;
  poolCreatedAt: string | null;
  tradesM5: number; // buys + sells in the last 5 minutes (0 = no recent trades)
  tradesH1: number;
}

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type OhlcvTimeframe = "minute" | "hour" | "day";

export interface TokenInfo {
  mint: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  imageUrl: string | null;
  gtScore: number | null;
  gtScoreDetails: {
    pool: number | null;
    transaction: number | null;
    creation: number | null;
    info: number | null;
    holders: number | null;
  } | null;
  gtVerified: boolean | null;
  // GeckoTerminal reports these as "yes" / "no" / "unknown".
  mintAuthority: string | null;
  freezeAuthority: string | null;
  isHoneypot: string | null;
  holdersCount: number | null;
  holdersDistributionPct: number | null;
  developerAddress: string | null;
  developerHoldingPct: number | null;
  twitterHandle: string | null;
  telegramHandle: string | null;
  websites: string[];
  description: string | null;
}

export interface TopHolder {
  address: string;
  balance: string | null;
  pctOfSupply: number | null;
}

export interface Trade {
  txHash: string;
  wallet: string;
  kind: "buy" | "sell";
  timestamp: string; // ISO
  priceUsd: number | null; // price of the base token at trade time
  volumeUsd: number | null;
  tokenAmount: number | null; // amount of the base token traded
  solAmount: number | null; // amount of SOL on the other side
}

export type DataSource = "coingecko-pro" | "geckoterminal-keyless";

// Pro/Analyst keys must use the pro host: api.coingecko.com rejects them
// with 400 error_code 10010 ("change your root URL ... to
// pro-api.coingecko.com"). Verified 2026-12-02 against the live API.
const CG_PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const GT_BASE = "https://api.geckoterminal.com/api/v2";

const FEED_TTL_MS = 30_000;
const SEARCH_TTL_MS = 30_000;
const POOL_TTL_MS = 30_000;
const TRADES_TTL_MS = 30_000;
const OHLCV_TTL_MS = 60_000;
const INFO_TTL_MS = 300_000; // token info changes slowly
const HOLDERS_TTL_MS = 60_000;

function apiKey(): string | undefined {
  const k = process.env.COINGECKO_API_KEY;
  return k && k.trim().length > 0 ? k.trim() : undefined;
}

export function dataSource(): DataSource {
  return apiKey() ? "coingecko-pro" : "geckoterminal-keyless";
}

// Solana base58 addresses are 32–44 chars; validate before putting one in
// an upstream URL path.
export function isSolAddress(s: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}

// ---------------------------------------------------------------------------
// Minimal in-memory cache + in-flight de-duplication.
// (Single-instance dev/small-deploy cache; Vercel serverless keeps one per
// warm instance, which is fine for a short TTL.)
// ---------------------------------------------------------------------------
interface CacheEntry {
  at: number;
  data: unknown;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();

function cacheGet<T>(key: string, ttlMs: number): T | null {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() - e.at > ttlMs) {
    cache.delete(key);
    return null;
  }
  return e.data as T;
}

function cacheGetStale<T>(key: string): T | null {
  const e = cache.get(key);
  return (e?.data as T | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Raw CoinGecko / GeckoTerminal JSON:API shape (subset we use).
// ---------------------------------------------------------------------------
interface RawPool {
  id: string;
  attributes: {
    address?: string;
    name?: string;
    pool_created_at?: string;
    fdv_usd?: string;
    market_cap_usd?: string;
    base_token_price_usd?: string;
    price_change_percentage?: { m5?: string; h1?: string; h24?: string };
    volume_usd?: { h1?: string; h24?: string };
    reserve_in_usd?: string;
    transactions?: {
      m5?: { buys?: number; sells?: number };
      h1?: { buys?: number; sells?: number };
    };
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

function toNum(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function normalizePool(raw: RawPool): PoolRow {
  const a = raw.attributes ?? {};
  const name = a.name ?? "? / ?";
  const [symbol = "?", quoteSymbol = "?"] = name.split(" / ");
  const baseId = raw.relationships?.base_token?.data?.id ?? "";
  const mint = baseId.startsWith("solana_") ? baseId.slice("solana_".length) : baseId;
  const t5 = a.transactions?.m5;
  const t1 = a.transactions?.h1;
  return {
    id: raw.id,
    poolAddress: a.address ?? raw.id.replace(/^solana_/, ""),
    name,
    symbol,
    quoteSymbol,
    mint,
    dex: raw.relationships?.dex?.data?.id ?? "unknown",
    priceUsd: toNum(a.base_token_price_usd),
    changeM5: toNum(a.price_change_percentage?.m5),
    changeH1: toNum(a.price_change_percentage?.h1),
    changeH24: toNum(a.price_change_percentage?.h24),
    liquidityUsd: toNum(a.reserve_in_usd),
    fdvUsd: toNum(a.fdv_usd),
    marketCapUsd: toNum(a.market_cap_usd),
    volumeH24Usd: toNum(a.volume_usd?.h24),
    volumeH1Usd: toNum(a.volume_usd?.h1),
    poolCreatedAt: a.pool_created_at ?? null,
    tradesM5: (t5?.buys ?? 0) + (t5?.sells ?? 0),
    tradesH1: (t1?.buys ?? 0) + (t1?.sells ?? 0),
  };
}

async function fetchUpstream(path: string, key: string | undefined): Promise<unknown> {
  const base = key ? CG_PRO_BASE : GT_BASE;
  const url = `${base}${path}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        Accept: "application/json",
        ...(key ? { "x-cg-pro-api-key": key } : {}),
      },
      // Never let Next cache this at the fetch layer; our own TTL cache rules.
      cache: "no-store",
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(
        `CoinGecko upstream ${res.status} for ${path}: ${body.slice(0, 200)}`,
      );
    }
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

// Generic cached fetch: `fetchFn` does the upstream call + parsing. On
// upstream failure a stale cached value is served if one exists.
async function cachedFetch<T>(
  cacheKey: string,
  ttlMs: number,
  fetchFn: () => Promise<T>,
): Promise<{ data: T; cached: boolean; stale: boolean }> {
  const hit = cacheGet<T>(cacheKey, ttlMs);
  if (hit !== null) return { data: hit, cached: true, stale: false };

  const pending = inflight.get(cacheKey);
  if (pending) {
    return { data: (await pending) as T, cached: true, stale: false };
  }

  const job = (async (): Promise<T> => {
    const data = await fetchFn();
    cache.set(cacheKey, { at: Date.now(), data });
    return data;
  })();
  inflight.set(cacheKey, job);
  try {
    const data = await job;
    return { data, cached: false, stale: false };
  } catch (err) {
    // Serve stale cache rather than failing the page when upstream hiccups.
    const staleData = cacheGetStale<T>(cacheKey);
    if (staleData !== null) return { data: staleData, cached: true, stale: true };
    throw err;
  } finally {
    inflight.delete(cacheKey);
  }
}

// Path helper: Pro uses the /onchain prefix, the keyless mirror does not.
function onchainPath(rest: string, key: string | undefined): string {
  return key ? `/onchain${rest}` : rest;
}

export async function getPools(
  feed: FeedKind,
  page: number,
): Promise<{ pools: PoolRow[]; cached: boolean; stale: boolean }> {
  const safePage = Math.min(Math.max(Math.floor(page) || 1, 1), 10);
  const endpoint = feed === "fresh" ? "new_pools" : "trending_pools";
  const cacheKey = `pools:${feed}:${safePage}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<PoolRow[]>(
    cacheKey,
    FEED_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(
        `/networks/solana/${endpoint}?page=${safePage}`,
        key,
      );
      const json = await fetchUpstream(path, key);
      const raw = (json as { data?: RawPool[] }).data ?? [];
      return raw.map(normalizePool);
    },
  );
  return { pools: data, cached, stale };
}

export async function searchPools(
  query: string,
): Promise<{ pools: PoolRow[]; cached: boolean; stale: boolean }> {
  const q = query.trim();
  const cacheKey = `search:${q.toLowerCase()}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<PoolRow[]>(
    cacheKey,
    SEARCH_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(
        `/search/pools?query=${encodeURIComponent(q)}`,
        key,
      );
      const json = await fetchUpstream(path, key);
      const raw = (json as { data?: RawPool[] }).data ?? [];
      return raw.map(normalizePool);
    },
  );
  return { pools: data, cached, stale };
}

// ---------------------------------------------------------------------------
// F2 — token detail.
// ---------------------------------------------------------------------------

export async function getPool(
  poolAddress: string,
): Promise<{ pool: PoolRow | null; cached: boolean; stale: boolean }> {
  const cacheKey = `pool:${poolAddress}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<PoolRow | null>(
    cacheKey,
    POOL_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(`/networks/solana/pools/${poolAddress}`, key);
      const json = await fetchUpstream(path, key);
      const raw = (json as { data?: RawPool }).data;
      return raw ? normalizePool(raw) : null;
    },
  );
  return { pool: data, cached, stale };
}

export async function getOhlcv(
  poolAddress: string,
  timeframe: OhlcvTimeframe,
): Promise<{ candles: Candle[]; cached: boolean; stale: boolean }> {
  const cacheKey = `ohlcv:${poolAddress}:${timeframe}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<Candle[]>(
    cacheKey,
    OHLCV_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(
        `/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?aggregate=1&limit=120`,
        key,
      );
      const json = await fetchUpstream(path, key);
      const list = (json as { data?: { attributes?: { ohlcv_list?: unknown[][] } } })
        .data?.attributes?.ohlcv_list;
      if (!Array.isArray(list)) return [];
      const candles: Candle[] = [];
      for (const row of list) {
        const [t, o, h, l, c, v] = row;
        if (
          typeof t !== "number" ||
          typeof o !== "number" ||
          typeof h !== "number" ||
          typeof l !== "number" ||
          typeof c !== "number"
        ) {
          continue;
        }
        candles.push({
          time: t,
          open: o,
          high: h,
          low: l,
          close: c,
          volume: typeof v === "number" ? v : 0,
        });
      }
      // Upstream returns newest-first; the chart needs ascending time.
      candles.sort((a, b) => a.time - b.time);
      return candles;
    },
  );
  return { candles: data, cached, stale };
}

interface RawTokenInfo {
  address?: string;
  name?: string;
  symbol?: string;
  decimals?: number;
  image_url?: string;
  gt_score?: number;
  gt_score_details?: {
    pool?: number;
    transaction?: number;
    creation?: number;
    info?: number;
    holders?: number;
  };
  gt_verified?: boolean;
  mint_authority?: string;
  freeze_authority?: string;
  is_honeypot?: string;
  holders?: {
    count?: number | null;
    distribution_percentage?: number | string | null;
    last_updated?: string | null;
  };
  developer_address?: string;
  developer_holding_percentage?: string | number;
  twitter_handle?: string;
  telegram_handle?: string;
  websites?: string[];
  description?: string | null;
}

function normalizeTokenInfo(mint: string, raw: RawTokenInfo): TokenInfo {
  const d = raw.gt_score_details ?? {};
  return {
    mint,
    name: raw.name ?? null,
    symbol: raw.symbol ?? null,
    decimals: typeof raw.decimals === "number" ? raw.decimals : null,
    imageUrl: raw.image_url ?? null,
    gtScore: typeof raw.gt_score === "number" ? raw.gt_score : null,
    gtScoreDetails: raw.gt_score_details
      ? {
          pool: toNum(d.pool),
          transaction: toNum(d.transaction),
          creation: toNum(d.creation),
          info: toNum(d.info),
          holders: toNum(d.holders),
        }
      : null,
    gtVerified: typeof raw.gt_verified === "boolean" ? raw.gt_verified : null,
    mintAuthority: raw.mint_authority ?? null,
    freezeAuthority: raw.freeze_authority ?? null,
    isHoneypot: raw.is_honeypot ?? null,
    holdersCount:
      typeof raw.holders?.count === "number" ? raw.holders.count : null,
    holdersDistributionPct: toNum(raw.holders?.distribution_percentage),
    developerAddress: raw.developer_address ?? null,
    developerHoldingPct: toNum(raw.developer_holding_percentage),
    twitterHandle: raw.twitter_handle ?? null,
    telegramHandle: raw.telegram_handle ?? null,
    websites: Array.isArray(raw.websites) ? raw.websites : [],
    description: raw.description ?? null,
  };
}

export async function getTokenInfo(
  mint: string,
): Promise<{ info: TokenInfo | null; cached: boolean; stale: boolean }> {
  const cacheKey = `info:${mint}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<TokenInfo | null>(
    cacheKey,
    INFO_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(`/networks/solana/tokens/${mint}/info`, key);
      const json = await fetchUpstream(path, key);
      const raw = (json as { data?: { attributes?: RawTokenInfo } }).data
        ?.attributes;
      return raw ? normalizeTokenInfo(mint, raw) : null;
    },
  );
  return { info: data, cached, stale };
}

interface RawTopHolder {
  attributes?: {
    address?: string;
    balance?: string;
    percentage_of_total_supply?: string | number;
    // Defensive fallbacks — attribute names vary by plan/version.
    percentage?: string | number;
    share?: string | number;
  };
}

export async function getTopHolders(
  mint: string,
): Promise<{
  holders: TopHolder[] | null;
  unavailable: boolean;
  cached: boolean;
  stale: boolean;
}> {
  const cacheKey = `holders:${mint}:${dataSource()}`;
  try {
    const { data, cached, stale } = await cachedFetch<TopHolder[] | null>(
      cacheKey,
      HOLDERS_TTL_MS,
      async () => {
        const key = apiKey();
        const path = onchainPath(
          `/networks/solana/tokens/${mint}/top_holders`,
          key,
        );
        const json = await fetchUpstream(path, key);
        const raw = (json as { data?: RawTopHolder[] }).data ?? [];
        return raw.map((h) => {
          const a = h.attributes ?? {};
          const pct = toNum(
            a.percentage_of_total_supply ?? a.percentage ?? a.share,
          );
          return {
            address: a.address ?? "",
            balance: a.balance ?? null,
            pctOfSupply: pct,
          };
        });
      },
    );
    return { holders: data, unavailable: false, cached, stale };
  } catch (err) {
    // top_holders is a Pro/Analyst-only endpoint: the keyless mirror answers
    // 401. Treat it as "unavailable on this tier", not a page failure.
    console.warn(`[top_holders unavailable for ${mint}]`, err);
    return { holders: null, unavailable: true, cached: false, stale: false };
  }
}

interface RawTrade {
  attributes?: {
    block_timestamp?: string;
    tx_hash?: string;
    tx_from_address?: string;
    kind?: string;
    from_token_address?: string;
    to_token_address?: string;
    from_token_amount?: string;
    to_token_amount?: string;
    price_from_in_usd?: string;
    price_to_in_usd?: string;
    volume_in_usd?: string;
  };
}

const PRICES_TTL_MS = 20_000;

export interface TokenPrice {
  mint: string;
  priceUsd: number | null;
}

// Batch price refresh for open paper positions (F3).
// Pro: /onchain/simple/networks/solana/token_price/{a,b,...}
// Keyless mirror: /simple/networks/solana/token_price/{a,b,...} (no /onchain).
// Response shape (both): { data: { attributes: { token_prices: { [mint]: "0.12" } } } }
export async function getTokenPrices(
  mints: string[],
): Promise<{ prices: TokenPrice[]; cached: boolean; stale: boolean }> {
  const clean = [...new Set(mints.filter((m) => isSolAddress(m)))].slice(0, 20);
  if (clean.length === 0) return { prices: [], cached: false, stale: false };
  const cacheKey = `prices:${clean.join(",")}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<TokenPrice[]>(
    cacheKey,
    PRICES_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(
        `/simple/networks/solana/token_price/${clean.join(",")}`,
        key,
      );
      const json = await fetchUpstream(path, key);
      const map = (json as {
        data?: { attributes?: { token_prices?: Record<string, string> } };
      }).data?.attributes?.token_prices;
      return clean.map((m) => ({
        mint: m,
        priceUsd: toNum(map?.[m] ?? null),
      }));
    },
  );
  return { prices: data, cached, stale };
}

export async function getPoolTrades(
  poolAddress: string,
  mint: string,
): Promise<{ trades: Trade[]; cached: boolean; stale: boolean }> {
  const cacheKey = `trades:${poolAddress}:${dataSource()}`;
  const { data, cached, stale } = await cachedFetch<Trade[]>(
    cacheKey,
    TRADES_TTL_MS,
    async () => {
      const key = apiKey();
      const path = onchainPath(
        `/networks/solana/pools/${poolAddress}/trades`,
        key,
      );
      const json = await fetchUpstream(path, key);
      const raw = (json as { data?: RawTrade[] }).data ?? [];
      const trades: Trade[] = [];
      for (const t of raw.slice(0, 50)) {
        const a = t.attributes ?? {};
        const kind = a.kind === "sell" ? "sell" : "buy";
        const fromIsBase = a.from_token_address === mint;
        trades.push({
          txHash: a.tx_hash ?? "",
          wallet: a.tx_from_address ?? "",
          kind,
          timestamp: a.block_timestamp ?? "",
          priceUsd: toNum(
            fromIsBase ? a.price_from_in_usd : a.price_to_in_usd,
          ),
          volumeUsd: toNum(a.volume_in_usd),
          tokenAmount: toNum(
            fromIsBase ? a.from_token_amount : a.to_token_amount,
          ),
          solAmount: toNum(
            fromIsBase ? a.to_token_amount : a.from_token_amount,
          ),
        });
      }
      return trades;
    },
  );
  return { trades: data, cached, stale };
}
