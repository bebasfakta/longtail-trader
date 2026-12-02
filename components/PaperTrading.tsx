// F3 — Paper trading panel.
// Buy/sell at live CoinGecko prices against a virtual 10 SOL bank, keyed to
// the connected wallet (localStorage today, Supabase later — see
// lib/paper-store.ts). The panel enforces the engine's honesty rules:
// entry-liquidity guard, 20% flatten haircut on stale closes, 1% fee +
// 1% slippage per side, realised-only PnL, win rate always with n and a
// Wilson 95% CI. No real trading, no funds moved — the only wallet
// interaction is a free Sign-In-with-Solana message signature.
"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import bs58 from "bs58";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Trade } from "@/lib/coingecko";
import {
  ACTIVATION_MESSAGE,
  buy,
  computeStats,
  EXECUTION_WORSENING,
  GUARD_MULTIPLIER,
  isStale,
  lastMinuteVolumeUsd,
  lastTradeAt,
  markPositions,
  resetBank,
  sell,
  SOL_MINT,
  START_BANK_SOL,
  type FillReceipt,
  type MarkPrice,
} from "@/lib/paper";
import { usePaperLedger } from "@/lib/usePaperLedger";
import { fmtPrice, fmtSol, fmtTime, fmtUsd, shortAddr } from "@/lib/format";

export interface TradeToken {
  mint: string;
  symbol: string;
  poolAddress: string;
  priceUsd: number | null;
  trades: Trade[];
}

interface PricesResponse {
  prices: { mint: string; priceUsd: number | null }[];
  solPriceUsd: number | null;
  fetchedAt: string;
  source?: string;
  cached?: boolean;
  stale?: boolean;
}

const SIZE_PRESETS = [0.1, 0.25, 0.5, 1];
const PRICE_REFRESH_MS = 30_000;

function pnlClass(n: number | null): string {
  if (n === null) return "text-zinc-400";
  if (n > 0) return "text-emerald-400";
  if (n < 0) return "text-rose-400";
  return "text-zinc-400";
}

