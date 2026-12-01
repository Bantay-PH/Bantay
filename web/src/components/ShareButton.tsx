import { useEffect, useRef, useState } from "react";
import { IS_TOUCH } from "../lib/device";
import { t } from "../lib/i18n";
import { canNativeShare, copyText, shareTargets, shareUrl, trackShare, type Shareable } from "../lib/share";

/* A share button. On phones and tablets it opens the system share sheet (Messenger, Viber, SMS
   and whatever else is installed); elsewhere it opens a small menu with "Copy link" and a few
   networks. `get` is called when the button is pressed, so the text always describes what is on
   screen at that moment. `kind` names the type of view for the visit statistics. */
export function ShareButton({ get, kind, className = "", up = false, left = false, compact = false }: {
  get: () => Shareable; kind: string; className?: string;
  /** open the menu above the button, or aligned to its left edge */
  up?: boolean; left?: boolean;
  /** icon only */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [data, setData] = useState<Shareable | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const press = async () => {
    const s = get();
    if (IS_TOUCH && canNativeShare()) {
      try {
        await navigator.share({ title: s.title, text: s.text, url: shareUrl(s) });
        trackShare("native", kind);
      } catch { /* the visitor closed the sheet */ }
      return;
    }
    setData(s);
    setCopied(false);
    setOpen((o) => !o);
  };
  const copy = async () => {
    if (!data) return;
    if (await copyText(shareUrl(data))) { setCopied(true); trackShare("copy", kind); }
  };

  return (
    <div className={`share ${up ? "up" : ""} ${left ? "left" : ""} ${className}`} ref={box}>
      <button type="button" className="btn share-btn" onClick={press} aria-haspopup="menu" aria-expanded={open}
        aria-label={compact ? t("Share") : undefined} data-tip={compact ? t("Share") : undefined}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 15V3.5M7.5 8 12 3.5 16.5 8M5 12.5v6A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-6" />
        </svg>
        {!compact && <span>{t("Share")}</span>}
      </button>
      {open && data && (
        <div className="share-menu glass" role="menu">
          <button type="button" role="menuitem" onClick={copy}>{copied ? t("Link copied") : t("Copy link")}</button>
          {shareTargets(data).map((x) => (
            <a key={x.id} role="menuitem" href={x.href} target="_blank" rel="noreferrer noopener"
              onClick={() => { trackShare(x.id, kind); setOpen(false); }}>{x.label}</a>
          ))}
        </div>
      )}
    </div>
  );
}
