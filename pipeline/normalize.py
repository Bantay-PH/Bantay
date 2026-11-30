"""Map verbatim bulletin PARAMETERS rows to numeric features.

Bulletin phrasing varies by observatory, era and language (Filipino-only before
13 Sep 2021), so extraction is keyword/regex based and deliberately tolerant.
Anything not understood remains available verbatim in parameters_long.csv.
"""
from __future__ import annotations

import re
from datetime import datetime

MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7,
    "august": 8, "september": 9, "october": 10, "november": 11, "december": 12,
    # Filipino
    "enero": 1, "pebrero": 2, "marso": 3, "abril": 4, "mayo": 5, "hunyo": 6, "hulyo": 7,
    "agosto": 8, "setyembre": 9, "oktubre": 10, "nobyembre": 11, "disyembre": 12,
}
MONTH_ABBR = {k[:3]: v for k, v in MONTHS.items() if k in (
    "january", "february", "march", "april", "may", "june", "july", "august",
    "september", "october", "november", "december")}

NUM = r"(\d[\d,]*(?:\.\d+)?)"
DATE_IN_PARENS = re.compile(r"\(([^()]*\d{4}[^()]*)\)")


def _num(s: str) -> float:
    return float(s.replace(",", ""))


def parse_date_text(s: str) -> str | None:
    """'23 October 2026' / '15 Abril 2021' / 'Oct 23, 2026' -> '2026-10-23'."""
    s = s.strip().lower().replace(".", " ")
    m = re.search(r"(\d{1,2})\s+([a-z]+)\s+(\d{4})", s)
    if m:
        d, mon, y = m.groups()
    else:
        m = re.search(r"([a-z]+)\s+(\d{1,2}),?\s+(\d{4})", s)
        if not m:
            return None
        mon, d, y = m.groups()
    mo = MONTHS.get(mon) or MONTH_ABBR.get(mon[:3])
    if not mo:
        return None
    try:
        return datetime(int(y), mo, int(d)).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _measurement(value: str) -> tuple[float | None, str | None]:
    """'328 tonnes / day (27 November 2026)' -> (328.0, '2026-11-27')."""
    v = None
    m = re.search(NUM, value)
    if m:
        v = _num(m.group(1))
    dm = DATE_IN_PARENS.search(value)
    return v, (parse_date_text(dm.group(1)) if dm else None)


# --- seismicity --------------------------------------------------------------

SEISMIC_PATTERNS = {
    # name: regex capturing a count that precedes the signal noun
    "veq": rf"{NUM}\s*(?:\(\s*\d+\s*\)\s*)?(?:volcanic|bulkanikong)?\s*(?:earthquakes?|lindol|quakes?)",
    "tremor_events": rf"{NUM}\s*(?:volcanic\s+)?tremor(?:\s+events?)?",
    "rockfall": rf"{NUM}\s*rockfall",
    "pdc": rf"{NUM}\s*(?:pyroclastic density currents?|PDC)",
    "lf_events": rf"{NUM}\s*low[- ]frequency",
    "hybrid": rf"{NUM}\s*hybrid",
    "explosion_events": rf"{NUM}\s*(?:explosion|explosive|ash emission|eruption|phreatic|steam-driven)",
    "lava_collapse": rf"{NUM}\s*(?:lava\s+)?(?:front\s+)?collapse",
}
TREMOR_MINUTES = re.compile(r"lasting\s+(\d+)\s*(?:to|-|–)\s*(\d+)\s*minutes?|lasting\s+(\d+)\s*minutes?", re.I)
TREMOR_HOURS = re.compile(r"(\d+(?:\.\d+)?)\s*(?:hours?|oras)\s*(?:of\s+)?(?:volcanic\s+)?tremor|tremor[^;]*?(\d+(?:\.\d+)?)\s*hours?", re.I)


def parse_seismicity(value: str) -> dict:
    v = value.replace("\xa0", " ")
    out: dict = {}
    low = v.lower()
    for name, pat in SEISMIC_PATTERNS.items():
        tot = 0.0
        hit = False
        for m in re.finditer(pat, v, re.I):
            tot += _num(m.group(1))
            hit = True
        if hit:
            out[name] = tot
    # Bare leading number ("7 volcanic earthquakes" renders as "7" + noun on next span)
    if "veq" not in out:
        m = re.match(rf"\s*{NUM}\b", v)
        if m and ("earthquake" in low or "lindol" in low or len(low) < 6):
            out["veq"] = _num(m.group(1))
    mins = []
    for m in TREMOR_MINUTES.finditer(v):
        a, b, c = m.groups()
        if a:
            mins += [int(a), int(b)]
        elif c:
            mins.append(int(c))
    if mins:
        out["tremor_max_minutes"] = max(mins)
    m = TREMOR_HOURS.search(v)
    if m:
        out["tremor_hours"] = float(m.group(1) or m.group(2))
    if re.search(r"continuous|tuloy-tuloy|tuluy-tuloy|non-stop", low) and "tremor" in low:
        out["tremor_continuous"] = 1
    if re.search(r"harmonic", low):
        out["tremor_harmonic"] = 1
    return out


# --- plume, deformation, misc -------------------------------------------------

