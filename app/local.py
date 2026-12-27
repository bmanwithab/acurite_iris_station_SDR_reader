"""Localized data from public services: NWS forecast/observations/alerts, NEXRAD scans, cameras.

Stdlib only. Everything is fetched server-side and cached, so many open dashboards cost the
upstream services one request. Each part fails on its own: with no internet the station's
own readings still work and the last good public data is served until it is refreshed.
"""
import calendar
import json
import math
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

DATA_DIR = os.environ.get("DATA_DIR", "/data")
SETTINGS = os.path.join(DATA_DIR, "settings.json")
UA = "acurite-iris-dashboard"
WINDY_KEY = os.environ.get("WINDY_API_KEY", "").strip()
NWS = "https://api.weather.gov"
IEM = "https://mesonet.agron.iastate.edu"
ENV_TZ = os.environ.get("TZ", "")

STATES = dict(p.split(":") for p in (
    "AL:Alabama,AK:Alaska,AZ:Arizona,AR:Arkansas,CA:California,CO:Colorado,CT:Connecticut,DE:Delaware,"
    "DC:District of Columbia,FL:Florida,GA:Georgia,HI:Hawaii,ID:Idaho,IL:Illinois,IN:Indiana,IA:Iowa,"
    "KS:Kansas,KY:Kentucky,LA:Louisiana,ME:Maine,MD:Maryland,MA:Massachusetts,MI:Michigan,MN:Minnesota,"
    "MS:Mississippi,MO:Missouri,MT:Montana,NE:Nebraska,NV:Nevada,NH:New Hampshire,NJ:New Jersey,"
    "NM:New Mexico,NY:New York,NC:North Carolina,ND:North Dakota,OH:Ohio,OK:Oklahoma,OR:Oregon,"
    "PA:Pennsylvania,RI:Rhode Island,SC:South Carolina,SD:South Dakota,TN:Tennessee,TX:Texas,UT:Utah,"
    "VT:Vermont,VA:Virginia,WA:Washington,WV:West Virginia,WI:Wisconsin,WY:Wyoming,PR:Puerto Rico").split(","))


class UserError(Exception):
    """A problem the person at the dashboard can fix; the message is shown to them."""


# ---------------------------------------------------------------- fetch + cache

def fetch(url, headers=None, timeout=20):
    req = Request(url, headers={"User-Agent": UA, "Accept": "application/geo+json, application/json", **(headers or {})})
    with urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


_cache = {}      # key -> [value, good_until, has_value]
_locks = {}
_guard = threading.Lock()
RETRY_S = 60


def cached(key, ttl, fn):
    """fn() at most every ttl seconds. On failure keep serving the last good value."""
    with _guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        hit = _cache.get(key)
        now = time.time()
        if hit and now < hit[1]:
            if hit[2]:
                return hit[0]
            raise hit[0]
        try:
            value = fn()
        except Exception as e:
            if hit and hit[2]:
                hit[1] = now + RETRY_S
                return hit[0]
            _cache[key] = [e, now + RETRY_S, False]
            raise
        _cache[key] = [value, now + ttl, True]
        return value


# ---------------------------------------------------------------- settings

_settings_lock = threading.Lock()


def load_settings():
    try:
        with open(SETTINGS) as f:
            s = json.load(f)
            return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(s):
    tmp = SETTINGS + ".tmp"
    with open(tmp, "w") as f:
        json.dump(s, f, indent=2)
    os.replace(tmp, SETTINGS)


def apply_timezone(loc):
    """'Rain today' and daily highs need local midnight. Follow the location unless TZ was set."""
    tz = (loc or {}).get("tz")
    if tz and ENV_TZ in ("", "UTC", "Etc/UTC") and os.path.exists("/usr/share/zoneinfo/" + tz):
        os.environ["TZ"] = tz
        time.tzset()


