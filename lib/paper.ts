// Pure paper-trading engine — no React, no I/O, no network.
// Every fill is computed here so the ledger math can be unit-tested against
// live prices. All money is virtual (SOL); no real funds ever move.
//
// Pricing model (disclosed in the UI):
// - Execution price is 2% worse than the quoted CoinGecko price on every
//   fill: 1% fee + 1% slippage per side (buy at quote x 1.02, sell at
//   quote x 0.98).
// - Entry-liquidity guard: an order is rejected when the last minute's
//   onchain volume is below 2x the order size (USD). Trading into an
//   illiquid minute is how paper profits get fabricated; the guard stops it.
// - Flatten haircut: closing a position whose pool has had no trade in the
//   last 10 minutes pays 20% less — a dead pool does not exit at last price.
// - Profit counts only when a position closes. Unrealised PnL is always
//   reported separately and never counted as profit.

export const START_BANK_SOL = 10;
export const FEE_RATE = 0.01;
export const SLIPPAGE_RATE = 0.01;
export const EXECUTION_WORSENING = FEE_RATE + SLIPPAGE_RATE; // 0.02
export const HAIRCUT_RATE = 0.2;
export const STALE_MS = 10 * 60_000; // no trade in 10 min = stale / illiquid
export const GUARD_MULTIPLIER = 2; // last-minute volume must be >= 2x order
export const GUARD_WINDOW_MS = 60_000;

export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const ACTIVATION_MESSAGE =
  "Activate my Longtail Paper Trader paper account — no funds move";

export interface Position {
  id: string;
  mint: string;
  symbol: string;
  poolAddress: string;
  entryPriceUsd: number; // quoted price at fill (pre-fee)
  entrySolPriceUsd: number; // SOL/USD at fill
  sizeSol: number; // SOL paid to open
  tokenAmount: number;
  openedAt: string; // ISO
  reason: string;
}

export type JournalKind = "buy" | "sell" | "reset" | "activate";

export interface JournalEntry {
  id: string;
  at: string; // ISO
  kind: JournalKind;
  mint: string | null;
  symbol: string | null;
  sizeSol: number | null; // SOL spent (buy) / received (sell)
  tokenAmount: number | null;
  quotedPriceUsd: number | null;
  execPriceUsd: number | null; // execution price after fees
  feesUsd: number | null; // fee + slippage cost of the fill, in USD
  haircutUsd: number | null; // 20% flatten haircut on stale closes, if any
  realisedPnlSol: number | null; // sells only
  reason: string;
  note: string;
}

