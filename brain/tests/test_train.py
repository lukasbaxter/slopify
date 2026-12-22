"""Learning from listening, on a made-up library: too little listening means
no model (and Slopify's own rules); enough of it trains one that answers.
What sounds alike is answered without a model. Needs torch."""
import os, tempfile
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp())
os.environ.setdefault("SLOPIFY_URL", "http://127.0.0.1:9")
os.environ.setdefault("BRAIN_KEY", "k")
import pytest
pytest.importorskip("torch")
import numpy as np
from brain import store, train
from brain.recommend import Engine

DAY = 86400000

def library(plays_per_user):
    """Two kinds of song (the first half sounds one way, the rest another),
    two listeners who each keep to one kind, a play every few hours."""
    d = store.db()
    for t in ("tracks", "plays", "events", "taste", "emb", "kv"):
        d.execute(f"DELETE FROM {t}")
    rng = np.random.default_rng(3); n = 40
    for i in range(n):
        kind = i < n // 2; who = i % 4 + (0 if kind else 4)    # four artists of each kind
        v = np.zeros(512, np.float32); v[0 if kind else 1] = 1; v += rng.normal(0, 0.05, 512).astype(np.float32); v /= np.linalg.norm(v)
        d.execute("INSERT INTO tracks (id, seq, title, artist, artist_ids, album, album_id, genres, year, duration_ms, added_at, gone) VALUES (?, ?, ?, ?, ?, 'LP', 'lp', ?, 2000, 200000, 0, 0)",
                  (f"s{i}", i + 1, f"Song {i}", f"Artist {who}", f'["a{who}"]', '["Rock"]' if kind else '["Jazz"]'))
        if i != n - 1:   # one song never heard
            d.execute("INSERT INTO emb VALUES (?, ?, NULL, 0)", (f"s{i}", v.astype(np.float16).tobytes()))
    now = 1_800_000_000_000
    for u, kind in (("u", 0), ("v", 1)):
        for k in range(plays_per_user):
            t = f"s{int(rng.integers(0, n // 2)) + (n // 2) * kind}"
            d.execute("INSERT OR IGNORE INTO plays (user_id, track_id, at, client) VALUES (?, ?, ?, 'Phone')", (u, t, now - (plays_per_user - k) * 3 * 3600000))
    d.execute("INSERT INTO taste VALUES ('u', 's3', 'dislike', 0)")
    d.commit()
    return now

def test_too_little_listening_trains_nothing_and_sound_still_answers(monkeypatch):
    library(20)
    assert train.train(epochs=1, log=lambda m: None) is None
    lt = store.kv_get("last_train")
    assert "too little listening" in lt["skipped"] and lt["heard"] == 39 and not os.path.exists(os.path.join(train.MODEL_DIR, "meta.json"))
    e = Engine()
    assert e.load() is False and e.sounds and e.heard == 39
    assert e.recommend({"user": "u", "mode": "continue", "seeds": ["s0"], "n": 5}) is None      # Slopify's own rules pick
    # Songs like a song: the other songs of its kind, never the seed, one never heard, or one the listener hid.
    out = e.similar({"user": "u", "seeds": ["s0"], "n": 10, "seed": 1})["items"]
    assert len(out) == 10 and all(0 < int(t[1:]) < 20 for t in out) and "s3" not in out
    assert e.similar({"user": "u", "seeds": ["s39"], "n": 5})["items"] == []                    # the seed itself was never heard
    # Songs like words: the words are put where the second kind of song is.
    from brain import audio
    words = np.zeros(512, np.float32); words[1] = 1
    monkeypatch.setattr(audio, "embed_text", lambda texts: np.stack([words]))
    hits = e.search({"user": "u", "text": "smoky late night jazz", "n": 6})["items"]
    assert len(hits) == 6 and all(20 <= int(h["id"][1:]) < 39 for h in hits) and all(h["sound"] > 0.5 for h in hits)
    assert e.search({"user": "u", "text": " "}) == {"items": []}

def test_enough_listening_trains_a_model_that_says_what_plays_next():
    now = library(400)
    meta = train.train(epochs=2, log=lambda m: None)
    assert meta and meta["heard"] == 39 and set(meta["metrics"]) == {"hit@10", "hit@50", "n"} and meta["metrics"]["n"] > 0
    assert store.kv_get("last_train")["trained_at"] == meta["trained_at"]
    e = Engine()
    assert e.load() is True and e.ready and e.sounds
    out = e.recommend({"user": "u", "mode": "continue", "seeds": ["s1"], "n": 8, "exclude": ["s2"], "now": now,
                       "recent": [{"id": "s1", "at": now - 60000, "ms": 200000, "reason": "ended"}], "client": "Phone"})
    items = out["items"]
    assert 0 < len(items) <= 8 and len(set(items)) == len(items)
    assert not {"s1", "s2", "s3"} & set(items)            # the seed, what was excluded, what the listener hid
    assert all(t.startswith("s") for t in items) and out["model"] == meta["trained_at"]
    assert e.similar({"user": "u", "seeds": ["s0"], "n": 5})["items"]
