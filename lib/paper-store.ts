// Paper ledger persistence — storage backend behind an interface, so the
// UI never knows where the ledger lives. Today the backend is localStorage
// (keyed by wallet address, no account or signup needed). When a Supabase
// project exists, add a SupabasePaperLedgerStore implementing the same
// interface and swap it in `paperLedgerStore` — no UI change required.

import type { LedgerState } from "./paper";

export interface PaperLedgerStore {
  load(wallet: string): LedgerState | null;
  save(wallet: string, state: LedgerState): void;
  clear(wallet: string): void;
}

function storageKey(wallet: string): string {
  return `lpt:ledger:${wallet}`;
}

function isLedgerState(v: unknown): v is LedgerState {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.wallet === "string" &&
    typeof o.balanceSol === "number" &&
    Array.isArray(o.positions) &&
    Array.isArray(o.journal)
  );
}

export class LocalStoragePaperLedgerStore implements PaperLedgerStore {
  load(wallet: string): LedgerState | null {
    if (typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(storageKey(wallet));
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isLedgerState(parsed)) return null;
      // Defensive: never trust a stored balance above the bank, or a
      // position list that is not an array of objects.
      if (parsed.balanceSol < 0 || parsed.balanceSol > 10_000) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  save(wallet: string, state: LedgerState): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(storageKey(wallet), JSON.stringify(state));
    } catch {
      // Storage full / private mode — the in-memory ledger still works for
      // this session; persistence is best-effort.
    }
  }

  clear(wallet: string): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(storageKey(wallet));
    } catch {
      // ignore
    }
  }
}

// Swap this binding for a Supabase-backed store later; the UI only ever
// talks to the PaperLedgerStore interface.
export const paperLedgerStore: PaperLedgerStore =
  new LocalStoragePaperLedgerStore();
