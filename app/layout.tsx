import type { Metadata } from "next";
import SolanaWalletProviders from "@/components/SolanaWalletProviders";
import "./globals.css";

export const metadata: Metadata = {
  title: "Longtail Paper Trader — Solana long-tail screener",
  description:
    "Solana long-tail token screener + paper-trading practice, powered by CoinGecko API onchain data. Paper only — no real trading, no financial advice.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">
        <SolanaWalletProviders>{children}</SolanaWalletProviders>
      </body>
    </html>
  );
}
