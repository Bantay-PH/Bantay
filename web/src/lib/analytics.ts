/* Opt-out for the Google tag loaded in index.html. The loader reads the same key before it
   starts, so opting out takes full effect from the next page load; this session is switched
   to "denied" straight away so nothing further is stored. */

const KEY = "bantay.analytics";

type Gtag = (...args: unknown[]) => void;

export function analyticsLive(): boolean {
  return location.hostname === "bantayph.app";
}

export function privacySignal(): boolean {
  const n = navigator as Navigator & { globalPrivacyControl?: boolean };
  return n.globalPrivacyControl === true || n.doNotTrack === "1";
}

export function analyticsOptedOut(): boolean {
  try {
    return localStorage.getItem(KEY) === "off";
  } catch {
    return false;
  }
}

export function setAnalyticsOptOut(off: boolean): void {
  try {
    if (off) localStorage.setItem(KEY, "off");
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: nothing to remember, and the tag cannot set cookies either */
  }
  const gtag = (window as Window & { gtag?: Gtag }).gtag;
  if (off && gtag) gtag("consent", "update", { analytics_storage: "denied" });
}
