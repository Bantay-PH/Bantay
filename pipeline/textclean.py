"""House style for anything shown on the site: no em dashes.

Applied by every web exporter, so third-party text (news headlines, bulletin
excerpts, storm data) is cleaned too. A bare em dash used as a "no value"
marker becomes "NA"; one used as punctuation becomes a spaced hyphen.
"""
from __future__ import annotations


def nodash(s: str) -> str:
    if s == "—":
        return "NA"
    return s.replace(" — ", " - ").replace("—", " - ")


def clean_strings(o):
    """Recursively apply `nodash` to every string (keys included) in a JSON-like object."""
    if isinstance(o, str):
        return nodash(o)
    if isinstance(o, dict):
        return {clean_strings(k) if isinstance(k, str) else k: clean_strings(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean_strings(v) for v in o]
    return o
