import { Suspense } from "react";
import TokenDetail from "@/components/TokenDetail";

export default async function TokenPage({
  params,
}: {
  params: Promise<{ mint: string }>;
}) {
  const { mint } = await params;
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-zinc-950 p-8 text-center text-sm text-zinc-400">
          Loading token…
        </div>
      }
    >
      <TokenDetail mint={mint} />
    </Suspense>
  );
}
