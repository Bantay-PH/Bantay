/* Sharing a view. Nothing is loaded from the social networks: each target is a plain link that
   opens only when the visitor chooses it. */
import { ROUTER_BASE } from "./i18n";

const ROUTER_PREFIX = ROUTER_BASE.replace(/\/$/, "");

export interface Shareable {
  /** short headline, used as the subject where a target has one */
  title: string;
  /** one or two sentences saying what the link shows */
  text: string;
  /** defaults to the page's current address, which already carries the language and the view */
  url?: string;
}

export const shareUrl = (s: Shareable) => s.url ?? window.location.href;
export const canNativeShare = () => typeof navigator !== "undefined" && typeof navigator.share === "function";

const enc = encodeURIComponent;
export function shareTargets(s: Shareable): { id: string; label: string; href: string }[] {
  const url = shareUrl(s), both = `${s.text} ${url}`;
  return [
    { id: "facebook", label: "Facebook", href: `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}` },
    { id: "x", label: "X", href: `https://twitter.com/intent/tweet?text=${enc(s.text)}&url=${enc(url)}` },
    { id: "whatsapp", label: "WhatsApp", href: `https://wa.me/?text=${enc(both)}` },
    { id: "telegram", label: "Telegram", href: `https://t.me/share/url?url=${enc(url)}&text=${enc(s.text)}` },
  ];
}

/** Build an address on this site for a view, keeping the current language. `path` starts with "/". */
export function viewUrl(path: string, params: Record<string, string | number | null | undefined> = {}): string {
  const q = Object.entries(params).filter(([, v]) => v != null && v !== "").map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join("&");
  return `${window.location.origin}${ROUTER_PREFIX}${path}${q ? `?${q}` : ""}`;
}
/** Count a share in the visit statistics (which button, which kind of page); no content is sent. */
export function trackShare(method: string, kind: string): void {
  (window as Window & { gtag?: (...a: unknown[]) => void }).gtag?.("event", "share", { method, content_type: kind });
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // older browsers and non-secure contexts
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}
