// React hook binding a wallet address to its paper ledger.
// Loads from the store on wallet change, persists every update, and keeps
// the in-memory state as the source of truth for the session.

import { useCallback, useEffect, useState } from "react";
import { activateLedger, createLedger, type LedgerState } from "./paper";
import { paperLedgerStore } from "./paper-store";

export function usePaperLedger(wallet: string | null) {
  const [ledger, setLedger] = useState<LedgerState | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    if (!wallet) {
      setLedger(null);
      setLoaded(true);
      return;
    }
    const stored = paperLedgerStore.load(wallet);
    setLedger(stored ?? createLedger(wallet));
    setLoaded(true);
  }, [wallet]);

  // Apply a pure state transition and persist the result.
  const apply = useCallback(
    (fn: (prev: LedgerState) => LedgerState) => {
      setLedger((prev) => {
        if (!prev || !wallet) return prev;
        const next = fn(prev);
        paperLedgerStore.save(wallet, next);
        return next;
      });
    },
    [wallet],
  );

  const activate = useCallback(
    (signature: string) => {
      apply((prev) => activateLedger(prev, signature));
    },
    [apply],
  );

  return { ledger, loaded, apply, activate };
}
