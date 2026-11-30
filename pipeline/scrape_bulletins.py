"""Download the raw HTML of every issuance in the index (both languages).

Resumable: every attempt is appended to data/index/fetch_log.jsonl, and URLs whose
latest attempt succeeded are skipped. URLs that failed server-side are skipped by
default too (so reruns don't hammer a broken endpoint); pass retry_failed=True to
try them again.
"""
from __future__ import annotations

import gzip
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from tqdm import tqdm

from .config import FETCH_LOG, RAW_BULLETINS, ensure_dirs
from .http import PoliteSession
from .scrape_index import load_index

OK_STATUSES = {"ok", "english_unavailable"}


def raw_path(url: str, lang: str) -> Path:
    m = re.search(r"/bulletin/([\w-]+)\?bid=(\d+)", url)
    if not m:
        raise ValueError(f"unrecognised bulletin url: {url}")
    endpoint, bid = m.groups()
    return RAW_BULLETINS / endpoint / f"{bid}_{lang}.html.gz"


def classify(status_code: int, text: str) -> str:
    if status_code != 200:
        return f"http_{status_code}"
    if "English version available starting" in text:
        return "english_unavailable"
    if "Database Exception" in text or "An internal server error occurred" in text:
        return "server_error"
    return "ok"


def load_log() -> dict[str, dict]:
    """Latest attempt per URL."""
    latest: dict[str, dict] = {}
    if FETCH_LOG.exists():
        with FETCH_LOG.open(encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    rec = json.loads(line)
                    latest[rec["url"]] = rec
    return latest


def targets_from_index() -> list[tuple[str, str]]:
    seen: dict[str, str] = {}
    for r in load_index():
        if r["fil_url"]:
            seen.setdefault(r["fil_url"], "fil")
        if r["en_url"]:
            seen.setdefault(r["en_url"], "en")
    return list(seen.items())


def fetch_all(
    workers: int = 4,
    rate: float = 3.0,
    retry_failed: bool = False,
    force: bool = False,
    endpoint_filter: str | None = None,
    limit: int | None = None,
) -> dict[str, int]:
    ensure_dirs()
    http = PoliteSession(rate_per_sec=rate)
    log = load_log()
    todo = []
    for url, lang in targets_from_index():
        if endpoint_filter and endpoint_filter not in url:
            continue
        # The legacy archive (2000-2020) currently returns HTTP 500 for everything;
        # probe_legacy() checks a few each run and backfills when it comes back.
        if "old-bulletin" in url and not (endpoint_filter and "old-bulletin" in endpoint_filter):
            continue
        prev = log.get(url)
        if not force and prev:
            # Already downloaded once (raw HTML may live only on the machine that
            # fetched it; parsed results are committed), so don't re-fetch.
            if prev["status"] in OK_STATUSES:
                continue
            if prev["status"] not in OK_STATUSES and not retry_failed:
                continue
        todo.append((url, lang))
    # Modern bulletins first (they work); legacy endpoint last.
    todo.sort(key=lambda t: ("old-bulletin" in t[0], t[0]))
    if limit:
        todo = todo[:limit]
    print(f"{len(todo)} URLs to fetch")

    lock = threading.Lock()
    counts: dict[str, int] = {}
    logf = FETCH_LOG.open("a", encoding="utf-8")

    def work(url: str, lang: str) -> str:
        try:
            resp = http.get(url)
            text = resp.text
            status = classify(resp.status_code, text)
            code = resp.status_code
        except Exception as e:  # network failure after retries
            status, code, text = "network_error", 0, ""
            err = repr(e)[:300]
        else:
            err = ""
        path = raw_path(url, lang)
        if status in OK_STATUSES:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            with gzip.open(tmp, "wt", encoding="utf-8") as g:
                g.write(text)
            tmp.replace(path)
        rec = {
            "url": url,
            "lang": lang,
            "status": status,
            "http": code,
            "bytes": len(text),
            "file": str(path.relative_to(RAW_BULLETINS)) if status in OK_STATUSES else "",
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        if err:
            rec["error"] = err
        with lock:
            logf.write(json.dumps(rec) + "\n")
            logf.flush()
            counts[status] = counts.get(status, 0) + 1
        return status

    try:
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = [ex.submit(work, u, l) for u, l in todo]
            bar = tqdm(as_completed(futs), total=len(futs), desc="bulletins", mininterval=5)
            for _ in bar:
                bar.set_postfix(counts, refresh=False)
    finally:
        logf.close()
    print("fetch results:", counts)
    return counts


def fetch_summary() -> dict[str, int]:
    out: dict[str, int] = {}
    for rec in load_log().values():
        key = f"{'legacy' if 'old-bulletin' in rec['url'] else 'modern'}:{rec['status']}"
        out[key] = out.get(key, 0) + 1
    return dict(sorted(out.items()))


def probe_legacy(n: int = 3) -> bool:
    """The 2000-2020 archive (/bulletin/old-bulletin) currently returns HTTP 500.
    Try a few legacy URLs; if any now works, backfill the whole legacy archive."""
    legacy = [(u, l) for u, l in targets_from_index() if "old-bulletin" in u]
    if not legacy:
        return False
    http = PoliteSession(rate_per_sec=1)
    step = max(1, len(legacy) // n)
    for url, _ in legacy[::step][:n]:
        try:
            r = http.get(url)
        except Exception:
            continue
        if classify(r.status_code, r.text) == "ok":
            print("legacy archive is reachable again - backfilling 2000-2020 bulletins")
            fetch_all(retry_failed=True, endpoint_filter="old-bulletin")
            return True
    print(f"legacy archive still unavailable ({n} probes)")
    return False
