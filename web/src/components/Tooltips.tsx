import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

/* One styled tooltip for the whole site, replacing the browser's `title` popups.

   Mark any element (HTML or SVG) with `data-tip="text"`, optionally
   `data-tip-head="Short heading"`. Hover shows it after a short delay (instantly
   when moving between tipped elements); keyboard focus shows it too; Escape,
   scrolling, clicking or navigating hides it. While visible, the target is
   linked to it with aria-describedby. */

const ID = "site-tooltip";
const GAP = 10, MARGIN = 8;

interface Tip { head: string | null; body: string; rect: DOMRect }

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const target = useRef<Element | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const warmUntil = useRef(0);
  const loc = useLocation();

  useEffect(() => {
    const find = (n: EventTarget | null) => (n instanceof Element ? n.closest("[data-tip]") : null);
    const hide = () => {
      window.clearTimeout(timer.current);
      if (target.current) {
        target.current.removeAttribute("aria-describedby");
        warmUntil.current = performance.now() + 450;
      }
      target.current = null;
      setTip(null);
    };
    const show = (t: Element, delay: number) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        const body = t.getAttribute("data-tip");
        if (!body || !t.isConnected) return;
        target.current?.removeAttribute("aria-describedby");
        target.current = t;
        t.setAttribute("aria-describedby", ID);
        setTip({ head: t.getAttribute("data-tip-head"), body, rect: t.getBoundingClientRect() });
      }, delay);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const t = find(e.target);
      if (t === target.current) return;
      if (!t) return hide();
      const warm = !!target.current || performance.now() < warmUntil.current;
      if (target.current) hide();
      show(t, warm ? 0 : 320);
    };
    // a lifted finger also "leaves" with no next target; only a mouse leaving the window should hide
    const onOut = (e: PointerEvent) => { if (e.pointerType !== "touch" && !e.relatedTarget) hide(); };
    const onFocus = (e: FocusEvent) => {
      const el = e.target as Element | null;
      const t = find(el);
      if (t && el?.matches(":focus-visible")) show(t, 0);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    const onDown = (e: PointerEvent) => {
      const t = find(e.target);
      if (e.pointerType === "touch" && t?.classList.contains("term")) {
        if (t === target.current) return hide();
        hide();
        return show(t, 0);
      }
      hide();
    };
    const opts = { capture: true, passive: true } as const;
    document.addEventListener("pointerover", onOver, opts);
    document.addEventListener("pointerout", onOut, opts);
    document.addEventListener("pointerdown", onDown, opts);
    document.addEventListener("focusin", onFocus, opts);
    document.addEventListener("focusout", hide, opts);
    document.addEventListener("keydown", onKey, opts);
    window.addEventListener("scroll", hide, opts);
    window.addEventListener("resize", hide, opts);
    return () => {
      document.removeEventListener("pointerover", onOver, opts);
      document.removeEventListener("pointerout", onOut, opts);
      document.removeEventListener("pointerdown", onDown, opts);
      document.removeEventListener("focusin", onFocus, opts);
      document.removeEventListener("focusout", hide, opts);
      document.removeEventListener("keydown", onKey, opts);
      window.removeEventListener("scroll", hide, opts);
      window.removeEventListener("resize", hide, opts);
      window.clearTimeout(timer.current);
    };
  }, []);

  // a page change never leaves a tooltip behind
  useEffect(() => {
    target.current?.removeAttribute("aria-describedby");
    target.current = null;
    setTip(null);
  }, [loc.pathname]);

  // place above the target (below if there's no room), kept inside the window
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const r = tip.rect, w = el.offsetWidth, h = el.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    const above = r.top - GAP - h >= MARGIN || r.bottom + GAP + h > vh - MARGIN;
    const cx = r.left + r.width / 2;
    const left = Math.min(Math.max(cx - w / 2, MARGIN), vw - w - MARGIN);
    const top = above ? r.top - GAP - h : r.bottom + GAP;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
    el.style.setProperty("--ax", `${Math.round(Math.min(Math.max(cx - left, 12), w - 12))}px`);
    el.dataset.place = above ? "top" : "bottom";
    el.style.visibility = "visible";
  }, [tip]);

  if (!tip) return null;
  return (
    <div ref={box} id={ID} role="tooltip" className="tip" style={{ visibility: "hidden", left: 0, top: 0 }}>
      {tip.head && <div className="tip-head">{tip.head}</div>}
      <div className="tip-body">{tip.body}</div>
    </div>
  );
}