def parse_plume(value: str) -> dict:
    low = value.lower()
    out: dict = {}
    m = re.search(rf"{NUM}\s*(?:meters?|metro|m\b)", low)
    if m:
        out["plume_height_m"] = _num(m.group(1))
    m = re.search(rf"{NUM}\s*(?:km|kilometers?)\b", low)
    if m and "plume_height_m" not in out:
        out["plume_height_m"] = _num(m.group(1)) * 1000
    strength = None
    for word, score in (("voluminous", 3), ("malakas", 3), ("strong", 3), ("moderate", 2), ("katamtaman", 2),
                        ("weak", 1), ("mahina", 1), ("bahagya", 1), ("no emission", 0), ("walang", 0)):
        if word in low:
            strength = score if strength is None else max(strength, score)
    if strength is not None:
        out["plume_strength"] = strength
    if re.search(r"ash|abo", low):
        out["plume_ash"] = 1
    if re.search(r"cloud|ulap|not observed|hindi", low) and "plume_height_m" not in out:
        out["plume_obscured"] = 1
    m = re.search(r"\b([a-z-]*(?:north|south|east|west)[a-z-]*)\s+(?:drift|direction)", low)
    if m:
        out["plume_drift"] = m.group(1)
    return out


def parse_deformation(value: str) -> dict:
    low = value.lower()
    out: dict = {}
    infl = bool(re.search(r"inflat|pamamaga|pag-umbok", low))
    defl = bool(re.search(r"deflat|pag-impis|pag-urong", low))
    out["deform_inflation"] = int(infl)
    out["deform_deflation"] = int(defl)
    out["deform_short_term_inflation"] = int(bool(re.search(r"short[- ]term inflation", low)))
    out["deform_short_term_deflation"] = int(bool(re.search(r"short[- ]term deflation", low)))
    # Net sign, short-term changes weighted as the more recent signal.
    out["deform_score"] = (
        1.0 * out["deform_short_term_inflation"] - 1.0 * out["deform_short_term_deflation"]
        + 0.5 * (infl and not out["deform_short_term_inflation"]) - 0.5 * (defl and not out["deform_short_term_deflation"])
    )
    return out


def parse_glow(value: str) -> dict:
    low = value.lower()
    for word, score in (("intense", 3), ("strong", 3), ("fair", 2), ("faint", 1), ("weak", 1), ("none", 0), ("no ", 0)):
        if word in low:
            return {"crater_glow": score}
    return {}


def parse_events(value: str) -> dict:
    """'1 moderately explosive eruption (2 minutes long)' / '3 ash emission events (10 to 78 minutes long)'."""
    low = value.lower()
    out: dict = {}
    for m in re.finditer(rf"{NUM}\s+([a-z \-]*?)(?:eruptions?|events?|emissions?)\b", low):
        n = _num(m.group(1))
        noun = m.group(0)
        if "ash emission" in noun:
            out["ash_emission_events"] = out.get("ash_emission_events", 0) + n
        elif "eruption" in noun or "explosi" in noun or "phreatic" in noun:
            out["eruption_events"] = out.get("eruption_events", 0) + n
    if "eruption_events" not in out and re.search(r"eruption|pagsabog|pagputok", low) and not re.search(r"\bno\b|walang", low):
        out["eruption_events"] = 1
    mins = [int(x) for grp in re.findall(r"\(([^)]*min[^)]*)\)", low) for x in re.findall(r"\d+", grp)]
    if mins:
        out["event_max_minutes"] = max(mins)
    if re.search(r"explosive|vulcanian|phreatomagmatic", low):
        out["eruption_explosive"] = 1
    if re.search(r"lava|strombolian|fountain", low):
        out["lava_activity"] = 1
    return out


def label_key(label: str) -> str:
    low = label.lower()
    if "eruption" in low or "pagsabog" in low or "pagputok" in low:
        return "eruption"
    if low.strip() in ("activity", "aktibidad"):
        return "activity"
    if "seism" in low or "lindol" in low:
        return "seismicity"
    if "sulfur" in low or "so2" in low or "asupre" in low:
        return "so2"
    if "carbon" in low or "co2" in low:
        return "co2"
    if "plume" in low or "usok" in low or "singaw" in low:
        return "plume"
    if "deform" in low or "pamamaga" in low:
        return "deformation"
    if "acid" in low:
        return "acidity"
    if "temp" in low:
        return "temperature"
    if "glow" in low or "liwanag" in low or "banaag" in low:
        return "glow"
    if "lava" in low:
        return "lava"
    if "pyroclastic" in low or "pdc" in low:
        return "pdc"
    if "upwelling" in low:
        return "upwelling"
    if "lahar" in low:
        return "lahar"
    return "other:" + re.sub(r"[^a-z0-9]+", "_", low).strip("_")


def normalize_parameters(params: list[dict], bulletin_date: str) -> dict:
    out: dict = {}
    other = []
    for p in params:
        key = label_key(p["label"])
        val = p["value"]
        if key == "seismicity":
            out.update(parse_seismicity(val))
            out["seismicity_text"] = val
        elif key == "so2":
            v, d = _measurement(val)
            out["so2_tpd"], out["so2_date"] = v, d
            out["so2_text"] = val
        elif key == "co2":
            v, d = _measurement(val)
            out["co2_tpd"], out["co2_date"] = v, d
        elif key == "plume":
            out.update(parse_plume(val))
            out["plume_text"] = val
        elif key == "deformation":
            out.update(parse_deformation(val))
            out["deformation_text"] = val
        elif key == "acidity":
            v, d = _measurement(val)
            out["lake_ph"], out["lake_ph_date"] = v, d
        elif key == "temperature":
            v, d = _measurement(val)
            out["lake_temp_c"], out["lake_temp_date"] = v, d
        elif key == "glow":
            out.update(parse_glow(val))
            out["glow_text"] = val
        elif key in ("eruption", "activity"):
            ev = parse_events(val)
            for k2, v2 in ev.items():
                out[k2] = out.get(k2, 0) + v2 if k2.endswith("events") else max(out.get(k2, 0), v2)
            out[f"{key}_text"] = val
        elif key in ("lava", "pdc", "upwelling", "lahar"):
            out[f"{key}_text"] = val
        else:
            other.append(f"{p['label']}: {val}")
    if other:
        out["other_text"] = " | ".join(other)
    return out
