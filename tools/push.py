#!/usr/bin/env python3
"""Push this repository to GitHub as the organisation's GitHub App.

Pushes made with a personal login (or a deploy key that person added) are
credited to that person on the repository's Activity page and on the workflow
runs they trigger. Pushing with a short-lived GitHub App installation token
credits them to the App instead (<app-name>[bot]).

One-time local setup (stored in this clone's .git/config, never committed):
    git config bantay.appId  <the App ID>
    git config bantay.appKey <path to the App's private key .pem>
    git config alias.publish '!f(){ py=.venv/bin/python; [ -x "$py" ] || py=python3; "$py" tools/push.py "$@"; }; f'

Usage:
    git publish            push the current branch
    git publish --force    extra arguments are passed to git push

Uses only the Python standard library and the openssl command-line tool.
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

REPO = "Bantay-PH/Bantay"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True).stdout.strip()


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def app_jwt(app_id: str, key_path: str) -> str:
    """A 9-minute JSON Web Token proving we hold the App's private key (RS256)."""
    now = int(time.time())
    head = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    body = b64url(json.dumps({"iat": now - 60, "exp": now + 540, "iss": app_id}).encode())
    signed = subprocess.run(["openssl", "dgst", "-sha256", "-sign", key_path], input=f"{head}.{body}".encode(),
                            capture_output=True, check=True).stdout
    return f"{head}.{body}.{b64url(signed)}"


def api(method: str, path: str, bearer: str) -> dict:
    req = urllib.request.Request(f"https://api.github.com{path}", method=method, headers={
        "Authorization": f"Bearer {bearer}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "bantay-publisher"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main() -> int:
    app_id, key = git("config", "--get", "bantay.appId"), git("config", "--get", "bantay.appKey")
    if not app_id or not key:
        sys.exit("Not set up: run  git config bantay.appId <id>  and  git config bantay.appKey <path.pem>  (see tools/push.py).")
    key = os.path.expanduser(key)
    if not os.path.isfile(key):
        sys.exit(f"Private key not found: {key}")

    token_for_app = app_jwt(app_id, key)
    install = api("GET", f"/repos/{REPO}/installation", token_for_app)
    token = api("POST", f"/app/installations/{install['id']}/access_tokens", token_for_app)["token"]  # valid 1 hour

    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    url = f"https://x-access-token:{token}@github.com/{REPO}.git"
    # credential.helper is blanked so the token is never saved to the keychain
    result = subprocess.run(["git", "-c", "credential.helper=", "push", *sys.argv[1:], url, f"HEAD:refs/heads/{branch}"])
    if result.returncode == 0:
        subprocess.run(["git", "fetch", "-q", "origin"])  # anonymous fetch (public repo) refreshes origin/<branch>
        print(f"Published {branch} to {REPO} as the GitHub App.")
    return result.returncode


if __name__ == "__main__":
    sys.exit(main())
