"""Pulling from Slopify's Brain plugin: the catalog in pages, what went and
came back, the play log (which has no running number), how plays went, and
taste. Against a pretend Slopify; no torch needed."""
import http.server, json, os, tempfile, threading, urllib.parse
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
os.environ.setdefault("SLOPIFY_URL", "http://127.0.0.1:9")
os.environ.setdefault("BRAIN_KEY", "k")
from brain import config, store, sync

def song(seq, **kw):
    return {"seq": seq, "id": f"s{seq}", "title": f"Song {seq}", "artist": "A, B", "artist_ids": ["a", "b"], "album": "LP", "album_id": "lp",
            "genres": ["Rock"], "year": 1999, "duration_ms": 200000, "added_at": 5, **kw}

class Slopify:
    def __init__(self):
        self.songs = [song(i) for i in range(1, 6)]; self.ids = [f"s{i}" for i in range(1, 6)]
        self.plays = [{"user_id": "u", "track_id": "s1", "at": 100, "client": "Phone"}, {"user_id": "u", "track_id": "s2", "at": 100, "client": "Phone"},
                      {"user_id": "v", "track_id": "s1", "at": 200, "client": None}]
        self.events = [{"seq": 1, "user_id": "u", "track_id": "s1", "at": 100, "ms_played": 4000, "end_ms": 4000, "duration_ms": 200000, "reason": "skipped", "shuffle": "off", "client": "Phone"}]
        self.taste = {"likes": [{"user_id": "u", "track_id": "s2", "at": 7}], "dislikes": [{"user_id": "u", "track_id": "s3", "at": 8}], "users": ["u", "v"]}
        self.asked = []; self.page = 2
        me = self
        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query))
                me.asked.append(self.path)
                if self.headers.get("X-Plugin-Key") != "k" or not u.path.startswith("/api/v1/plugins/brain/serve/"):
                    self.send_response(401); self.end_headers(); return
                what = u.path.rsplit("/", 1)[1]
                if what == "catalog":
                    out = {"items": [s for s in me.songs if s["seq"] > int(q.get("after", 0))][:me.page]}
                elif what == "ids":
                    out = {"ids": me.ids}
                elif what == "plays":
                    key = lambda p: (p["at"], p["user_id"], p["track_id"])
                    rows = sorted(me.plays, key=key)
                    if "song" in q:
                        rows = [p for p in rows if key(p) > (int(q["at"]), q["listener"], q["song"])]
                    out = {"items": rows[:me.page], "total": len(me.plays)}
                elif what == "events":
                    out = {"items": [e for e in me.events if e["seq"] > int(q.get("after", 0))][:me.page]}
                else:
                    out = me.taste
                body = json.dumps(out).encode()
                self.send_response(200); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, *a): pass
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"

def test_sync_pulls_pages_and_follows_what_changes():
    s = Slopify(); old = config.SLOPIFY_URL; config.SLOPIFY_URL = s.url
    d = store.db()
    for t in ("tracks", "plays", "events", "taste", "kv"):
        d.execute(f"DELETE FROM {t}")
    d.commit()
    try:
        r = sync.run()
        assert (r["tracks"], r["gone"], r["plays"], r["events"], r["likes"], r["dislikes"]) == (5, 0, 3, 1, 1, 1)
        row = d.execute("SELECT title, artist, artist_ids, genres, duration_ms, gone FROM tracks WHERE id = 's1'").fetchone()
        assert row == ("Song 1", "A, B", '["a", "b"]', '["Rock"]', 200000, 0)
        assert d.execute("SELECT user_id, track_id, at FROM plays ORDER BY at, user_id, track_id").fetchall() == [("u", "s1", 100), ("u", "s2", 100), ("v", "s1", 200)]
        assert d.execute("SELECT track_id, ms_played, reason FROM events").fetchall() == [("s1", 4000, "skipped")]
        assert sorted(d.execute("SELECT user_id, track_id, kind FROM taste").fetchall()) == [("u", "s2", "like"), ("u", "s3", "dislike")]

        # Nothing new: one look at each list, no page read twice.
        s.asked.clear(); r = sync.run()
        assert (r["tracks"], r["plays"], r["events"]) == (0, 0, 0)
        assert len([a for a in s.asked if "/plays" in a]) == 1

        # A new song and a new play arrive; a song's file goes, and the liking of another.
        s.songs.append(song(6)); s.ids = ["s1", "s2", "s3", "s4", "s6"]
        s.plays.append({"user_id": "u", "track_id": "s6", "at": 300, "client": "Phone"}); s.taste["likes"] = []
        r = sync.run()
        assert (r["tracks"], r["gone"], r["back"], r["plays"], r["likes"]) == (1, 1, 0, 1, 0)
        assert d.execute("SELECT id FROM tracks WHERE gone = 1").fetchall() == [("s5",)]
        # The file comes back.
        s.ids.append("s5"); r = sync.run()
        assert (r["gone"], r["back"]) == (0, 1) and d.execute("SELECT COUNT(*) FROM tracks WHERE gone = 1").fetchone()[0] == 0

        # A history brought in later: plays older than the last one seen. All of it is read again.
        s.plays.append({"user_id": "u", "track_id": "s3", "at": 50, "client": "import"})
        r = sync.run()
        assert d.execute("SELECT COUNT(*) FROM plays").fetchone()[0] == 5
        assert d.execute("SELECT track_id FROM plays ORDER BY at LIMIT 1").fetchone() == ("s3",)
    finally:
        s.srv.shutdown(); config.SLOPIFY_URL = old

def test_a_wrong_key_is_an_error_not_an_empty_library():
    import httpx, pytest
    s = Slopify(); old = (config.SLOPIFY_URL, config.BRAIN_KEY); config.SLOPIFY_URL = s.url; config.BRAIN_KEY = "another"
    try:
        with pytest.raises(httpx.HTTPStatusError):
            sync.run()
    finally:
        s.srv.shutdown(); config.SLOPIFY_URL, config.BRAIN_KEY = old
