"""Download the raw HTML of every issuance in the index (both languages).

Resumable: every attempt is appended to data/index/fetch_log.jsonl, and URLs whose
latest attempt succeeded are skipped. URLs that failed server-side are skipped by
default too (so reruns don't hammer a broken endpoint); pass retry_failed=True to
try them again.
"""
from __future__ import annotations

import gzip
import random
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

# Saved to disk. Only "ok" documents are parsed into the dataset (see parse_bulletins):
#   pdf          the legacy endpoint redirects some issuances to the original PDF
#   legacy_html  an HTML page from the legacy endpoint. Kept for the archive but not parsed: while
#                PHIVOLCS restores that archive it has served pages that do not match the index
#                (a 2009 Mayon entry returning a 2017 Bulusan bulletin, or the words "testing testing")
OK_STATUSES = {"ok", "english_unavailable", "pdf", "legacy_html"}
# A definite answer, so the URL is not asked for again on every run. "not_found" is the legacy
# endpoint's placeholder page; probe_legacy() rechecks a few each run in case they are restored.
FINAL_STATUSES = OK_STATUSES | {"not_found"}


def raw_path(url: str, lang: str, ext: str = "html.gz") -> Path:
    m = re.search(r"/bulletin/([\w-]+)\?bid=(\d+)", url)
    if not m:
        raise ValueError(f"unrecognised bulletin url: {url}")
    endpoint, bid = m.groups()
    return RAW_BULLETINS / endpoint / f"{bid}_{lang}.{ext}"


def classify(status_code: int, text: str, legacy: bool = False) -> str:
    if status_code != 200:
        return f"http_{status_code}"
    if "English version available starting" in text:
        return "english_unavailable"
    if "Database Exception" in text or "An internal server error occurred" in text:
        return "server_error"
    # The legacy endpoint answers HTTP 200 with the site's page shell and "FIle not Found" (sic)
    # for issuances it does not have. No genuine bulletin contains the phrase.
    if re.search(r"file not found", text, re.I):
        return "not_found"
    return "legacy_html" if legacy else "ok"


def judge(url: str, resp) -> tuple[str, str]:
    """(status, text) for a response. A PDF is recognised from its first bytes and never decoded as text."""
    if resp.status_code == 200 and resp.content[:5] == b"%PDF-":
        return "pdf", ""
    text = resp.text
    return classify(resp.status_code, text, legacy="old-bulletin" in url), text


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
    recheck_missing: bool = False,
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
            if prev["status"] == "not_found":
                if not recheck_missing:
                    continue
            elif not retry_failed:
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
            status, text = judge(url, resp)
            code = resp.status_code
            size = len(resp.content)
        except Exception as e:  # network failure after retries
            status, code, text, size = "network_error", 0, "", 0
            err = repr(e)[:300]
        else:
            err = ""
        path = raw_path(url, lang, "pdf" if status == "pdf" else "html.gz")
        if status in OK_STATUSES:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            if status == "pdf":
                tmp.write_bytes(resp.content)  # byte for byte: decoding a PDF as text corrupts it
            else:
                with gzip.open(tmp, "wt", encoding="utf-8") as g:
                    g.write(text)
            tmp.replace(path)
        rec = {
            "url": url,
            "lang": lang,
            "status": status,
            "http": code,
            "bytes": size,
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


def probe_legacy(n: int = 3, per_run: int = 2500) -> bool:
    """Keep trying the 2000-2020 archive (/bulletin/old-bulletin), which PHIVOLCS is restoring.

    It returned HTTP 500 for everything until December 2026; since then it answers each
    issuance with a PDF, a page, or a "File not Found" placeholder. Each run:
      - issuances with no definite answer yet are probed, and fetched if the endpoint answers;
      - a few "not found" ones are rechecked, and all of them refetched if any has come back.
    At most `per_run` documents are fetched per run (about 14 minutes), so a large backfill is
    spread over several runs instead of outlasting the job's time limit."""
    legacy = [(u, l) for u, l in targets_from_index() if "old-bulletin" in u]
    if not legacy:
        return False
    log = load_log()
    status = lambda u: (log.get(u) or {}).get("status")  # noqa: E731
    pending = [t for t in legacy if status(t[0]) not in FINAL_STATUSES]
    missing = [t for t in legacy if status(t[0]) == "not_found"]
    http = PoliteSession(rate_per_sec=1)

    def answers(sample: list[tuple[str, str]], want: set[str]) -> bool:
        for url, _ in sample:
            try:
                if judge(url, http.get(url))[0] in want:
                    return True
            except Exception:
                continue
        return False

    if pending and answers(pending[::max(1, len(pending) // n)][:n], FINAL_STATUSES):
        print(f"legacy archive is answering - fetching up to {per_run} of {len(pending)} unanswered issuances")
        fetch_all(retry_failed=True, endpoint_filter="old-bulletin", limit=per_run)
        return True
    if missing and answers(random.sample(missing, min(n, len(missing))), OK_STATUSES):
        print(f"legacy archive: issuances that were missing are being served again - rechecking up to {per_run} of {len(missing)}")
        fetch_all(recheck_missing=True, endpoint_filter="old-bulletin", limit=per_run)
        return True
    held = sum(1 for u, _ in legacy if status(u) in OK_STATUSES)
    print(f"legacy archive: {held} documents archived, {len(missing)} not found, {len(pending)} unanswered; nothing new")
    return False