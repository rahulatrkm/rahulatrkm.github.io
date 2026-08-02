"""Ask search engines to crawl the site, without owning an account anywhere.

IndexNow (https://www.indexnow.org/) is supported by Bing, Yandex, Seznam and
Naver: host a key file at the site root, then POST the URLs you want crawled.
Google does not participate, so this complements Search Console rather than
replacing it.

Re-run after deploying anything new. It is safe to run repeatedly.

    python3 submit_indexnow.py
    python3 submit_indexnow.py --check   # print what would be sent
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

HOST = "rahulatrkm.github.io"
KEY = "8f4c2a91d76b45e0b3fa1c8e5d29740b"
KEY_LOCATION = f"https://{HOST}/{KEY}.txt"
ENDPOINT = "https://api.indexnow.org/indexnow"

HERE = Path(__file__).resolve().parent


def urls() -> list[str]:
    """Read the sitemap rather than keep a second list that can drift from it."""
    xml = (HERE / "sitemap.xml").read_text(encoding="utf-8")
    return re.findall(r"<loc>([^<]+)</loc>", xml)


def submit(targets: list[str]) -> tuple[int, str]:
    payload = json.dumps({
        "host": HOST,
        "key": KEY,
        "keyLocation": KEY_LOCATION,
        "urlList": targets,
    }).encode()
    req = urllib.request.Request(
        ENDPOINT, data=payload,
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")[:200]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:200]
    except OSError as e:
        return 0, str(e)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="print the payload, send nothing")
    args = ap.parse_args()

    targets = urls()
    if not targets:
        print("no urls in sitemap.xml")
        return 1

    print(f"key file must be live at {KEY_LOCATION}")
    for u in targets:
        print(f"  {u}")
    if args.check:
        return 0

    status, body = submit(targets)
    # 200 and 202 both mean accepted; 422 usually means the key file is not reachable yet
    ok = status in (200, 202)
    print(f"\n{'submitted' if ok else 'FAILED'}: HTTP {status} {body}".rstrip())
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
