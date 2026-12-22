"""Serves the project on this computer. Needs only Python 3, no packages.

python serve.py          start and open the browser
python serve.py --test   run all tests in a hidden Edge or Chrome window
"""
import functools
import http.server
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", 8420))


class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows sometimes registers .js as text/plain, which browsers refuse for modules.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".css": "text/css"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # the page loads many modules at once
    allow_reuse_address = os.name != "nt"  # on Windows this would let two servers share one port


def make_server(port, handler=Handler):
    return Server(("127.0.0.1", port), functools.partial(handler, directory=str(ROOT)))


def find_browser():
    folders = [os.environ.get(name, "") for name in ("ProgramFiles(x86)", "ProgramFiles", "LocalAppData")]
    paths = ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"]
    for folder in folders:
        for path in paths:
            if folder and (Path(folder) / path).exists():
                return str(Path(folder) / path)
    return next((found for name in ("google-chrome", "chromium", "microsoft-edge") if (found := shutil.which(name))), None)


def run_tests():
    """Opens the test page in a hidden browser, which sends its report back here."""
    browser = find_browser()
    if not browser:
        sys.exit("No Edge or Chrome found. Start the server and open /tests/ instead.")
    reports = queue.Queue()

    class TestHandler(Handler):
        def do_POST(self):
            reports.put(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()

    server = make_server(0, TestHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        process = subprocess.Popen([
            browser, "--headless=new", "--disable-gpu", "--no-first-run", "--window-size=1400,1000", f"--user-data-dir={profile}",
            f"http://127.0.0.1:{server.server_port}/tests/?report",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            result = reports.get(timeout=120)
        except queue.Empty:
            sys.exit("The tests did not finish within two minutes.")
        finally:
            process.terminate()
            process.wait()
    sys.stdout.reconfigure(encoding="utf-8")
    print(result["report"])
    sys.exit(1 if result["failed"] else 0)


if __name__ == "__main__":
    if "--test" in sys.argv:
        run_tests()
    try:
        server = make_server(PORT)
    except OSError:
        sys.exit(f"Port {PORT} is in use. If the simulator is already running, open http://localhost:{PORT}. Otherwise set PORT to another number.")
    address = f"http://localhost:{PORT}"
    print(f"Sensor network simulator running at {address}  (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        webbrowser.open(address)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