function signed(n: number | null, digits = 4): string {
  if (n === null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${Math.abs(n).toFixed(digits)}`;
}

export default function PaperTrading({ token }: { token?: TradeToken | null }) {
  const wallet = useWallet();
  const walletAddress = wallet.publicKey?.toBase58() ?? null;
  const { ledger, loaded, apply, activate } = usePaperLedger(walletAddress);

  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [sizeSol, setSizeSol] = useState("0.1");
  const [sellPositionId, setSellPositionId] = useState("");
  const [reason, setReason] = useState("");
  const [receipt, setReceipt] = useState<FillReceipt | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const [prices, setPrices] = useState<Record<string, number | null>>({});
  const [solPriceUsd, setSolPriceUsd] = useState<number | null>(null);
  const [pricesFetchedAt, setPricesFetchedAt] = useState<string | null>(null);

  const thisTokenPositions = useMemo(
    () =>
      token
        ? (ledger?.positions.filter((p) => p.mint === token.mint) ?? [])
        : [],
    [ledger, token],
  );

  // Batch price refresh for open positions (+ this token + SOL). One batched
  // call every 30s, cached 20s server-side — inside the keyless budget.
  const refreshPrices = useCallback(async () => {
    const mints = new Set<string>([SOL_MINT]);
    if (token) mints.add(token.mint);
    for (const p of ledger?.positions ?? []) mints.add(p.mint);
    try {
      const res = await fetch(
        `/api/cg/prices?mints=${encodeURIComponent([...mints].join(","))}`,
      );
      const json = (await res.json()) as PricesResponse & { error?: string };
      if (!res.ok) return;
      const map: Record<string, number | null> = {};
      for (const p of json.prices) map[p.mint] = p.priceUsd;
      setPrices(map);
      setSolPriceUsd(json.solPriceUsd);
      setPricesFetchedAt(json.fetchedAt);
    } catch {
      // Keep the last prices; the detail page's own refresh still updates
      // the quoted price for this token.
    }
  }, [ledger?.positions, token]);

  useEffect(() => {
    void refreshPrices();
    const t = setInterval(() => void refreshPrices(), PRICE_REFRESH_MS);
    return () => clearInterval(t);
  }, [refreshPrices]);

  const marks = useMemo<Record<string, MarkPrice>>(() => {
    const m: Record<string, MarkPrice> = {};
    if (token) {
      m[token.mint] = {
        priceUsd: prices[token.mint] ?? token.priceUsd,
        lastTradeAt: lastTradeAt(token.trades),
      };
    }
    for (const p of ledger?.positions ?? []) {
      if (!m[p.mint]) m[p.mint] = { priceUsd: prices[p.mint] ?? null, lastTradeAt: null };
    }
    return m;
  }, [token, prices, ledger]);

  const marked = useMemo(
    () => (ledger ? markPositions(ledger, marks, solPriceUsd) : []),
    [ledger, marks, solPriceUsd],
  );
  const stats = useMemo(
    () => (ledger ? computeStats(ledger, marks, solPriceUsd) : null),
    [ledger, marks, solPriceUsd],
  );

  // Entry-liquidity guard inputs for the trade form.
  const lmVolume = token ? lastMinuteVolumeUsd(token.trades) : null;
  const sizeNum = parseFloat(sizeSol);
  const orderUsd =
    Number.isFinite(sizeNum) && solPriceUsd ? sizeNum * solPriceUsd : null;
  const guardMaxUsd = lmVolume !== null ? lmVolume / GUARD_MULTIPLIER : null;
  const guardFails =
    orderUsd !== null && guardMaxUsd !== null && orderUsd > guardMaxUsd;
  const tokenStale = token ? isStale(lastTradeAt(token.trades)) : false;

  const onActivate = useCallback(async () => {
    if (!wallet.publicKey) return;
    if (!wallet.signMessage) {
      setSignError(
        "This wallet cannot sign messages — try Phantom or Solflare.",
      );
      return;
    }
    setSigning(true);
    setSignError(null);
    try {
      const sig = await wallet.signMessage(
        new TextEncoder().encode(ACTIVATION_MESSAGE),
      );
      activate(bs58.encode(sig));
    } catch {
      setSignError("Signature rejected — the paper account stays inactive.");
    } finally {
      setSigning(false);
    }
  }, [wallet, activate]);

  const onBuy = useCallback(() => {
    if (!ledger || !token) return;
    const res = buy(ledger, {
      mint: token.mint,
      symbol: token.symbol,
      poolAddress: token.poolAddress,
      quotedPriceUsd: token.priceUsd ?? NaN,
      solPriceUsd: solPriceUsd ?? NaN,
      sizeSol: sizeNum,
      reason,
      lastMinuteVolumeUsd: lmVolume,
    });
    if (!res.ok) {
      setFormError(res.error);
      setReceipt(null);
      return;
    }
    apply(() => res.state);
    setReceipt(res.receipt);
    setFormError(null);
  }, [ledger, token, solPriceUsd, sizeNum, reason, lmVolume, apply]);

  const onSell = useCallback(() => {
    if (!ledger || !token) return;
    const res = sell(ledger, {
      positionId: sellPositionId,
      quotedPriceUsd: token.priceUsd ?? NaN,
      solPriceUsd: solPriceUsd ?? NaN,
      lastTradeAt: lastTradeAt(token.trades),
      reason,
    });
    if (!res.ok) {
      setFormError(res.error);
      setReceipt(null);
      return;
    }
    apply(() => res.state);
    setReceipt(res.receipt);
    setFormError(null);
    setSellPositionId("");
  }, [ledger, token, sellPositionId, solPriceUsd, reason, apply]);

  const onReset = useCallback(() => {
    if (!confirmReset) {
      setConfirmReset(true);
      setTimeout(() => setConfirmReset(false), 4000);
      return;
    }
    apply((prev) => resetBank(prev));
    setConfirmReset(false);
    setReceipt(null);
    setFormError(null);
  }, [confirmReset, apply]);

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-zinc-200">Paper trading</h2>
        <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
          PAPER ONLY
        </span>
        <span className="text-xs text-zinc-500">
          Virtual {START_BANK_SOL} SOL bank · no real money, no financial advice
        </span>
        <div className="ml-auto">
          <WalletMultiButton />
        </div>
      </div>

      {!loaded ? (
        <p className="mt-4 text-sm text-zinc-400">Loading paper account…</p>
      ) : !wallet.connected || !walletAddress ? (
        <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-sm text-zinc-300">
          <p>
            Connect a Solana wallet to paper trade. The wallet is only your
            identity for the paper portfolio — nothing is ever signed except
            one free activation message, and no SOL ever moves.
          </p>
          <div className="mt-3">
            <WalletMultiButton />
          </div>
        </div>
      ) : !ledger?.activated ? (
        <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-sm text-zinc-300">
          <p>
            Wallet connected:{" "}
            <span className="font-mono text-zinc-100">{shortAddr(walletAddress, 6, 6)}</span>
          </p>
          <p className="mt-2">
            Activate your paper account by signing a free message. It proves
            you own this wallet; it is not a transaction and it costs nothing.
          </p>
          <p className="mt-2 rounded bg-zinc-900 p-2 font-mono text-xs text-zinc-400">
            “{ACTIVATION_MESSAGE}”
          </p>
          <button
            onClick={() => void onActivate()}
            disabled={signing}
            className="mt-3 rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {signing ? "Waiting for signature…" : "Sign free activation message"}
          </button>
          {signError && <p className="mt-2 text-sm text-rose-300">{signError}</p>}
        </div>
      ) : (
        ledger && (
          <>
            {/* Bank summary */}
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <BankStat
                label="Paper balance"
                value={fmtSol(ledger.balanceSol)}
                sub={
                  solPriceUsd
                    ? `≈ ${fmtUsd(ledger.balanceSol * solPriceUsd)}`
                    : "SOL price loading…"
                }
              />
              <BankStat
                label="Open positions"
                value={`${ledger.positions.length}`}
                sub={
                  stats
                    ? `unrealised ${signed(stats.unrealisedPnlSol)} SOL (not profit)`
                    : "—"
                }
              />
              <BankStat
                label="Equity (marked)"
                value={fmtSol(stats?.equitySol ?? null)}
                sub="balance + open positions at live prices"
              />
              <BankStat
                label="SOL price"
                value={solPriceUsd ? fmtPrice(solPriceUsd) : "—"}
                sub={
                  pricesFetchedAt
                    ? `CoinGecko · as of ${fmtTime(pricesFetchedAt)}`
                    : "via CoinGecko token_price"
                }
              />
            </div>

            {/* Trade form (token detail only) */}
            {token && (
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-zinc-200">
                    Trade {token.symbol}
                  </h3>
                  <span className="font-mono text-sm text-zinc-100">
                    {fmtPrice(token.priceUsd)}
                  </span>
                  {tokenStale && (
                    <span className="rounded bg-rose-500/15 px-2 py-0.5 text-xs font-semibold text-rose-300">
                      Stale pool — sells take a 20% haircut
                    </span>
                  )}
                  <div className="ml-auto flex rounded-lg border border-zinc-700 bg-zinc-900 p-1">
                    {(["buy", "sell"] as const).map((s) => (
                      <button
                        key={s}
                        onClick={() => {
                          setSide(s);
                          setFormError(null);
                          setReceipt(null);
                        }}
                        className={`rounded-md px-3 py-1 text-sm font-semibold capitalize ${
                          side === s
                            ? s === "buy"
                              ? "bg-emerald-600 text-white"
                              : "bg-rose-600 text-white"
                            : "text-zinc-300 hover:text-white"
                        }`}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>

                {side === "buy" ? (
                  <div className="mt-3">
                    <label className="text-xs text-zinc-400">
                      Size (SOL)
                      <div className="mt-1 flex flex-wrap items-center gap-2">
                        {SIZE_PRESETS.map((v) => (
                          <button
                            key={v}
                            onClick={() => setSizeSol(String(v))}
                            className={`rounded-md border px-2.5 py-1.5 text-sm font-semibold ${
                              sizeNum === v
                                ? "border-indigo-500 bg-indigo-600 text-white"
                                : "border-zinc-700 text-zinc-300 hover:border-zinc-500"
                            }`}
                          >
                            {v} SOL
                          </button>
                        ))}
                        <input
                          value={sizeSol}
                          onChange={(e) => setSizeSol(e.target.value)}
                          inputMode="decimal"
                          aria-label="Custom size in SOL"
                          className="w-24 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 font-mono text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                    </label>
                    <label className="mt-3 block text-xs text-zinc-400">
                      Reason (goes in the journal)
                      <input
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. fresh pump.fun launch, GT score ok"
                        maxLength={120}
                        className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
                      />
                    </label>
                    <div className="mt-3 space-y-1 text-sm text-zinc-300">
                      <p>
                        Order:{" "}
                        <span className="font-mono text-zinc-100">
                          {Number.isFinite(sizeNum) ? `${sizeNum} SOL` : "—"}
                          {orderUsd !== null ? ` ≈ ${fmtUsd(orderUsd)}` : ""}
                        </span>
                        {orderUsd !== null && token.priceUsd ? (
                          <>
                            {" → "}
                            <span className="font-mono text-zinc-100">
                              ≈{" "}
                              {(orderUsd / (token.priceUsd * (1 + EXECUTION_WORSENING))).toLocaleString(
                                "en-US",
                                { maximumFractionDigits: 0 },
                              )}{" "}
                              {token.symbol}
                            </span>
                            <span className="text-zinc-500">
                              {" "}
                              (exec {fmtPrice(token.priceUsd * (1 + EXECUTION_WORSENING))}, incl.
                              1% fee + 1% slippage)
                            </span>
                          </>
                        ) : null}
                      </p>
                      <p>
                        Entry-liquidity guard:{" "}
                        {lmVolume === null ? (
                          <span className="text-amber-300">
                            no recent trade tape — guard could not run, fill
                            uses the live quoted price.
                          </span>
                        ) : (
                          <>
                            last-minute volume{" "}
                            <span className="font-mono text-zinc-100">
                              {fmtUsd(lmVolume)}
                            </span>
                            {" · "}max order{" "}
                            <span className="font-mono text-zinc-100">
                              {fmtUsd(guardMaxUsd)}
                            </span>{" "}
                            <span className="text-zinc-500">
                              (2× rule: volume must cover 2× the order)
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                    {guardFails && (
                      <p className="mt-2 rounded bg-rose-500/10 border border-rose-500/30 p-2 text-sm text-rose-300">
                        Guard would reject this order: last-minute volume{" "}
                        {fmtUsd(lmVolume)} is below 2× your order{" "}
                        {orderUsd !== null ? fmtUsd(orderUsd) : "—"}. Reduce
                        the size or wait for a more active minute.
                      </p>
                    )}
                    <button
                      onClick={onBuy}
                      disabled={
                        !Number.isFinite(sizeNum) ||
                        sizeNum <= 0 ||
                        sizeNum > ledger.balanceSol
                      }
                      className="mt-3 rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      Paper buy {token.symbol}
                    </button>
                    {Number.isFinite(sizeNum) && sizeNum > ledger.balanceSol && (
                      <p className="mt-2 text-sm text-rose-300">
                        Size exceeds your paper balance ({fmtSol(ledger.balanceSol)}).
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-3">
                    {thisTokenPositions.length === 0 ? (
                      <p className="text-sm text-zinc-400">
                        No open paper position in {token.symbol} — buy first,
                        then close it here.
                      </p>
                    ) : (
                      <>
                        <label className="text-xs text-zinc-400">
                          Position to close (full close)
                          <select
                            value={sellPositionId}
                            onChange={(e) => setSellPositionId(e.target.value)}
                            className="mt-1 block w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100"
                          >
                            <option value="">Select a position…</option>
                            {thisTokenPositions.map((p) => (
                              <option key={p.id} value={p.id}>
                                {fmtSol(p.sizeSol)} opened {fmtTime(p.openedAt)} @{" "}
                                {fmtPrice(p.entryPriceUsd)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="mt-3 block text-xs text-zinc-400">
                          Reason (goes in the journal)
                          <input
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="e.g. taking profit, pool going dead"
                            maxLength={120}
                            className="mt-1 w-full rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
                          />
                        </label>
                        {tokenStale && (
                          <p className="mt-2 rounded bg-rose-500/10 border border-rose-500/30 p-2 text-sm text-rose-300">
                            This pool has had no trade in the last 10 minutes.
                            Closing now applies a 20% flatten haircut to the
                            proceeds — a dead pool does not exit at last price.
                          </p>
                        )}
                        <button
                          onClick={onSell}
                          disabled={!sellPositionId}
                          className="mt-3 rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                        >
                          Paper sell {token.symbol}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {formError && (
                  <p className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 p-2 text-sm text-rose-300">
                    {formError}
                  </p>
                )}

                {receipt && (
                  <div className="mt-3 rounded border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
                    <p className="font-semibold text-emerald-300">
                      {receipt.kind === "buy" ? "Paper buy filled" : "Paper sell filled"} ·{" "}
                      {receipt.symbol}
                    </p>
                    <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-zinc-200 sm:grid-cols-3">
                      <ReceiptRow label="Quoted price" value={fmtPrice(receipt.quotedPriceUsd)} />
                      <ReceiptRow label="Exec price" value={fmtPrice(receipt.execPriceUsd)} />
                      <ReceiptRow
                        label="Tokens"
                        value={receipt.tokenAmount.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                      />
                      <ReceiptRow label="SOL" value={fmtSol(receipt.sizeSol)} />
                      <ReceiptRow label="Fees (1% + 1%)" value={fmtUsd(receipt.feesUsd)} />
                      {receipt.haircutApplied && (
                        <ReceiptRow
                          label="Haircut −20%"
                          value={`−${fmtUsd(receipt.haircutUsd)}`}
                        />
                      )}
                      {receipt.realisedPnlSol !== null && (
                        <ReceiptRow
                          label="Realised PnL"
                          value={`${signed(receipt.realisedPnlSol)} SOL`}
                        />
                      )}
                      <ReceiptRow label="Balance now" value={fmtSol(receipt.balanceSol)} />
                    </dl>
                  </div>
                )}
              </div>
            )}

            {/* Open positions */}
            <div className="mt-4">
              <h3 className="text-sm font-semibold text-zinc-200">
                Open positions ({ledger.positions.length})
              </h3>
              {ledger.positions.length === 0 ? (
                <p className="mt-2 text-sm text-zinc-400">
                  No open positions. Buy a token from its detail page to open one.
                </p>
              ) : (
                <div className="mt-2 overflow-x-auto rounded-lg border border-zinc-800">
                  <table className="w-full min-w-[720px] border-collapse bg-zinc-900 text-sm">
                    <thead>
                      <tr className="border-b border-zinc-800 text-left text-xs uppercase tracking-wide text-zinc-500">
                        <th className="px-3 py-2 font-medium">Token</th>
                        <th className="px-3 py-2 text-right font-medium">Entry</th>
                        <th className="px-3 py-2 text-right font-medium">Size</th>
                        <th className="px-3 py-2 text-right font-medium">Now</th>
                        <th className="px-3 py-2 text-right font-medium">Unrealised</th>
                        <th className="px-3 py-2 text-right font-medium">Opened</th>
                        <th className="px-3 py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {marked.map((m) => (
                        <tr
                          key={m.position.id}
                          className="border-b border-zinc-800/60 hover:bg-zinc-800/40"
                        >
                          <td className="px-3 py-2">
                            <Link
                              href={`/token/${m.position.mint}?pool=${m.position.poolAddress}`}
                              className="font-semibold text-indigo-400 hover:text-indigo-300"
                            >
                              {m.position.symbol}
                            </Link>
                            <div className="font-mono text-[11px] text-zinc-500">
                              {shortAddr(m.position.mint)}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {fmtPrice(m.position.entryPriceUsd)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {fmtSol(m.position.sizeSol)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {fmtPrice(m.currentPriceUsd)}
                            {m.stale && (
                              <span className="ml-1 rounded bg-rose-500/15 px-1 text-[10px] font-semibold text-rose-300">
                                STALE −20% on close
                              </span>
                            )}
                            {m.staleUnknown && (
                              <span className="ml-1 rounded bg-zinc-800 px-1 text-[10px] text-zinc-400">
                                tape n/a
                              </span>
                            )}
                          </td>
                          <td className={`px-3 py-2 text-right font-mono ${pnlClass(m.unrealisedPnlSol)}`}>
                            {m.unrealisedPnlSol === null
                              ? "—"
                              : `${signed(m.unrealisedPnlSol)} SOL`}
                            <span className="block text-[10px] text-zinc-500">
                              not profit until closed
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-xs text-zinc-400">
                            {fmtTime(m.position.openedAt)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <Link
                              href={`/token/${m.position.mint}?pool=${m.position.poolAddress}`}
                              className="font-semibold text-indigo-400 hover:text-indigo-300"
                            >
                              Trade →
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Honest stats */}
            {stats && (
              <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
                <h3 className="text-sm font-semibold text-zinc-200">
                  Honest stats{" "}
                  <span className="font-normal text-zinc-500">
                    — realised PnL only; open positions never count as profit
                  </span>
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <StatBox
                    label="Realised PnL"
                    value={`${signed(stats.realisedPnlSol)} SOL`}
                    sub={`${stats.realisedPnlPct >= 0 ? "+" : ""}${stats.realisedPnlPct.toFixed(1)}% of bank`}
                    tone={pnlClass(stats.realisedPnlSol)}
                  />
                  <StatBox
                    label="Trades closed"
                    value={`${stats.closedTrades}`}
                    sub={`${stats.wins} wins · ${stats.losses} losses`}
                  />
                  <StatBox
                    label="Win rate"
                    value={
                      stats.winRate === null
                        ? "—"
                        : `${(stats.winRate * 100).toFixed(0)}%`
                    }
                    sub={
                      stats.winRate === null
                        ? "No closed trades yet"
                        : `n=${stats.closedTrades} · 95% CI ${((stats.winRateCiLow ?? 0) * 100).toFixed(0)}–${((stats.winRateCiHigh ?? 0) * 100).toFixed(0)}%`
                    }
                  />
                  <StatBox
                    label="Avg win / avg loss"
                    value={`${stats.avgWinSol === null ? "—" : `+${stats.avgWinSol.toFixed(4)}`} / ${stats.avgLossSol === null ? "—" : stats.avgLossSol.toFixed(4)} SOL`}
                    sub="per closed trade"
                  />
                  <StatBox
                    label="Max drawdown"
                    value={`${stats.maxDrawdownSol.toFixed(4)} SOL`}
                    sub={`${stats.maxDrawdownPct.toFixed(1)}% from peak equity`}
                  />
                  <StatBox
                    label="Unrealised PnL"
                    value={`${signed(stats.unrealisedPnlSol)} SOL`}
                    sub="open positions, marked live — not profit"
                    tone={pnlClass(stats.unrealisedPnlSol)}
                  />
                </div>
                <p className="mt-3 text-xs leading-relaxed text-zinc-500">
                  Win rate is shown with its sample size and a Wilson 95%
                  confidence interval: a “50% win rate” from 2 trades could
                  really be 9–91%. Stats reset with the bank (see below) but
                  the journal keeps the full history.
                </p>
              </div>
            )}

            {/* Journal */}
            <div className="mt-4">
              <h3 className="text-sm font-semibold text-zinc-200">
                Trade journal ({ledger.journal.length})
              </h3>
              {ledger.journal.length === 0 ? (
                <p className="mt-2 text-sm text-zinc-400">
                  No fills yet. Every paper fill, reset and activation is
                  recorded here with its reason.
                </p>
              ) : (
                <div className="mt-2 max-h-96 overflow-y-auto rounded-lg border border-zinc-800">
                  <table className="w-full min-w-[760px] border-collapse bg-zinc-900 text-sm">
                    <thead className="sticky top-0 bg-zinc-900">
                      <tr className="border-b border-zinc-800 text-left text-xs uppercase tracking-wide text-zinc-500">
                        <th className="px-3 py-2 font-medium">Time</th>
                        <th className="px-3 py-2 font-medium">Event</th>
                        <th className="px-3 py-2 font-medium">Token</th>
                        <th className="px-3 py-2 text-right font-medium">SOL</th>
                        <th className="px-3 py-2 text-right font-medium">Exec price</th>
                        <th className="px-3 py-2 text-right font-medium">Fees</th>
                        <th className="px-3 py-2 text-right font-medium">Haircut</th>
                        <th className="px-3 py-2 text-right font-medium">Realised PnL</th>
                        <th className="px-3 py-2 font-medium">Reason / note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...ledger.journal].reverse().map((e) => (
                        <tr
                          key={e.id}
                          className="border-b border-zinc-800/60 align-top hover:bg-zinc-800/40"
                        >
                          <td className="px-3 py-2 font-mono text-xs text-zinc-400">
                            {fmtTime(e.at)}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                e.kind === "buy"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : e.kind === "sell"
                                    ? "bg-rose-500/15 text-rose-300"
                                    : e.kind === "reset"
                                      ? "bg-amber-500/15 text-amber-300"
                                      : "bg-indigo-500/15 text-indigo-300"
                              }`}
                            >
                              {e.kind.toUpperCase()}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-semibold text-zinc-100">
                            {e.symbol ?? "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {e.sizeSol !== null ? fmtSol(e.sizeSol) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {fmtPrice(e.execPriceUsd)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {e.feesUsd !== null ? fmtUsd(e.feesUsd) : "—"}
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-zinc-200">
                            {e.haircutUsd !== null ? `−${fmtUsd(e.haircutUsd)}` : "—"}
                          </td>
                          <td className={`px-3 py-2 text-right font-mono ${pnlClass(e.realisedPnlSol)}`}>
                            {e.realisedPnlSol === null
                              ? "—"
                              : `${signed(e.realisedPnlSol)} SOL`}
                          </td>
                          <td className="max-w-56 px-3 py-2 text-xs leading-snug text-zinc-400">
                            {e.reason}
                            {e.note && (
                              <span className="block text-zinc-500">{e.note}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Reset + disclosures */}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                onClick={onReset}
                className={`rounded-md border px-3 py-2 text-sm font-semibold ${
                  confirmReset
                    ? "border-rose-500 bg-rose-600 text-white"
                    : "border-zinc-700 text-zinc-300 hover:border-zinc-500"
                }`}
              >
                {confirmReset
                  ? "Click again to confirm reset — open positions are discarded, no refund"
                  : "Reset paper bank to 10 SOL"}
              </button>
              <p className="max-w-xl text-xs leading-relaxed text-zinc-500">
                Fills include 1% fee + 1% slippage per side. Closing a pool
                with no trade in 10 minutes takes a 20% flatten haircut. A
                buy is rejected when the last minute&apos;s volume is below
                2× the order size. Prices: CoinGecko API.{" "}
                <a
                  href="https://www.coingecko.com"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-zinc-300 hover:text-white"
                >
                  Powered by CoinGecko
                </a>
                . Paper trading only — no real money, no financial advice.
              </p>
            </div>
          </>
        )
      )}
    </div>
  );
}

function BankStat({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-0.5 truncate font-mono text-sm font-semibold text-zinc-100">
        {value}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-zinc-500">{sub}</div>
    </div>
  );
}

function StatBox({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: string;
}) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5">
      <div className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</div>
      <div className={`mt-0.5 font-mono text-sm font-semibold ${tone ?? "text-zinc-100"}`}>
        {value}
      </div>
      <div className="mt-0.5 text-[11px] leading-snug text-zinc-500">{sub}</div>
    </div>
  );
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</dt>
      <dd className="font-mono font-semibold text-zinc-100">{value}</dd>
    </div>
  );
}
