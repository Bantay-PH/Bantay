import { useEffect, useMemo, useState } from "react";
import type { Bulletin } from "../lib/data";
import { loadBulletins } from "../lib/data";
import { fmtDate } from "../lib/format";
import { AlertChip } from "./bits";
import { t } from "../lib/i18n";

export function BulletinCard({ b }: { b: Bulletin }) {
  return (
    <div className="bulletin-card">
      <div className="bc-head">
        <div>
          <div className="eyebrow">{b.type === "bulletin" ? "24-hour bulletin" : b.type}</div>
          <div className="bc-title">{b.title || fmtDate(b.date)}</div>
          <div className="mono faint" style={{ fontSize: 12 }}>{fmtDate(b.date)}</div>
        </div>
        {b.alert != null && <AlertChip level={b.alert} />}
      </div>
      {b.params && b.params.length > 0 && (
        <dl className="bc-params">
          {b.params.map((p, i) => (
            <div key={i}>
              <dt>{p.label}{p.sublabel ? <span className="faint"> · {p.sublabel}</span> : null}</dt>
              <dd>{p.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {b.body && <p className="bc-body">{b.body}</p>}
      <div className="bc-links">
        {b.en && <a className="btn" href={b.en} target="_blank" rel="noreferrer">{t("Original (English) ↗")}</a>}
        {b.fil && <a className="btn" href={b.fil} target="_blank" rel="noreferrer">{t("Orihinal (Filipino) ↗")}</a>}
      </div>
    </div>
  );
}

const TYPES = ["all", "bulletin", "advisory", "update", "raising", "lowering", "other"] as const;

export function BulletinArchive({ slug, count }: { slug: string; count: number }) {
  const [items, setItems] = useState<Bulletin[] | null>(null);
  const [q, setQ] = useState("");
  const [type, setType] = useState<(typeof TYPES)[number]>("all");
  const [open, setOpen] = useState<number | null>(null);
  const [limit, setLimit] = useState(40);

  useEffect(() => {
    setItems(null);
    loadBulletins(slug).then(setItems).catch(() => setItems([]));
  }, [slug]);

  const filtered = useMemo(() => {
    if (!items) return [];
    const needle = q.trim().toLowerCase();
    return items.filter((b) => {
      const t = b.type.toLowerCase();
      if (type !== "all") {
        if (type === "other" ? ["bulletin", "advisory", "update", "raising", "lowering"].includes(t) : t !== type) return false;
      }
      if (!needle) return true;
      const hay = `${b.date} ${b.title} ${b.body ?? ""} ${(b.params ?? []).map((p) => p.value).join(" ")}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [items, q, type]);

  return (
    <div className="archive">
      <div className="archive-controls">
        <input className="search" placeholder={`Search ${count.toLocaleString()} issuances, e.g. "phreatic", "lava", "tremor"`}
          value={q} onChange={(e) => (setQ(e.target.value), setLimit(40))} />
        <div className="seg">
          {TYPES.map((t) => (
            <button key={t} className={type === t ? "on" : ""} onClick={() => (setType(t), setLimit(40))}>{t === "all" ? "All" : t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
      </div>
      {!items ? (
        <div className="faint" style={{ padding: 24 }}>{t("Loading archive…")}</div>
      ) : (
        <>
          <div className="faint" style={{ fontSize: 12, margin: "4px 2px 10px" }}>{filtered.length.toLocaleString()} matching</div>
          <ul className="archive-list">
            {filtered.slice(0, limit).map((b, i) => (
              <li key={`${b.date}-${b.type}-${i}`} className={open === i ? "open" : ""}>
                <button className="arch-row" onClick={() => setOpen(open === i ? null : i)}>
                  <span className="mono date">{b.date}</span>
                  <span className="type">{b.type}</span>
                  <span className="summary">{summarise(b)}</span>
                  {b.alert != null ? <AlertChip level={b.alert} compact /> : <span />}
                </button>
                {open === i && <BulletinCard b={b} />}
              </li>
            ))}
          </ul>
          {filtered.length > limit && (
            <button className="btn" style={{ marginTop: 12 }} onClick={() => setLimit((l) => l + 80)}>{t("Show more")}</button>
          )}
        </>
      )}
    </div>
  );
}

function summarise(b: Bulletin): string {
  if (b.params?.length) {
    const s = b.params.find((p) => /seism/i.test(p.label));
    const so2 = b.params.find((p) => /sulfur|so2/i.test(p.label));
    return [s?.value, so2 ? `SO₂ ${so2.value.replace(/\s*\(.*\)/, "")}` : null].filter(Boolean).join(" · ");
  }
  return (b.title || b.body || "").slice(0, 140);
}
