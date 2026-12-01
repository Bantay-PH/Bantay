import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { t } from "../lib/i18n";

/* Bottom-sheet behaviour for side panels on phones: a handle that toggles
   between a peek and a full view on tap, or follows a swipe up or down.
   On wider screens the handle is hidden by CSS and the panel is unchanged. */
export type SheetState = "peek" | "full";

export function useSheet(initial: SheetState = "peek") {
  const [state, setState] = useState<SheetState>(initial);
  const startY = useRef<number | null>(null);
  const toggle = () => setState((s) => (s === "full" ? "peek" : "full"));
  const handle = {
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      startY.current = e.clientY;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
      const dy = startY.current == null ? 0 : e.clientY - startY.current;
      startY.current = null;
      if (dy < -24) setState("full");
      else if (dy > 24) setState("peek");
      else toggle();
    },
    // keyboard activation (pointer taps are handled above)
    onClick: (e: MouseEvent<HTMLButtonElement>) => { if (e.detail === 0) toggle(); },
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => { if (e.key === "Escape") setState("peek"); },
  };
  return { state, setState, handle };
}

export function SheetHandle({ sheet, label }: { sheet: ReturnType<typeof useSheet>; label: string }) {
  const full = sheet.state === "full";
  return (
    <button className="sheet-handle" aria-label={full ? t("Collapse {label}", { label }) : t("Expand {label}", { label })} aria-expanded={full} {...sheet.handle}>
      <i />
    </button>
  );
}
