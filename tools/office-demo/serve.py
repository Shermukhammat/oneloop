#!/usr/bin/env python3
"""The app with example teams and no server.

    python3 tools/office-demo/serve.py [port]       opens it on this computer
    python3 tools/office-demo/serve.py --copy DIR   writes it for a static host
"""

import http.server
import pathlib
import shutil
import sys

HERE = pathlib.Path(__file__).resolve().parent
FRONTEND = HERE.parent.parent / "frontend"
APP = ("src", "views", "styles", "icons", "models", "vendor")
START = '<script type="module" src="/src/app/main.js"></script>'


def page():
    """The app's own page. The stand-in for the server loads before the app, and addresses are relative."""
    text = (FRONTEND / "index.html").read_text(encoding="utf-8")
    if START not in text:
        sys.exit("frontend/index.html starts the app in another way now")
    return text.replace(START, '<script type="module" src="/server.js"></script>\n  ' + START).replace('="/', '="./')


def example(name):
    """A file of the example. One with the same name in own/, which git ignores, takes its place."""
    own = HERE / "own" / name
    return own if own.is_file() else HERE / name


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".mjs": "text/javascript", ".glb": "model/gltf-binary"}

    def do_GET(self):
        if self.path.split("?", 1)[0] not in ("/", "/index.html"):
            super().do_GET()
            return
        body = page().encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def translate_path(self, path):
        parts = [part for part in path.split("?", 1)[0].split("#", 1)[0].split("/") if part not in ("", ".", "..")]
        return str(FRONTEND.joinpath(*parts) if parts and parts[0] in APP else example("/".join(parts)))

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *_):
        pass


def copy(target):
    unused = shutil.ignore_patterns("*.md", "*.d.ts", "package*.json", "vendor.json", "LICENSE*")
    for folder in APP:
        shutil.copytree(FRONTEND / folder, target / folder, ignore=unused, dirs_exist_ok=True)
    for name in ("server.js", "sim.js", "offices.json"):
        shutil.copy(example(name), target / name)
    (target / "index.html").write_text(page(), encoding="utf-8")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--copy"] and len(sys.argv) == 3:
        copy(pathlib.Path(sys.argv[2]))
    else:
        port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
        print(f"The office is open at http://localhost:{port}")
        http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
