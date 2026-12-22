"""Pull what is new from Slopify: catalog, plays, how plays went, likes."""
import json, time, httpx
from . import config, store

def client():
    return httpx.Client(base_url=config.api(), headers={"X-Plugin-Key": config.BRAIN_KEY}, timeout=120)

def _pages(c, path, cursor_key, insert):
    after = store.kv_get(cursor_key, 0); n = 0
    while True:
        items = c.get(path, params={"after": after}).raise_for_status().json()["items"]
        if not items:
            break
        insert(items); after = items[-1]["seq"]; n += len(items)
        store.kv_set(cursor_key, after)
    return n

def _plays(c, d):
    """The play log has no running number: pages go by time, on from the last
    play seen. A history brought into Slopify later adds plays in the past;
    then the count there is not the count here, and all of it is read again."""
    def pull():
        cur = store.kv_get("cur_plays_at"); n = 0; total = 0
        while True:
            j = c.get("/plays", params={"at": cur["at"], "listener": cur["user_id"], "song": cur["track_id"]} if cur else {}).raise_for_status().json()
            items = j["items"]; total = j.get("total", 0)
            if not items:
                break
            d.executemany("INSERT OR IGNORE INTO plays (user_id, track_id, at, client) VALUES (:user_id, :track_id, :at, :client)", items); d.commit()
            cur = {k: items[-1][k] for k in ("at", "user_id", "track_id")}; n += len(items)
            store.kv_set("cur_plays_at", cur)
        return n, total
    n, total = pull()
    if d.execute("SELECT COUNT(*) FROM plays").fetchone()[0] != total:
        d.execute("DELETE FROM plays"); d.commit(); store.kv_delete("cur_plays_at")
        n, total = pull()
    return n

def run():
    d = store.db(); out = {}
    with client() as c:
        def tracks(items):
            rows = [{**t, "artist_ids": json.dumps(t.get("artist_ids") or []), "genres": json.dumps(t.get("genres") or [])} for t in items]
            d.executemany("""INSERT INTO tracks (id, seq, title, artist, artist_ids, album, album_id, genres, year, duration_ms, added_at, gone)
              VALUES (:id, :seq, :title, :artist, :artist_ids, :album, :album_id, :genres, :year, :duration_ms, :added_at, 0)
              ON CONFLICT(id) DO UPDATE SET seq=excluded.seq, title=excluded.title, artist=excluded.artist, artist_ids=excluded.artist_ids,
              album=excluded.album, album_id=excluded.album_id, genres=excluded.genres, year=excluded.year, duration_ms=excluded.duration_ms, gone=0""", rows)
            d.commit()
        out["tracks"] = _pages(c, "/catalog", "cur_catalog", tracks)
        # What can be played now: a page cannot say what was removed (or is a
        # second copy of a song, or has come back), the full id list can.
        ids = set(c.get("/ids").raise_for_status().json()["ids"])
        state = dict(d.execute("SELECT id, gone FROM tracks"))
        gone = [i for i, g in state.items() if not g and i not in ids]
        back = [i for i, g in state.items() if g and i in ids]
        d.executemany("UPDATE tracks SET gone = 1 WHERE id = ?", [(i,) for i in gone])
        d.executemany("UPDATE tracks SET gone = 0 WHERE id = ?", [(i,) for i in back]); d.commit()
        out["gone"] = len(gone); out["back"] = len(back)
        out["plays"] = _plays(c, d)
        def events(items):
            d.executemany("""INSERT OR IGNORE INTO events (seq, user_id, track_id, at, ms_played, end_ms, duration_ms, reason, shuffle, client)
              VALUES (:seq, :user_id, :track_id, :at, :ms_played, :end_ms, :duration_ms, :reason, :shuffle, :client)""", items); d.commit()
        out["events"] = _pages(c, "/events", "cur_events", events)
        t = c.get("/taste").raise_for_status().json()
        d.execute("DELETE FROM taste")
        d.executemany("INSERT OR IGNORE INTO taste VALUES (?, ?, 'like', ?)", [(x["user_id"], x["track_id"], x["at"]) for x in t["likes"]])
        d.executemany("INSERT OR IGNORE INTO taste VALUES (?, ?, 'dislike', ?)", [(x["user_id"], x["track_id"], x.get("at") or 0) for x in t["dislikes"]])
        d.commit()
        out["likes"] = len(t["likes"]); out["dislikes"] = len(t["dislikes"])
    store.kv_set("last_sync", {"at": int(time.time() * 1000), **out})
    return out
