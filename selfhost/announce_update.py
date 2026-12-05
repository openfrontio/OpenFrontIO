"""GrosFront: post the newest patch note to Discord as an embed.

Usage (from the repo root):
    python selfhost/announce_update.py [--dry-run]

Reads the newest entry of resources/public/patchnotes.html and posts it to the
webhook in the environment variable GROSFRONT_UPDATE_WEBHOOK (or in the file
named by GROSFRONT_UPDATE_WEBHOOK_FILE). The URL is never printed or stored in
git. Run it after the Pi runs the new version.
"""
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

SITE = "https://jeu.pinkyblinders.fr"
ESC = "\u001b"
TITLE, KEY, TEXT, DIM, RESET = (f"{ESC}[1;33m", f"{ESC}[1;32m", f"{ESC}[0;37m",
                                f"{ESC}[0;30m", f"{ESC}[0m")

root = Path(__file__).resolve().parent.parent
html = (root / "resources/public/patchnotes.html").read_text(encoding="utf-8")
data = re.search(r'<script id="patchnotes"[^>]*>(.*?)</script>', html, re.S)
note = json.loads(data.group(1))[0]

lines = [f"{TITLE}GrosFront v{note['version']} - {note['name']}{RESET}",
         f"{DIM}{note['date']}{RESET}", ""]
for section in note["sections"]:
    lines.append(f"{KEY}{section['title']}{RESET}")
    lines += [f"{TEXT}- {item}{RESET}" for item in section["items"]]
    lines.append("")
body = "\n".join(lines).rstrip()
while len(body) > 3900:  # embed description limit is 4096
    body = body.rsplit("\n", 1)[0]

link = f"{SITE}/patchnotes.html#v{note['version']}"
payload = {
    "username": "GrosFront",
    "embeds": [{
        "title": f"Mise a jour v{note['version']} : {note['name']}",
        "url": link,
        "description": f"```ansi\n{body}\n```\nPatchnotes complets : {link}",
        "color": 0x8D9560,
        "footer": {"text": "GrosFront"},
    }],
    "allowed_mentions": {"parse": []},
}

if "--dry-run" in sys.argv:
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    sys.exit(0)

url = os.environ.get("GROSFRONT_UPDATE_WEBHOOK", "")
file = os.environ.get("GROSFRONT_UPDATE_WEBHOOK_FILE")
if not url and file:
    url = Path(file).read_text(encoding="utf-8").strip()
if not url.startswith("https://discord.com/api/webhooks/"):
    sys.exit("Set GROSFRONT_UPDATE_WEBHOOK or GROSFRONT_UPDATE_WEBHOOK_FILE")
req = urllib.request.Request(
    url, json.dumps(payload).encode(), method="POST",
    headers={"Content-Type": "application/json", "User-Agent": "GrosFront-announce"})
with urllib.request.urlopen(req, timeout=15) as r:
    print("posted", r.status)