export interface LedgerState {
  wallet: string;
  activated: boolean; // SIWS message signed
  signature: string | null; // base58 signature of the activation message
  bankSol: number; // starting bank (10 SOL)
  balanceSol: number; // free SOL available to trade
  positions: Position[];
  journal: JournalEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface BuyArgs {
  mint: string;
  symbol: string;
  poolAddress: string;
  quotedPriceUsd: number;
  solPriceUsd: number;
  sizeSol: number;
  reason: string;
  lastMinuteVolumeUsd: number | null; // null = unknown (guard skipped, noted)
  nowMs?: number;
}

export interface SellArgs {
  positionId: string;
  quotedPriceUsd: number;
  solPriceUsd: number;
  lastTradeAt: string | null; // most recent onchain trade; null = unknown
  reason: string;
  nowMs?: number;
}

export interface FillReceipt {
  kind: "buy" | "sell";
  mint: string;
  symbol: string;
  sizeSol: number;
  tokenAmount: number;
  quotedPriceUsd: number;
  execPriceUsd: number;
  feesUsd: number;
  haircutUsd: number;
  haircutApplied: boolean;
  realisedPnlSol: number | null;
  balanceSol: number;
  at: string;
}

export type EngineResult =
  | { ok: true; state: LedgerState; receipt: FillReceipt }
  | { ok: false; error: string };

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function iso(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

export function createLedger(wallet: string, nowMs = Date.now()): LedgerState {
  return {
    wallet,
    activated: false,
    signature: null,
    bankSol: START_BANK_SOL,
    balanceSol: START_BANK_SOL,
    positions: [],
    journal: [],
    createdAt: iso(nowMs),
    updatedAt: iso(nowMs),
  };
}

export function activateLedger(
  state: LedgerState,
  signature: string,
  nowMs = Date.now(),
): LedgerState {
  if (state.activated) return state;
  return {
    ...state,
    activated: true,
    signature,
    updatedAt: iso(nowMs),
    journal: [
      ...state.journal,
      {
        id: uid(),
        at: iso(nowMs),
        kind: "activate",
        mint: null,
        symbol: null,
        sizeSol: null,
        tokenAmount: null,
        quotedPriceUsd: null,
        execPriceUsd: null,
        feesUsd: null,
        haircutUsd: null,
        realisedPnlSol: null,
        reason: "Paper account activated",
        note: "Signed the free activation message — no transaction, no funds moved.",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Tape helpers (the trades tape the detail page already loads).
// ---------------------------------------------------------------------------

export interface TapeTrade {
  timestamp: string; // ISO
  volumeUsd: number | null;
}

// Sum of trade volume inside the last 60 seconds. Returns null when the
// tape is empty / unusable, so the caller can say the guard could not run.
export function lastMinuteVolumeUsd(
  trades: TapeTrade[],
  nowMs = Date.now(),
): number | null {
  if (!trades || trades.length === 0) return null;
  let sum = 0;
  let seen = false;
  for (const t of trades) {
    const ts = new Date(t.timestamp).getTime();
    if (!Number.isFinite(ts)) continue;
    if (nowMs - ts <= GUARD_WINDOW_MS && nowMs - ts >= 0) {
      seen = true;
      sum += t.volumeUsd ?? 0;
    }
  }
  return seen ? sum : 0;
}

// Most recent trade timestamp on the tape (null when the tape is empty).
export function lastTradeAt(trades: TapeTrade[]): string | null {
  let best: number | null = null;
  for (const t of trades) {
    const ts = new Date(t.timestamp).getTime();
    if (Number.isFinite(ts) && (best === null || ts > best)) best = ts;
  }
  return best === null ? null : new Date(best).toISOString();
}

export function isStale(lastTradeIso: string | null, nowMs = Date.now()): boolean {
  if (!lastTradeIso) return true; // unknown = treat as illiquid, never as liquid
  const ts = new Date(lastTradeIso).getTime();
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts > STALE_MS;
}

// ---------------------------------------------------------------------------
// Orders.
// ---------------------------------------------------------------------------

export function buy(state: LedgerState, args: BuyArgs): EngineResult {
  const nowMs = args.nowMs ?? Date.now();
  if (!state.activated) {
    return { ok: false, error: "Sign the free activation message first." };
  }
  if (!Number.isFinite(args.sizeSol) || args.sizeSol <= 0) {
    return { ok: false, error: "Order size must be more than 0 SOL." };
  }
  if (args.sizeSol > state.balanceSol + 1e-9) {
    return {
      ok: false,
      error: `Not enough paper SOL — balance is ${state.balanceSol.toFixed(4)} SOL, order is ${args.sizeSol} SOL.`,
    };
  }
  if (!Number.isFinite(args.quotedPriceUsd) || args.quotedPriceUsd <= 0) {
    return { ok: false, error: "No live price for this token right now — try refreshing." };
  }
  if (!Number.isFinite(args.solPriceUsd) || args.solPriceUsd <= 0) {
    return { ok: false, error: "No live SOL price right now — try refreshing." };
  }

  const orderUsd = args.sizeSol * args.solPriceUsd;
  // Entry-liquidity guard (design §2/§6): last minute's volume must cover
  // 2x the order, otherwise the fill would be trading into an illiquid minute.
  if (args.lastMinuteVolumeUsd !== null) {
    const required = GUARD_MULTIPLIER * orderUsd;
    if (args.lastMinuteVolumeUsd < required) {
      return {
        ok: false,
        error:
          `Entry-liquidity guard: last-minute volume is $${args.lastMinuteVolumeUsd.toFixed(2)} but this order needs at least $${required.toFixed(2)} (2× order size). ` +
          `Reduce the size or wait for a more active minute.`,
      };
    }
  }

  const execPrice = args.quotedPriceUsd * (1 + EXECUTION_WORSENING);
  const tokenAmount = orderUsd / execPrice;
  const feesUsd = orderUsd * EXECUTION_WORSENING;

  const position: Position = {
    id: uid(),
    mint: args.mint,
    symbol: args.symbol,
    poolAddress: args.poolAddress,
    entryPriceUsd: args.quotedPriceUsd,
    entrySolPriceUsd: args.solPriceUsd,
    sizeSol: args.sizeSol,
    tokenAmount,
    openedAt: iso(nowMs),
    reason: args.reason.trim() || "Manual paper buy",
  };

  const entry: JournalEntry = {
    id: uid(),
    at: iso(nowMs),
    kind: "buy",
    mint: args.mint,
    symbol: args.symbol,
    sizeSol: args.sizeSol,
    tokenAmount,
    quotedPriceUsd: args.quotedPriceUsd,
    execPriceUsd: execPrice,
    feesUsd,
    haircutUsd: null,
    realisedPnlSol: null,
    reason: position.reason,
    note:
      args.lastMinuteVolumeUsd === null
        ? "Guard could not run — no recent trade tape. Fill used the live quoted price."
        : `Guard passed — last-minute volume $${args.lastMinuteVolumeUsd.toFixed(2)} covered 2× the $${orderUsd.toFixed(2)} order.`,
  };

  return {
    ok: true,
    state: {
      ...state,
      balanceSol: state.balanceSol - args.sizeSol,
      positions: [...state.positions, position],
      journal: [...state.journal, entry],
      updatedAt: iso(nowMs),
    },
    receipt: {
      kind: "buy",
      mint: args.mint,
      symbol: args.symbol,
      sizeSol: args.sizeSol,
      tokenAmount,
      quotedPriceUsd: args.quotedPriceUsd,
      execPriceUsd: execPrice,
      feesUsd,
      haircutUsd: 0,
      haircutApplied: false,
      realisedPnlSol: null,
      balanceSol: state.balanceSol - args.sizeSol,
      at: iso(nowMs),
    },
  };
}

export function sell(state: LedgerState, args: SellArgs): EngineResult {
  const nowMs = args.nowMs ?? Date.now();
  const position = state.positions.find((p) => p.id === args.positionId);
  if (!position) {
    return { ok: false, error: "That position is already closed or does not exist." };
  }
  if (!Number.isFinite(args.quotedPriceUsd) || args.quotedPriceUsd <= 0) {
    return { ok: false, error: "No live price for this token right now — try refreshing." };
  }
  if (!Number.isFinite(args.solPriceUsd) || args.solPriceUsd <= 0) {
    return { ok: false, error: "No live SOL price right now — try refreshing." };
  }

  const execPrice = args.quotedPriceUsd * (1 - EXECUTION_WORSENING);
  const grossUsd = position.tokenAmount * execPrice;
  const feesUsd = position.tokenAmount * args.quotedPriceUsd * EXECUTION_WORSENING;

  // Flatten haircut: a pool with no trade in 10 minutes does not exit at
  // last price. The haircut is explicit in the receipt and the journal.
  const stale = isStale(args.lastTradeAt, nowMs);
  const haircutUsd = stale ? grossUsd * HAIRCUT_RATE : 0;
  const netUsd = grossUsd - haircutUsd;
  const solReceived = netUsd / args.solPriceUsd;
  const realisedPnlSol = solReceived - position.sizeSol;

  const entry: JournalEntry = {
    id: uid(),
    at: iso(nowMs),
    kind: "sell",
    mint: position.mint,
    symbol: position.symbol,
    sizeSol: solReceived,
    tokenAmount: position.tokenAmount,
    quotedPriceUsd: args.quotedPriceUsd,
    execPriceUsd: execPrice,
    feesUsd,
    haircutUsd: stale ? haircutUsd : null,
    realisedPnlSol,
    reason: args.reason.trim() || "Manual paper sell",
    note: stale
      ? `Illiquid exit — no trade in the last 10 min, so a 20% flatten haircut (−$${haircutUsd.toFixed(2)}) was applied.`
      : "Liquid exit — last trade within the last 10 min, no haircut.",
  };

  return {
    ok: true,
    state: {
      ...state,
      balanceSol: state.balanceSol + solReceived,
      positions: state.positions.filter((p) => p.id !== position.id),
      journal: [...state.journal, entry],
      updatedAt: iso(nowMs),
    },
    receipt: {
      kind: "sell",
      mint: position.mint,
      symbol: position.symbol,
      sizeSol: solReceived,
      tokenAmount: position.tokenAmount,
      quotedPriceUsd: args.quotedPriceUsd,
      execPriceUsd: execPrice,
      feesUsd,
      haircutUsd,
      haircutApplied: stale,
      realisedPnlSol,
      balanceSol: state.balanceSol + solReceived,
      at: iso(nowMs),
    },
  };
}

// Reset restores the 10 SOL bank. Open positions are discarded (their entry
// SOL is not refunded) and the discard is written into the journal, so a
// reset can never silently erase a losing book. Stats are computed from the
// journal after the latest reset entry.
export function resetBank(state: LedgerState, nowMs = Date.now()): LedgerState {
  const discarded = state.positions;
  const note =
    discarded.length === 0
      ? "Bank reset to 10 SOL. No open positions."
      : `Bank reset to 10 SOL. ${discarded.length} open position(s) discarded at entry (no refund): ` +
        discarded
          .map((p) => `${p.symbol} ${p.sizeSol.toFixed(4)} SOL`)
          .join(", ") +
        ".";
  return {
    ...state,
    balanceSol: START_BANK_SOL,
    positions: [],
    updatedAt: iso(nowMs),
    journal: [
      ...state.journal,
      {
        id: uid(),
        at: iso(nowMs),
        kind: "reset",
        mint: null,
        symbol: null,
        sizeSol: null,
        tokenAmount: null,
        quotedPriceUsd: null,
        execPriceUsd: null,
        feesUsd: null,
        haircutUsd: null,
        realisedPnlSol: null,
        reason: "Bank reset",
        note,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Honest stats. Everything is computed from the journal after the latest
// reset, so a reset starts a clean scoreboard without deleting history.
// ---------------------------------------------------------------------------

export interface PositionMark {
  position: Position;
  currentPriceUsd: number | null;
  unrealisedPnlSol: number | null;
  stale: boolean; // known stale (last trade > 10 min ago)
  staleUnknown: boolean; // no tape for this token, so staleness is unknown
}

export interface MarkPrice {
  priceUsd: number | null;
  lastTradeAt: string | null;
}

export interface Stats {
  closedTrades: number;
  wins: number;
  losses: number;
  winRate: number | null; // null until at least 1 closed trade
  winRateCiLow: number | null; // Wilson 95% interval
  winRateCiHigh: number | null;
  realisedPnlSol: number;
  realisedPnlPct: number; // vs the 10 SOL bank
  avgWinSol: number | null;
  avgLossSol: number | null;
  maxDrawdownSol: number;
  maxDrawdownPct: number;
  openPositions: number;
  unrealisedPnlSol: number;
  balanceSol: number;
  equitySol: number; // balance + open positions marked at current prices
}

// Wilson score interval (95%, z = 1.96) — the honest way to report a win
// rate from a small sample. A bare "80% winrate" from 5 trades is a lie
// by omission; the interval shows it.
export function wilsonCI(
  wins: number,
  n: number,
  z = 1.96,
): { low: number; high: number } | null {
  if (n <= 0) return null;
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return {
    low: Math.max(0, (centre - margin) / denom),
    high: Math.min(1, (centre + margin) / denom),
  };
}

export function markPositions(
  state: LedgerState,
  marks: Record<string, MarkPrice>,
  solPriceUsd: number | null,
  nowMs = Date.now(),
): PositionMark[] {
  return state.positions.map((position) => {
    const mark = marks[position.mint];
    // Unrealised marks only take the haircut when staleness is KNOWN.
    // A token whose tape we have not loaded is "unknown", not "dead" —
    // assuming a haircut there would understate the book for no reason.
    // (Actual sells stay conservative: sell() treats unknown as stale.)
    const staleUnknown = !mark?.lastTradeAt;
    const stale = !staleUnknown && isStale(mark.lastTradeAt, nowMs);
    if (!mark || mark.priceUsd === null || !solPriceUsd || solPriceUsd <= 0) {
      return { position, currentPriceUsd: mark?.priceUsd ?? null, unrealisedPnlSol: null, stale, staleUnknown };
    }
    const execPrice = mark.priceUsd * (1 - EXECUTION_WORSENING);
    const grossUsd = position.tokenAmount * execPrice;
    const netUsd = stale ? grossUsd * (1 - HAIRCUT_RATE) : grossUsd;
    return {
      position,
      currentPriceUsd: mark.priceUsd,
      unrealisedPnlSol: netUsd / solPriceUsd - position.sizeSol,
      stale,
      staleUnknown,
    };
  });
}

export function computeStats(
  state: LedgerState,
  marks: Record<string, MarkPrice>,
  solPriceUsd: number | null,
  nowMs = Date.now(),
): Stats {
  const lastResetIdx = state.journal.reduce(
    (acc, e, i) => (e.kind === "reset" ? i : acc),
    -1,
  );
  const session = state.journal.slice(lastResetIdx + 1);
  const sells = session.filter(
    (e) => e.kind === "sell" && e.realisedPnlSol !== null,
  );

  const closedTrades = sells.length;
  const wins = sells.filter((e) => (e.realisedPnlSol ?? 0) > 0).length;
  const losses = sells.filter((e) => (e.realisedPnlSol ?? 0) < 0).length;
  const realisedPnlSol = sells.reduce((s, e) => s + (e.realisedPnlSol ?? 0), 0);
  const winPnl = sells
    .filter((e) => (e.realisedPnlSol ?? 0) > 0)
    .map((e) => e.realisedPnlSol ?? 0);
  const lossPnl = sells
    .filter((e) => (e.realisedPnlSol ?? 0) < 0)
    .map((e) => e.realisedPnlSol ?? 0);
  const ci = wilsonCI(wins, closedTrades);

  // Equity curve for max drawdown: bank at reset, then each close, then the
  // current marked-to-market equity as the final point.
  const marked = markPositions(state, marks, solPriceUsd, nowMs);
  const unrealisedPnlSol = marked.reduce(
    (s, m) => s + (m.unrealisedPnlSol ?? 0),
    0,
  );
  const equityPoints: number[] = [START_BANK_SOL];
  let running = START_BANK_SOL;
  for (const s of sells) {
    running += s.realisedPnlSol ?? 0;
    equityPoints.push(running);
  }
  equityPoints.push(state.balanceSol + unrealisedPnlSol);
  let peak = equityPoints[0];
  let maxDdSol = 0;
  let maxDdPct = 0;
  for (const eq of equityPoints) {
    if (eq > peak) peak = eq;
    const dd = peak - eq;
    if (dd > maxDdSol) {
      maxDdSol = dd;
      maxDdPct = peak > 0 ? (dd / peak) * 100 : 0;
    }
  }

  return {
    closedTrades,
    wins,
    losses,
    winRate: closedTrades > 0 ? wins / closedTrades : null,
    winRateCiLow: ci ? ci.low : null,
    winRateCiHigh: ci ? ci.high : null,
    realisedPnlSol,
    realisedPnlPct: (realisedPnlSol / START_BANK_SOL) * 100,
    avgWinSol: winPnl.length > 0 ? winPnl.reduce((a, b) => a + b, 0) / winPnl.length : null,
    avgLossSol: lossPnl.length > 0 ? lossPnl.reduce((a, b) => a + b, 0) / lossPnl.length : null,
    maxDrawdownSol: maxDdSol,
    maxDrawdownPct: maxDdPct,
    openPositions: state.positions.length,
    unrealisedPnlSol,
    balanceSol: state.balanceSol,
    equitySol: state.balanceSol + unrealisedPnlSol,
  };
}
