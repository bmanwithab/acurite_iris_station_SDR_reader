#!/usr/bin/env python3
"""AcuRite Iris weather collector + web UI. Stdlib only.

Reads rtl_433 JSON lines (appended by the rtl_433 process in the same container),
stores them in SQLite, and serves the UI + a small JSON API.
"""
import hashlib
import json
import os
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import local

DATA_DIR = os.environ.get("DATA_DIR", "/data")
PORT = int(os.environ.get("PORT", "8787"))
JSONL = os.path.join(DATA_DIR, "rtl433.jsonl")
DB_PATH = os.path.join(DATA_DIR, "weather.db")
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
CTYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
          ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".txt": "text/plain; charset=utf-8"}

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  model TEXT,
  channel TEXT,
  kind INTEGER,
  temp_f REAL,
  humidity REAL,
  wind_mph REAL,
  wind_dir REAL,
  rain_in REAL,
  battery_ok INTEGER,
  raw TEXT,
  sig TEXT
);
CREATE INDEX IF NOT EXISTS ix_messages_ts ON messages(ts);
CREATE UNIQUE INDEX IF NOT EXISTS ux_messages_sig ON messages(sig);
"""


def db():
    con = sqlite3.connect(DB_PATH, timeout=15)
    con.row_factory = sqlite3.Row
    return con


def fval(d, k):
    v = d.get(k)
    if isinstance(v, bool):
        return float(v)
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        try:
            return float(v)
        except ValueError:
            return None
    return None


def parse_ts(d):
    t = d.get("time")
    if isinstance(t, (int, float)):
        return int(t)
    if isinstance(t, str):
        try:
            return int(float(t))
        except ValueError:
            pass
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S"):
            try:
                return int(time.mktime(time.strptime(t[:19], fmt)))
            except ValueError:
                pass
    return int(time.time())


def normalise(d):
    """rtl_433 message -> (ts, model, channel, kind, temp_f, humidity, wind_mph, wind_dir, rain_in, battery_ok)."""
    temp_f = fval(d, "temperature_F")
    if temp_f is None and fval(d, "temperature_C") is not None:
        temp_f = fval(d, "temperature_C") * 9 / 5 + 32
    wind_mph = fval(d, "wind_avg_mi_h")
    if wind_mph is None and fval(d, "wind_avg_km_h") is not None:
        wind_mph = fval(d, "wind_avg_km_h") * 0.621371
    rain_in = fval(d, "rain_in")
    if rain_in is None and fval(d, "rain_mm") is not None:
        rain_in = fval(d, "rain_mm") / 25.4
    battery = fval(d, "battery_ok")
    return (
        parse_ts(d), d.get("model"), str(d.get("channel", "")),
        int(fval(d, "message_type") or 0),
        temp_f, fval(d, "humidity"), wind_mph, fval(d, "wind_dir_deg"),
        rain_in, None if battery is None else int(battery),
    )


def ingest_loop():
    offset = 0
    ident = None
    while True:
        try:
            st = os.stat(JSONL)
            key = (st.st_dev, st.st_ino)
            if key != ident or st.st_size < offset:  # new file or truncated -> start over
                ident = ident and key
                offset = 0
                ident = key
            if st.st_size > offset:
                with open(JSONL, "rb") as f:
                    f.seek(offset)
                    chunk = f.read()
                end = chunk.rfind(b"\n")
                if end >= 0:
                    chunk = chunk[: end + 1]
                    offset += len(chunk)
                    rows = []
                    for line in chunk.splitlines():
                        try:
                            d = json.loads(line)
                        except ValueError:
                            continue
                        model = str(d.get("model", ""))
                        if not model.lower().startswith("acurite"):
                            continue
                        n = normalise(d)
                        # rtl_433 emits the same 5n1 message 2-3x (repeats) and re-sends 6045M bursts:
                        # one row per distinct reading.
                        sig = hashlib.sha1(repr(n).encode()).hexdigest()[:20]
                        rows.append(n + (line[:2000].decode("utf-8", "replace"), sig))
                    if rows:
                        con = db()
                        con.executemany(
                            "INSERT OR IGNORE INTO messages(ts,model,channel,kind,temp_f,humidity,wind_mph,wind_dir,rain_in,battery_ok,raw,sig)"
                            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", rows)
                        con.commit()
                        con.close()
        except FileNotFoundError:
            pass
        except Exception as e:  # keep the collector alive on any bad line / db hiccup
            print("ingest error:", e, flush=True)
        time.sleep(1)


def local_midnight(now):
    return int(time.mktime(time.strptime(time.strftime("%Y-%m-%d", time.localtime(now)), "%Y-%m-%d")))


def rain_since(con, start, end=1 << 40):
    total = 0.0
    prev = None
    for r in con.execute(
            "SELECT rain_in FROM messages WHERE rain_in IS NOT NULL AND ts>=? AND ts<? ORDER BY ts", (start, end)):
        v = r["rain_in"]
        if prev is not None and v > prev:
            total += v - prev
        prev = v
    return round(total, 2)


def current_snapshot():
    now = int(time.time())
    con = db()
    # weather values come from the Iris 5-in-1 only; the 6045M lightning detector reports its
    # own (indoor) temp/humidity/battery and must not overwrite the station's readings
    rows = con.execute(
        "SELECT ts,model,temp_f,humidity,wind_mph,wind_dir,rain_in,battery_ok"
        " FROM messages WHERE model LIKE 'Acurite-5n1%' ORDER BY ts DESC LIMIT 300").fetchall()
    out = {"now": now, "source": "rtl_433", "station": "AcuRite Iris 5-in-1", "has_data": bool(rows)}
    if rows:
        out["observed_at"] = rows[0]["ts"]
        out["age_s"] = max(0, now - rows[0]["ts"])
        out["model"] = rows[0]["model"]
        latest = {}
        for col in ("temp_f", "humidity", "wind_mph", "wind_dir", "rain_in", "battery_ok"):
            for r in rows:
                if r[col] is not None:
                    latest[col] = (r[col], r["ts"])
                    break
        for col, (v, ts) in latest.items():
            out[col] = v
            out[col + "_ts"] = ts
        out["stale"] = out["age_s"] > 180
    else:
        out["age_s"] = None
        out["stale"] = True
    ltn = con.execute(
        "SELECT ts,raw FROM messages WHERE model LIKE 'Acurite-6045%' ORDER BY ts DESC LIMIT 1").fetchone()
    if ltn and now - ltn["ts"] < 3600:
        try:
            raw = json.loads(ltn["raw"])
            cur = raw.get("strike_count")
            # strike_count is an 8-bit counter of detection events, non-volatile, wraps 255->0:
            # it is NOT "strikes happening now". New events in the last hour = counter delta (mod 256).
            delta = None
            if cur is not None:
                old = con.execute(
                    "SELECT raw FROM messages WHERE model LIKE 'Acurite-6045%' AND ts<=?"
                    " ORDER BY ts DESC LIMIT 1", (now - 3600,)).fetchone()
                if old:
                    try:
                        prev = json.loads(old["raw"]).get("strike_count")
                        if prev is not None:
                            delta = (cur - prev) % 256
                    except ValueError:
                        pass
            out["lightning"] = {
                "strike_count": cur,
                "strikes_last_hour": delta,
                "storm_dist": raw.get("storm_dist"),
                "active": raw.get("active"),
                "rfi": raw.get("rfi"),
                "battery_ok": raw.get("battery_ok"),
                "ts": ltn["ts"],
            }
        except ValueError:
            pass
    midnight = local_midnight(now)
    day = con.execute(
        "SELECT MAX(temp_f) hi, MIN(temp_f) lo, MAX(wind_mph) wind FROM messages"
        " WHERE ts>=? AND model LIKE 'Acurite-5n1%'", (midnight,)).fetchone()
    out["temp_high_today_f"], out["temp_low_today_f"], out["wind_max_today_mph"] = day["hi"], day["lo"], day["wind"]
    out["rain_last_15m_in"] = rain_since(con, now - 900)
    out["rain_today_in"] = rain_since(con, midnight)
    out["rain_last_hour_in"] = rain_since(con, now - 3600)
    out["rows"] = con.execute("SELECT COUNT(*) c FROM messages").fetchone()["c"]
    con.close()
    return out


def history(hours):
    now = int(time.time())
    start = now - int(hours * 3600)
    want = 300
    bucket = max(60, int(hours * 3600 / want))
    step = min((b for b in (60, 120, 300, 600, 900, 1800, 3600, 7200) if b >= bucket), default=7200)
    con = db()
    rows = con.execute(
        "SELECT ts,temp_f,humidity,wind_mph,wind_dir,rain_in FROM messages"
        " WHERE ts>=? AND model LIKE 'Acurite-5n1%' ORDER BY ts", (start,)).fetchall()
    con.close()
    buckets = {}
    rain_prev = None
    last_rain_by_b = {}
    for r in rows:
        b = r["ts"] // step * step
        e = buckets.setdefault(b, {"ts": b, "_t": [], "_h": [], "_w": [], "wind_dir": None, "rain_in": 0.0})
        if r["temp_f"] is not None:
            e["_t"].append(r["temp_f"])
        if r["humidity"] is not None:
            e["_h"].append(r["humidity"])
        if r["wind_mph"] is not None:
            e["_w"].append(r["wind_mph"])
        if r["wind_dir"] is not None:
            e["wind_dir"] = r["wind_dir"]
        if r["rain_in"] is not None:
            if rain_prev is not None and r["rain_in"] > rain_prev:
                e["rain_in"] += r["rain_in"] - rain_prev
            rain_prev = r["rain_in"]
    points = []
    for b in sorted(buckets):
        e = buckets[b]
        points.append({
            "ts": b,
            "temp_f": round(sum(e["_t"]) / len(e["_t"]), 2) if e["_t"] else None,
            "humidity": round(sum(e["_h"]) / len(e["_h"]), 1) if e["_h"] else None,
            "temp_min_f": min(e["_t"]) if e["_t"] else None,
            "temp_max_f": max(e["_t"]) if e["_t"] else None,
            "wind_mph": round(max(e["_w"]), 1) if e["_w"] else None,
            "wind_dir": e["wind_dir"],
            "rain_in": round(e["rain_in"], 2),
        })
    return {"now": now, "hours": hours, "bucket_s": step, "points": points}


IRIS = "model LIKE 'Acurite-5n1%'"
_days = {}  # local date -> (computed_at, row): finished days barely change, so don't rescan them


def daily(days):
    """Per local day: high, low, mean humidity, top wind, rain. Newest last; days with no data are skipped."""
    now = int(time.time())
    con = db()
    first = con.execute(f"SELECT MIN(ts) m FROM messages WHERE {IRIS}").fetchone()["m"]
    out = []
    start = local_midnight(now)
    end = now + 1
    for i in range(days):
        if first is None or end <= first:
            break
        date = time.strftime("%Y-%m-%d", time.localtime(start))
        key = (date, start)
        hit = _days.get(key)
        if i and hit and now - hit[0] < 3600:
            row = hit[1]
        else:
            r = con.execute(
                "SELECT MAX(temp_f) hi, MIN(temp_f) lo, AVG(humidity) hum, MAX(wind_mph) wind, COUNT(*) n"
                f" FROM messages WHERE ts>=? AND ts<? AND {IRIS}", (start, end)).fetchone()
            row = {"date": date, "temp_high_f": r["hi"], "temp_low_f": r["lo"],
                   "humidity": None if r["hum"] is None else round(r["hum"]), "wind_max_mph": r["wind"],
                   "rain_in": rain_since(con, start, end)} if r["n"] else None
            _days[key] = (now, row)
        if row:
            out.append(row)
        end = start
        start = local_midnight(start - 7200)  # 2 h before midnight is yesterday, DST or not
    con.close()
    return {"now": now, "days": out[::-1]}


def heatmap(days):
    """Mean temperature per local hour, for the hour-by-day grid."""
    now = int(time.time())
    con = db()
    rows = con.execute(
        "SELECT ts/3600*3600 h, AVG(temp_f) t FROM messages WHERE ts>=? AND temp_f IS NOT NULL"
        f" AND {IRIS} GROUP BY h ORDER BY h", (local_midnight(now) - (days - 1) * 86400,)).fetchall()
    con.close()
    cells = []
    for r in rows:
        lt = time.localtime(r["h"])
        cells.append({"date": time.strftime("%Y-%m-%d", lt), "hour": lt.tm_hour, "temp_f": round(r["t"], 1)})
    return {"now": now, "cells": cells}


def windrose(hours):
    """Share of readings per 16-point direction and speed class (<5, 5-10, 10-20, 20+ mph)."""
    now = int(time.time())
    con = db()
    rows = con.execute(
        "SELECT CAST(wind_dir/22.5+0.5 AS INT)%16 d,"
        " CASE WHEN wind_mph<5 THEN 0 WHEN wind_mph<10 THEN 1 WHEN wind_mph<20 THEN 2 ELSE 3 END s, COUNT(*) n"
        f" FROM messages WHERE ts>=? AND wind_dir IS NOT NULL AND wind_mph>=1 AND {IRIS} GROUP BY d,s",
        (now - int(hours * 3600),)).fetchall()
    con.close()
    total = sum(r["n"] for r in rows)
    bins = [[0.0] * 4 for _ in range(16)]
    for r in rows:
        bins[r["d"]][r["s"]] = round(100 * r["n"] / total, 2)
    return {"now": now, "hours": hours, "readings": total, "classes": ["under 5", "5–10", "10–20", "20+"], "bins": bins}


def _records():
    con = db()
    out = {"since": con.execute(f"SELECT MIN(ts) m FROM messages WHERE {IRIS}").fetchone()["m"]}
    for name, col, order in (("hottest", "temp_f", "DESC"), ("coldest", "temp_f", "ASC"), ("windiest", "wind_mph", "DESC")):
        r = con.execute(f"SELECT ts, {col} v FROM messages WHERE {col} IS NOT NULL AND {IRIS}"
                        f" ORDER BY {col} {order} LIMIT 1").fetchone()
        out[name] = {"ts": r["ts"], "value": r["v"]} if r else None
    con.close()
    wet = max(daily(366)["days"], key=lambda d: d["rain_in"], default=None)
    out["wettest"] = {"date": wet["date"], "value": wet["rain_in"]} if wet and wet["rain_in"] > 0 else None
    return out


def records():
    return local.cached("records", 600, _records)


def health():
    now = int(time.time())
    con = db()
    row = con.execute("SELECT MAX(ts) m, COUNT(*) c FROM messages").fetchone()
    con.close()
    try:
        size = os.path.getsize(JSONL)
    except OSError:
        size = 0
    return {
        "ok": True,
        "now": now,
        "last_message_age_s": None if row["m"] is None else now - row["m"],
        "rows": row["c"],
        "jsonl_bytes": size,
        "version": 1,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "acurite-weather/1"

    def _send(self, code, body, ctype, cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj).encode(), "application/json")

    def _static(self, rel):
        path = os.path.realpath(os.path.join(STATIC, rel))
        ctype = CTYPES.get(os.path.splitext(path)[1])
        if not path.startswith(os.path.realpath(STATIC) + os.sep) or not ctype or not os.path.isfile(path):
            return self._send(404, b'{"error":"not found"}', "application/json")
        with open(path, "rb") as f:
            vendored = rel.startswith("vendor/")
            self._send(200, f.read(), ctype, "public, max-age=604800" if vendored else "no-cache")

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)

        def num(key, default, lo, hi):
            try:
                v = float(q.get(key, [default])[0])
            except ValueError:
                v = default
            return min(max(v, lo), hi) if v == v else default

        try:
            if u.path in ("/", "/index.html"):
                self._static("index.html")
            elif u.path.startswith("/static/"):
                self._static(u.path[8:])
            elif u.path == "/api/current":
                self._json(current_snapshot())
            elif u.path == "/api/history":
                self._json(history(num("hours", 24, 0.25, 720)))
            elif u.path == "/api/daily":
                self._json(daily(int(num("days", 30, 1, 366))))
            elif u.path == "/api/heatmap":
                self._json(heatmap(int(num("days", 14, 1, 60))))
            elif u.path == "/api/windrose":
                self._json(windrose(num("hours", 24, 1, 8784)))
            elif u.path == "/api/records":
                self._json(records())
            elif u.path == "/api/local":
                self._json(local.local_weather())
            elif u.path == "/api/radar":
                self._json(local.radar())
            elif u.path == "/api/cameras":
                self._json(local.cameras())
            elif u.path == "/api/config":
                self._json(local.public_config())
            elif u.path == "/api/health":
                self._json(health())
            else:
                self._send(404, b'{"error":"not found"}', "application/json")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            self._json({"error": str(e)}, 500)

    def do_POST(self):
        # JSON only, and same-origin only: another website open in the browser must not be able
        # to change the settings of a dashboard on the home network.
        origin = self.headers.get("Origin")
        size = int(self.headers.get("Content-Length") or 0)
        if urlparse(self.path).path != "/api/config":
            return self._json({"error": "not found"}, 404)
        if (origin and urlparse(origin).netloc != self.headers.get("Host")) or \
                not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self._json({"error": "forbidden"}, 403)
        if not 0 < size <= 65536:
            return self._json({"error": "bad request size"}, 400)
        try:
            self._json(local.update_config(json.loads(self.rfile.read(size))))
        except (local.UserError, ValueError) as e:
            self._json({"error": str(e)}, 400)
        except Exception as e:
            self._json({"error": f"Could not look that up right now: {e}"}, 502)

    def log_message(self, *args):
        pass


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    con = db()
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript(SCHEMA)
    con.commit()
    con.close()
    local.apply_timezone(local.load_settings().get("location"))
    threading.Thread(target=local.resolve_env_location, daemon=True).start()
    threading.Thread(target=ingest_loop, daemon=True).start()
    print(f"listening on 0.0.0.0:{PORT} data={DATA_DIR}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
