import type { AirModel } from "../lib/air";
import { AIR_CLASS, AIR_TINT, airAt } from "../lib/air";
import { t } from "../lib/i18n";

export const weekday = (iso: string) => new Date(`${iso}T12:00:00+08:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Manila" });
/** "Yesterday", "Today", then the weekday: the names of the days in the air outlook */
export const dayName = (a: AirModel, i: number, long = false) => (i === a.today ? t("Today") : i === a.today - 1 ? t("Yesterday") : long ? weekday(a.days[i]) : weekday(a.days[i]).split(" ")[0]);

/* The air outlook for one place as bars: height and colour by each day's average PM2.5.
   With `onDay` the bars are buttons that pick a day; without it they only show the numbers. */
export function DayBars({ air, lat, lon, day, onDay }: { air: AirModel; lat: number; lon: number; day: number; onDay?: (i: number) => void }) {
  const vals = air.days.map((_, i) => airAt(air, lat, lon, i));
  const max = Math.max(air.denr[1], ...vals.map((v) => v?.mean ?? 0));
  return (
    <div className="air-bars" role="group" aria-label={t("PM2.5 by day")}>
      {vals.map((v, i) => (
        <button key={air.days[i]} type="button" className={i === day ? "on" : ""} onClick={onDay ? () => onDay(i) : undefined} style={onDay ? undefined : { cursor: "default" }}
          data-tip-head={`${weekday(air.days[i])}${v ? ` · ${AIR_CLASS[v.cls]}` : ""}`}
          data-tip={v ? t("Daily average {mean} µg/m³; worst hour {peak}.", { mean: v.mean, peak: v.peak }) : t("No model value for this day.")}>
          <b className="tabular">{v ? v.mean : "n/a"}</b>
          <span className="air-bar"><i style={{ height: `${v ? Math.max(6, (v.mean / max) * 100) : 0}%`, background: v ? AIR_TINT[v.cls] : "transparent" }} /></span>
          <small>{dayName(air, i)}</small>
        </button>
      ))}
    </div>
  );
}
