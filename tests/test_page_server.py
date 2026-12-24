"""The window's own little web server (app.pyw QuietHandler) and its browser cache: only covers may be kept. A cover
sent on a kept-open connection once marked everything after it on that connection "keep for a year" too, so the
window went on running an old js/player.js after an update."""
import functools
import http.client
import http.server
import importlib.util
import logging
import threading
from importlib.machinery import SourceFileLoader

import pytest

from conftest import PIPELINE


@pytest.fixture(scope="module")
def app():
    real, logging.basicConfig = logging.basicConfig, lambda **kw: None   # importing the window must not start a new app.log
    loader = SourceFileLoader("app_window", str(PIPELINE / "app.pyw"))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("app_window", loader))
    try:
        loader.exec_module(mod)
    finally:
        logging.basicConfig = real
    return mod


def test_only_the_cover_itself_may_be_cached(app, tmp_path, monkeypatch):
    (tmp_path / "player.js").write_text("export {};", encoding="utf-8")
    monkeypatch.setattr(app.appdata, "parse_art_path", lambda path: ("x", "s"))
    monkeypatch.setattr(app.appdata, "art_bytes", lambda *a: b"jpg")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(app.QuietHandler, directory=str(tmp_path)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        conn, got = http.client.HTTPConnection("127.0.0.1", server.server_address[1]), []
        for path in ("/player.js", "/art/x/s.jpg", "/player.js"):   # one connection, as the window does it
            conn.request("GET", path)
            answer = conn.getresponse()
            answer.read()
            got.append(answer.getheader("Cache-Control"))
        conn.close()
    finally:
        server.shutdown()
        server.server_close()
    assert got == ["no-store", "max-age=31536000, immutable", "no-store"]


def test_pages_kept_by_mistake_are_cleared_once(app, tmp_path):
    kept = tmp_path / "EBWebView" / "Default" / "Cache" / "Cache_Data"
    saved = tmp_path / "EBWebView" / "Default" / "Local Storage"
    kept.mkdir(parents=True)
    saved.mkdir(parents=True)
    (kept / "f_000001").write_bytes(b"old player.js")
    app.clear_kept_pages(tmp_path)
    assert not kept.exists() and saved.exists()   # the page's preferences stay
    kept.mkdir(parents=True)
    app.clear_kept_pages(tmp_path)
    assert kept.exists()   # only once: covers may be cached from now on


def test_a_first_start_has_nothing_to_clear(app, tmp_path):
    app.clear_kept_pages(tmp_path / "not there yet")
