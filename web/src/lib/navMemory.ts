import { useEffect } from "react";

/* Remembers what the visitor just left (a volcano, an aftershock sequence or an
   active storm), so the map can open zoomed in on it and fly back out: the
   reverse of the fly-in that took them there.

   On a route change React renders the new page before the old page's effects
   clean up, so the home page reads `current` (still set by the page being left)
   during its first render; `last` covers a later remount within a few seconds. */
export type FocusKind = "volcano" | "quake" | "storm";
export interface Focus { kind: FocusKind; id: string }

let current: Focus | null = null;
let last: (Focus & { at: number }) | null = null;

export function rememberFocus(f: Focus) {
  last = { ...f, at: Date.now() };
}

/** Call from a detail page with what it shows (or null). */
export function useFocusMemory(kind: FocusKind, id: string | null | undefined) {
  useEffect(() => {
    if (!id) return;
    const f = { kind, id };
    current = f;
    return () => {
      if (current && current.kind === kind && current.id === id) current = null;
      rememberFocus(f);
    };
  }, [kind, id]);
}

/** Returns what the visitor is leaving or left moments ago, then forgets it. */
export function takeReturnFrom(maxAgeMs = 5000): Focus | null {
  const r = current ?? (last && Date.now() - last.at < maxAgeMs ? { kind: last.kind, id: last.id } : null);
  current = null;
  last = null;
  return r;
}

/** Keys shared by the home panel rows and the map beacons. Volcano keys are bare slugs. */
export const focusKey = (f: Focus) => (f.kind === "volcano" ? f.id : `${f.kind === "quake" ? "q" : "t"}:${f.id}`);

/* Whether the visitor has moved between pages in this session. A fresh page
   load also counts as a "POP" navigation, so this tells a real Back apart from
   a pasted link or a refresh. */
let navigated = false;
export const markNavigated = () => { navigated = true; };
export const hasNavigated = () => navigated;
