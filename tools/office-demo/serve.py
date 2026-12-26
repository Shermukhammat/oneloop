#!/usr/bin/env python3
"""Serves the demo office on this computer: python3 tools/office-demo/serve.py [port]"""
import http.server
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
FRONTEND = HERE.parent.parent / "frontend"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".glb": "model/gltf-binary"}

    def translate_path(self, path):
        clean = pathlib.PurePosixPath("/" + path.split("?", 1)[0].split("#", 1)[0].lstrip("/"))
        parts = [part for part in clean.parts[1:] if part not in ("..", ".")]
        if parts and parts[0] in ("src", "models", "styles", "vendor"):
            return str(FRONTEND.joinpath(*parts))
        own = HERE / "own" / ("/".join(parts) or "index.html")
        return str(own if own.is_file() else HERE.joinpath(*(parts or ["index.html"])))

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    print(f"The office is open at http://localhost:{port}")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
