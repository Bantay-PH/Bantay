"""Stable web addresses for every city and municipality: /town/<slug>.

Written once to web/public/data/admin/slugs.json and committed, so an address never changes
after search engines have indexed it, even if the town list is rebuilt. New towns get new
slugs; existing slugs are kept as they are.

A slug is the town's name without a leading "City of" ("City of Marikina" -> "marikina",
"Quezon City" -> "quezon-city"). Names shared by several towns get their province
("san-fernando-pampanga"); Metro Manila's districts and cities use "metro-manila".
"""
from __future__ import annotations

import json
import re
import unicodedata

from .config import WEB_DATA

OUT = WEB_DATA / "admin" / "slugs.json"


def _slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def _province(p: str | None) -> str:
    if not p:
        return ""
    if p.startswith("NCR"):
        return "metro-manila"
    return _slug(p)


def build() -> dict:
    rows = json.loads((WEB_DATA / "admin" / "munis.json").read_text())["rows"]
    old = json.loads(OUT.read_text())["slugs"] if OUT.exists() else {}
    by_id = {v: k for k, v in old.items()}
    base = {r[0]: _slug(re.sub(r"^city of ", "", r[1], flags=re.I)) for r in rows}
    count: dict[str, int] = {}
    for b in base.values():
        count[b] = count.get(b, 0) + 1
    slugs = dict(old)
    taken = set(old)
    for r in rows:
        tid = r[0]
        if tid in by_id:
            continue
        s = base[tid] if count[base[tid]] == 1 and base[tid] not in taken else f"{base[tid]}-{_province(r[2])}".strip("-")
        if s in taken:
            s = f"{s}-{tid}"
        slugs[s] = tid
        taken.add(s)
    OUT.write_text(json.dumps({"note": "town id by web address (/town/<slug>); committed so addresses never change",
                               "slugs": dict(sorted(slugs.items()))}, separators=(",", ":"), ensure_ascii=False))
    print(f"towns: {len(slugs)} slugs ({len(slugs) - len(old)} new) -> {OUT}")
    return slugs


if __name__ == "__main__":
    build()