def geocode(q):
    q = q.strip()
    m = re.fullmatch(r"(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)", q)
    if m:
        lat, lon = float(m[1]), float(m[2])
        if abs(lat) > 90 or abs(lon) > 180:
            raise UserError("Those coordinates are out of range. Use latitude, longitude.")
        return {"lat": lat, "lon": lon, "name": None}
    if re.fullmatch(r"\d{5}(-\d{4})?", q):
        try:
            p = fetch("https://api.zippopotam.us/us/" + q[:5])["places"][0]
        except HTTPError as e:
            if e.code == 404:
                raise UserError(f"No US ZIP code {q[:5]} found.")
            raise
        return {"lat": float(p["latitude"]), "lon": float(p["longitude"]),
                "name": f'{p["place name"]}, {p["state abbreviation"]}'}
    city, _, state = (x.strip() for x in q.partition(","))
    if len(city) < 2:
        raise UserError("Enter a ZIP code, a City, ST or latitude, longitude.")
    res = fetch("https://geocoding-api.open-meteo.com/v1/search?" + urlencode(
        {"name": city, "count": 50, "countryCode": "US"})).get("results") or []
    if state:
        want = STATES.get(state.upper(), state).lower()
        res = [r for r in res if (r.get("admin1") or "").lower() == want]
    if not res:
        raise UserError(f"Could not find “{q}”. Try a ZIP code or latitude, longitude.")
    r = res[0]
    return {"lat": r["latitude"], "lon": r["longitude"], "name": f'{r["name"]}, {r.get("admin1", "")}'.strip(", ")}


def resolve_location(q):
    loc = geocode(q)
    loc["lat"], loc["lon"] = round(loc["lat"], 4), round(loc["lon"], 4)
    try:
        p = fetch(f'{NWS}/points/{loc["lat"]},{loc["lon"]}')["properties"]
    except HTTPError as e:
        if e.code == 404:
            raise UserError("The National Weather Service has no forecast there. The local panels cover the US only.")
        raise
    rel = p["relativeLocation"]["properties"]
    loc["name"] = loc["name"] or f'{rel["city"]}, {rel["state"]}'
    loc.update(grid=[p["gridId"], p["gridX"], p["gridY"]], tz=p.get("timeZone"), radar=p.get("radarStation"))
    return loc


def location():
    s = load_settings()
    if s.get("location"):
        return s["location"]
    q = os.environ.get("LOCATION", "").strip()
    if not q:
        return None
    loc = cached("env-location", 86400, lambda: resolve_location(q))
    with _settings_lock:
        s = load_settings()
        if not s.get("location"):
            s["location"] = loc
            save_settings(s)
    apply_timezone(loc)
    return loc


def resolve_env_location():
    """At startup: turn LOCATION into coordinates and a time zone, retrying until the network is up."""
    while True:
        try:
            location()
            return
        except UserError as e:
            print("LOCATION:", e, flush=True)
            return
        except Exception:
            time.sleep(RETRY_S)


def public_config():
    err = None
    try:
        loc = location()
    except Exception as e:
        loc, err = None, f"LOCATION could not be resolved: {e}"
    return {"location": loc, "custom_cameras": load_settings().get("custom_cameras", []),
            "windy": bool(WINDY_KEY), "error": err}


def update_config(body):
    if not isinstance(body, dict):
        raise UserError("Expected a JSON object.")
    loc = cams = None
    if body.get("location"):
        loc = resolve_location(str(body["location"])[:100])
    if "custom_cameras" in body:
        cams = []
        for c in (body["custom_cameras"] or [])[:24]:
            url = str(c.get("url", "")).strip()
            if not is_web(url):
                raise UserError(f"“{url[:60]}” is not an http(s) image address.")
            cams.append({"name": str(c.get("name") or "My camera")[:60], "url": url[:1000]})
    with _settings_lock:
        s = load_settings()
        if loc:
            s["location"] = loc
        if cams is not None:
            s["custom_cameras"] = cams
        save_settings(s)
    if loc:
        apply_timezone(loc)
    return public_config()


# ---------------------------------------------------------------- weather

def qv(p, k, f=lambda v: v, nd=1):
    v = (p.get(k) or {}).get("value")
    return None if v is None else round(f(v), nd)


