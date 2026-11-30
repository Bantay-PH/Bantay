"""A polite, thread-safe HTTP client: global rate limit, retries with backoff."""
from __future__ import annotations

import threading
import time
from pathlib import Path

import certifi
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from .config import DATA, USER_AGENT

_CERTS = Path(__file__).parent / "certs"


def ca_bundle() -> str:
    """certifi's CA bundle plus intermediates some servers fail to send.

    wovodat.phivolcs.dost.gov.ph omits its GlobalSign intermediate, so a strict
    client (Python/OpenSSL on Linux CI) can't build the chain. We append the
    public intermediate (issued by the trusted GlobalSign Root R46) rather than
    ever disabling verification."""
    out = DATA / ".cache" / "ca-bundle.pem"
    extras = sorted(_CERTS.glob("*.pem"))
    parts = [Path(certifi.where()).read_text()] + [p.read_text() for p in extras]
    content = "\n".join(parts)
    if not out.exists() or out.read_text() != content:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(content)
    return str(out)


class PoliteSession:
    """requests.Session wrapper that enforces a minimum interval between requests
    across all threads, so concurrency never exceeds the configured rate."""

    def __init__(self, rate_per_sec: float = 3.0, timeout: float = 45.0):
        self.min_interval = 1.0 / rate_per_sec if rate_per_sec > 0 else 0.0
        self.timeout = timeout
        self._lock = threading.Lock()
        self._next_slot = 0.0
        self.session = requests.Session()
        retry = Retry(
            total=5,
            backoff_factor=1.5,
            status_forcelist=(429, 502, 503, 504),  # not 500: the legacy endpoint 500s permanently
            allowed_methods=("GET",),
            respect_retry_after_header=True,
            raise_on_status=False,
        )
        adapter = HTTPAdapter(max_retries=retry, pool_connections=8, pool_maxsize=8)
        self.session.mount("https://", adapter)
        self.session.mount("http://", adapter)
        self.session.headers.update({"User-Agent": USER_AGENT, "Accept-Language": "en,fil;q=0.8"})
        self.session.verify = ca_bundle()

    def _wait_turn(self) -> None:
        with self._lock:
            now = time.monotonic()
            slot = max(now, self._next_slot)
            self._next_slot = slot + self.min_interval
        delay = slot - time.monotonic()
        if delay > 0:
            time.sleep(delay)

    def get(self, url: str, **kwargs) -> requests.Response:
        self._wait_turn()
        kwargs.setdefault("timeout", self.timeout)
        return self.session.get(url, **kwargs)
