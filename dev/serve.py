#!/usr/bin/env python3
"""dev/serve.py — local dev server for the Ufa transit app.

A drop-in replacement for `python -m http.server` that adds one thing:
a capture endpoint, so the Tier 1 harness can persist its golden snapshot
without hand-copying values out of the browser console.

    python dev/serve.py 8000

Endpoints:
    GET  /*                  normal static files (served from the repo root)
    POST /__capture/<name>   writes the request body to dev/<name>.json

The capture endpoint only accepts writes under dev/ and only for a small
allowlist of names, so this server cannot be used to overwrite app code.
It is a local development tool and is never part of the deployed Space.
"""

import json
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEV_DIR = os.path.join(ROOT, "dev")
ALLOWED_CAPTURES = {"golden-accessors"}
MAX_BODY = 4 * 1024 * 1024


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_POST(self):
        if not self.path.startswith("/__capture/"):
            self.send_error(404, "Unknown endpoint")
            return

        name = self.path[len("/__capture/"):].split("?")[0].strip("/")
        if name not in ALLOWED_CAPTURES:
            self.send_error(403, f"Capture name not allowed: {name!r}")
            return

        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            self.send_error(400, "Bad or oversized body")
            return

        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            self.send_error(400, f"Body is not valid JSON: {exc}")
            return

        os.makedirs(DEV_DIR, exist_ok=True)
        target = os.path.join(DEV_DIR, name + ".json")
        with open(target, "w", encoding="utf-8") as fh:
            json.dump(parsed, fh, indent=1)
            fh.write("\n")

        print(f"[capture] wrote {target} ({len(raw)} bytes, {len(parsed.get('popVals') or [])} points)")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def end_headers(self):
        # Never cache during development — a stale module reads as a ghost bug.
        self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Quiet the per-file chatter; the browser console is the real log.
        if self.path.startswith("/__capture"):
            return
        super().log_message(fmt, *args)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Serving {ROOT} at http://127.0.0.1:{port}/")
    print(f"  app    http://127.0.0.1:{port}/index.html")
    print(f"  tests  http://127.0.0.1:{port}/devtests.html")
    print("Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    main()