def c2f(c):
    return c * 9 / 5 + 32


def iso_ts(s):
    """RFC 3339 -> epoch seconds."""
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$", s or "")
    if not m:
        return None
    t = calendar.timegm(time.strptime(m[1], "%Y-%m-%dT%H:%M")) + int(m[2] or 0)
    z = m[3]
    if z and z != "Z":
        off = int(z[1:3]) * 3600 + int(z[-2:]) * 60
        t += off if z[0] == "-" else -off
    return t


def loc_key(loc):
    return f'{loc["lat"]},{loc["lon"]}'


def miles(la1, lo1, la2, lo2):
    a, b = math.radians(la1), math.radians(la2)
    h = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 7918 * math.asin(math.sqrt(min(1, h)))


def grid_url(loc):
    g = loc["grid"]
    return f"{NWS}/gridpoints/{g[0]}/{g[1]},{g[2]}"


def get_observation(loc):
    """Nearest airport/NWS station with a recent temperature: sky condition, pressure, visibility."""
    stations = cached("stations:" + loc_key(loc), 86400, lambda: fetch(grid_url(loc) + "/stations?limit=6"))
    for st in stations["features"][:5]:
        sp = st["properties"]
        try:
            obs = fetch(f'{NWS}/stations/{sp["stationIdentifier"]}/observations?limit=40')["features"]
        except Exception:
            continue
        rows = [o["properties"] for o in obs]
        cur = next((r for r in rows if qv(r, "temperature") is not None and r.get("textDescription")), None)
        ts = iso_ts(cur["timestamp"]) if cur else None
        if not ts or time.time() - ts > 3 * 3600:
            continue
        press = []
        for r in reversed(rows):
            v = qv(r, "barometricPressure", lambda x: x / 3386.389, 2)
            if v is not None and time.time() - iso_ts(r["timestamp"]) < 86400:
                press.append([iso_ts(r["timestamp"]), v])
        lon, lat = st["geometry"]["coordinates"]
        return {
            "station": sp["stationIdentifier"], "station_name": sp["name"], "ts": ts,
            "distance_mi": round(miles(loc["lat"], loc["lon"], lat, lon), 1),
            "text": cur["textDescription"],
            "temp_f": qv(cur, "temperature", c2f), "dewpoint_f": qv(cur, "dewpoint", c2f),
            "humidity": qv(cur, "relativeHumidity", nd=0),
            "wind_mph": qv(cur, "windSpeed", lambda v: v * .621371),
            "gust_mph": qv(cur, "windGust", lambda v: v * .621371), "wind_dir": qv(cur, "windDirection", nd=0),
            "pressure_inhg": press[-1][1] if press else None, "pressure_history": press,
            "visibility_mi": qv(cur, "visibility", lambda v: v / 1609.34),
        }
    raise RuntimeError("no nearby station is reporting")


def slim_period(p):
    return {
        "name": p["name"], "ts": iso_ts(p["startTime"]), "end": iso_ts(p["endTime"]), "date": p["startTime"][:10],
        "day": p["isDaytime"], "temp_f": p["temperature"], "pop": qv(p, "probabilityOfPrecipitation", nd=0) or 0,
        "wind": p["windSpeed"], "wind_dir": p["windDirection"], "text": p["shortForecast"],
        "detail": p["detailedForecast"],
    }


def get_periods(loc, path):
    return [slim_period(p) for p in fetch(grid_url(loc) + path)["properties"]["periods"]]


def get_alerts(loc):
    keep = ("event", "severity", "headline", "description", "instruction", "senderName")
    out = []
    for f in fetch(f'{NWS}/alerts/active?point={loc["lat"]},{loc["lon"]}')["features"]:
        p = f["properties"]
        out.append({**{k: p.get(k) for k in keep}, "ends": iso_ts(p.get("ends") or p.get("expires"))})
    rank = ["Extreme", "Severe", "Moderate", "Minor"]
    return sorted(out, key=lambda a: rank.index(a["severity"]) if a["severity"] in rank else 9)


