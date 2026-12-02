import Link from "next/link";
import PaperTrading from "@/components/PaperTrading";

export default function PortfolioPage() {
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
          <div>
            <h1 className="text-xl font-bold tracking-tight">
              Paper portfolio{" "}
              <span className="rounded bg-amber-500/15 px-2 py-0.5 align-middle text-[11px] font-semibold text-amber-300">
                PAPER ONLY
              </span>
            </h1>
            <p className="text-sm text-zinc-400">
              Your virtual 10 SOL bank, open positions, honest stats and trade
              journal — keyed to your connected wallet.
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5">
        <PaperTrading />
        <p className="mt-4 text-center text-xs text-zinc-500">
          To open a new position, pick a token from the{" "}
          <Link href="/" className="font-semibold text-indigo-400 hover:text-indigo-300">
            discovery feed
          </Link>{" "}
          and trade from its detail page.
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
