#!/usr/bin/env python3
"""Start the "Deploy site" workflow as the organisation's GitHub App.

Clicking "Run workflow" on GitHub credits the run to your personal account;
starting it through the App credits it to the App (<app-name>[bot]).
Needs the App's "Actions: Read and write" permission and the same local
setup as tools/push.py.

Usage:
    git deploy              deploy the site from main
    git deploy update       run the data update instead (it redeploys when done)
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

_spec = importlib.util.spec_from_file_location("push", Path(__file__).with_name("push.py"))
push = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(push)

WORKFLOWS = {"site": "deploy-site.yml", "update": "update-data.yml"}


def main() -> int:
    which = sys.argv[1] if len(sys.argv) > 1 else "site"
    if which not in WORKFLOWS:
        sys.exit(f"usage: git deploy [{'|'.join(WORKFLOWS)}]")
    app_id, key = push.git("config", "--get", "bantay.appId"), os.path.expanduser(push.git("config", "--get", "bantay.appKey"))
    if not app_id or not os.path.isfile(key):
        sys.exit("Not set up: see tools/push.py.")
    jwt = push.app_jwt(app_id, key)
    install = push.api("GET", f"/repos/{push.REPO}/installation", jwt)
    token = push.api("POST", f"/app/installations/{install['id']}/access_tokens", jwt)["token"]

    req = urllib.request.Request(
        f"https://api.github.com/repos/{push.REPO}/actions/workflows/{WORKFLOWS[which]}/dispatches", method="POST",
        data=json.dumps({"ref": "main"}).encode(), headers={
            "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "bantay-publisher", "Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=30)
    except urllib.error.HTTPError as e:
        if e.code == 403:
            sys.exit("GitHub refused: the App needs the 'Actions: Read and write' permission (and the installation must accept it).")
        raise
    time.sleep(3)
    print(f"Started '{WORKFLOWS[which]}' on main as the GitHub App. Progress: https://github.com/{push.REPO}/actions")
    return 0


if __name__ == "__main__":
    sys.exit(main())