def gather(parts):
    """Run {name: fn} in parallel -> (results, {name: error})."""
    out, errors = {}, {}
    with ThreadPoolExecutor(max_workers=max(1, len(parts))) as ex:
        for name, fut in {n: ex.submit(f) for n, f in parts.items()}.items():
            try:
                out[name] = fut.result()
            except Exception as e:
                out[name], errors[name] = None, str(e)
    return out, errors


def local_weather():
    loc = location()
    if not loc:
        return {"configured": False}
    k = loc_key(loc)
    out, errors = gather({
        "observation": lambda: cached("obs:" + k, 300, lambda: get_observation(loc)),
        "hourly": lambda: cached("hourly:" + k, 1200, lambda: get_periods(loc, "/forecast/hourly"))[:72],
        "daily": lambda: cached("daily:" + k, 1800, lambda: get_periods(loc, "/forecast")),
        "alerts": lambda: cached("alerts:" + k, 120, lambda: get_alerts(loc)),
    })
    return {"configured": True, "location": loc, "now": int(time.time()), **out, "errors": errors}


# ---------------------------------------------------------------- radar

def radar():
    """Tile-layer names (Iowa Environmental Mesonet) for the last ~hour of scans."""
    loc = location()
    if not loc:
        return {"configured": False}
    site = (loc.get("radar") or "")[1:]   # KFTG -> FTG
    now = time.time()

    def scans(product):
        def go():
            stamp = lambda t: time.strftime("%Y-%m-%dT%H:%MZ", time.gmtime(t))
            d = fetch(f"{IEM}/json/radar.py?" + urlencode({
                "operation": "list", "radar": site, "product": product,
                "start": stamp(now - 5400), "end": stamp(now)}))
            ts = [iso_ts(s["ts"]) for s in d.get("scans", [])][-9:]
            return [{"ts": t, "layer": f"ridge::{site}-{product}-" + time.strftime("%Y%m%d%H%M", time.gmtime(t))} for t in ts]
        return cached(f"radar:{site}:{product}", 120, go)

    out, errors = gather({"reflectivity": lambda: scans("N0B"), "velocity": lambda: scans("N0S")} if site else {})
    last = int(now - 300) // 300 * 300    # the mosaic is published every 5 min, a few minutes late
    mosaic = [{"ts": t, "layer": "ridge::USCOMP-N0Q-" + time.strftime("%Y%m%d%H%M", time.gmtime(t))}
              for t in range(last - 3600, last + 1, 600)]
    return {"configured": True, "station": loc.get("radar"), "tiles": IEM + "/cache/tile.py/1.0.0/{layer}/{z}/{x}/{y}.png",
            "layers": {"reflectivity": out.get("reflectivity") or [], "velocity": out.get("velocity") or [],
                       "mosaic": mosaic}, "errors": errors}


# ---------------------------------------------------------------- cameras

def is_web(u):
    return bool(re.match(r"https?://[^\s\"'<>]+$", u or ""))


def cam(source, name, lat, lon, image, link, ts=None, bust=True, thumb=None, wide=False):
    return {"source": source, "name": name, "lat": float(lat), "lon": float(lon), "image": image,
            "thumb": thumb or image, "link": link, "ts": ts, "bust": bust, "wide": wide}


def cams_usgs(loc):
    """USGS National Imagery Management System: ~1000 river/stream cameras nationwide."""
    out = []
    for c in cached("usgs", 1800, lambda: fetch("https://api.waterdata.usgs.gov/nims/v0/cameras", timeout=60)):
        ts = iso_ts(c.get("newestImageDT"))
        if c.get("hideCam") or not c.get("smallDir") or not c.get("lat") or not ts or time.time() - ts > 86400:
            continue
        cid = c["camId"]
        out.append(cam("USGS", c.get("camName") or cid, c["lat"], c["lng"], f'{c["smallDir"]}{cid}_newest.jpg',
                       "https://apps.usgs.gov/hivis/camera/" + quote(cid), ts))
    return out


