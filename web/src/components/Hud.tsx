import { useEffect, useRef } from "react";
import { hud } from "../lib/hud";

const pad = (n: number) => String(n).padStart(2, "0");
const fmtCoord = (v: number, pos: string, neg: string) =>
  Number.isFinite(v) ? `${Math.abs(v).toFixed(4)}°${v >= 0 ? pos : neg}` : "--.----°";

/* Satellite-feed overlay: framing brackets, live coordinates under the cursor,
   camera altitude, heading and a UTC clock. Static (no flicker). */
export function Hud({ label, fixed = false }: { label?: string; fixed?: boolean }) {
  const coords = useRef<HTMLSpanElement>(null);
  const alt = useRef<HTMLSpanElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (coords.current) {
        coords.current.textContent = hud.active
          ? `${fmtCoord(hud.lat, "N", "S")}  ${fmtCoord(hud.lon, "E", "W")}  ELEV ${Number.isFinite(hud.elev) ? Math.round(hud.elev).toLocaleString() + " M" : "n/a"}`
          : "MOVE CURSOR OVER TERRAIN";
      }
      if (alt.current) {
        alt.current.textContent = Number.isFinite(hud.altKm)
          ? `ALT ${hud.altKm >= 100 ? Math.round(hud.altKm).toLocaleString() : hud.altKm.toFixed(1)} KM  ·  HDG ${String(Math.round(((hud.heading % 360) + 360) % 360)).padStart(3, "0")}°`
          : "";
      }
      if (clock.current) {
        const d = new Date();
        clock.current.textContent = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className={`hud ${fixed ? "fixed" : ""}`} aria-hidden>
      <div className="hud-scan" />
      <i className="hud-frame" /><i className="hud-corner tl" /><i className="hud-corner tr" /><i className="hud-corner bl" /><i className="hud-corner br" />
      {label && <div className="hud-top mono"><span className="hud-live" /> {label} <span className="sep">/</span> <span ref={clock} /></div>}
      <div className="hud-bottom mono"><span ref={coords} /><span ref={alt} /></div>
    </div>
  );
}