def cams_buoy(loc):
    """NOAA National Data Buoy Center BuoyCAMs (coasts and Great Lakes)."""
    base = "https://www.ndbc.noaa.gov"
    return [cam("NOAA buoy", b["name"], b["lat"], b["lng"], f'{base}/images/buoycam/{b["img"]}',
                f'{base}/station_page.php?station={b["id"]}', bust=False, wide=True)
            for b in cached("buoy", 900, lambda: fetch(base + "/buoycams.php")) if b.get("img")]


def cams_iowa(loc):
    """Iowa Environmental Mesonet webcams (Iowa and its borders)."""
    if not (39 < loc["lat"] < 45 and -98 < loc["lon"] < -89):
        return []
    nets, _ = gather({n: (lambda n=n: cached("iem:" + n, 300, lambda: fetch(
        f"{IEM}/geojson/webcam.geojson?network={n}"))) for n in ("KCCI", "KCRG", "ISUC")})
    out = []
    for d in nets.values():
        for f in (d or {}).get("features", []):
            p, (lon, lat) = f["properties"], f["geometry"]["coordinates"]
            out.append(cam("Iowa Mesonet", p["name"], lat, lon, p["imgurl"], IEM + "/current/webcam.php",
                           iso_ts(p["utc_valid"]), bust=False))
    return out


def cams_caltrans(loc):
    """Caltrans highway cameras."""
    if not (32 < loc["lat"] < 42.5 and -125 < loc["lon"] < -114):
        return []

    def go(d):
        return fetch(f"https://cwwp2.dot.ca.gov/data/d{d}/cctv/cctvStatusD{d:02}.json", timeout=60)["data"]
    data, _ = gather({d: (lambda d=d: cached(f"caltrans:{d}", 43200, lambda: go(d))) for d in range(1, 13)})
    out = []
    for rows in data.values():
        for r in rows or []:
            c = r["cctv"]
            l, img = c["location"], c["imageData"]["static"]["currentImageURL"]
            if c.get("inService") == "true" and is_web(img) and l["latitude"]:
                out.append(cam("Caltrans", l["locationName"], l["latitude"], l["longitude"], img,
                               "https://cwwp2.dot.ca.gov/vm/iframemap.htm"))
    return out


def cams_windy(loc):
    """Windy.com webcams; needs a free key in WINDY_API_KEY. Image links expire, so cache briefly."""
    if not WINDY_KEY:
        return []
    d = cached("windy:" + loc_key(loc), 300, lambda: fetch(
        "https://api.windy.com/webcams/api/v3/webcams?" + urlencode(
            {"nearby": f'{loc["lat"]},{loc["lon"]},100', "limit": 24, "include": "images,location,urls"}),
        {"x-windy-api-key": WINDY_KEY, "Accept": "application/json"}))
    return [cam("Windy", w["title"], w["location"]["latitude"], w["location"]["longitude"],
                w["images"]["current"]["preview"], w["urls"]["detail"], iso_ts(w.get("lastUpdatedOn")), bust=False)
            for w in d["webcams"]]


def cameras():
    loc = location()
    mine = [{"source": "Yours", "name": c["name"], "image": c["url"], "thumb": c["url"], "link": c["url"],
             "lat": None, "lon": None, "ts": None, "bust": True, "wide": False, "distance_mi": None}
            for c in load_settings().get("custom_cameras", [])]
    if not loc:
        return {"configured": False, "cameras": mine, "errors": {}}
    out, errors = gather({n: (lambda f=f: f(loc)) for n, f in (
        ("USGS", cams_usgs), ("NOAA buoy", cams_buoy), ("Iowa Mesonet", cams_iowa),
        ("Caltrans", cams_caltrans), ("Windy", cams_windy))})
    found = [c for part in out.values() for c in part or []]
    for c in found:
        c["distance_mi"] = round(miles(loc["lat"], loc["lon"], c["lat"], c["lon"]), 1)
    found = sorted((c for c in found if c["distance_mi"] <= 120 and is_web(c["image"])), key=lambda c: c["distance_mi"])
    return {"configured": True, "cameras": mine + found[:18], "errors": errors}
