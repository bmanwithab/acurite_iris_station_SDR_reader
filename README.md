# AcuRite Iris 5-in-1 station → local SDR reader + dashboard

One Docker container that listens on 433.92 MHz with an RTL-SDR dongle, decodes
your **AcuRite Iris 5-in-1** weather station with [rtl_433](https://github.com/merbanan/rtl_433),
records every reading in **SQLite**, and serves a mobile-friendly dashboard plus a
JSON API you can point Home Assistant at.

No cloud, no vendor account, no InfluxDB/Grafana stack — one image, one volume, one port.

```
.
├── Dockerfile                 # FROM hertzg/rtl_433:latest + python3  (single image)
├── docker-compose.yml
├── app/
│   ├── entrypoint.sh          # rtl_433 retry loop + web server
│   ├── server.py              # tails rtl433.jsonl -> SQLite; UI + API (stdlib only)
│   └── index.html             # dashboard (single file, no CDN, no external assets)
├── homeassistant/acurite_weather.yaml   # REST sensors for Home Assistant
├── unraid/my-AcuRite-Weather.xml        # Unraid Docker template (optional)
└── tools/diag_iq.sh           # IQ-capture / pulse-analyzer helper for RF debugging
```

## Hardware

- An **RTL-SDR dongle** (RTL2832U + R820T2 / E4000 / R828D … any tuner that covers 433.92 MHz).
  A cheap RTL-SDR Blog V3 or NooElec NESDR SMArt works fine.
- The supplied whip/dipole antenna (each leg ≈ 17 cm for 433.92 MHz).
- The AcuRite Iris 5-in-1 sensor (06004RM / 06014RM / VN1TXC). A **6045M lightning detector**
  and 06002RM room sensors are decoded too if present.
- The display is **not** used: the 06046M display has no network port — the data comes from the
  sensor's own 433 MHz RF.

Put the dongle wherever the display already hears the sensor (next to it is ideal) on a
**USB 2.0** port. No LNA or filter is needed at this range.

## Run it

```bash
git clone <this repo> acurite-weather && cd acurite-weather
docker compose up -d --build
docker compose logs -f          # rtl_433 retries every 10 s until a dongle is present
```

Then open **http://<server>:8787/**.

The container is `privileged` on purpose: Docker snapshots `/dev/bus/usb` at container start,
so without it a dongle plugged in afterwards is invisible inside and rtl_433 loops with
`usb_open error -4`. With it, plug in the dongle at any time and readings appear within ~40 s.
If you prefer a plain `docker run`:

```bash
docker run -d --name AcuRite-Weather --restart unless-stopped \
  --privileged --device /dev/bus/usb:/dev/bus/usb \
  -p 8787:8787 -v "$PWD/data:/data" -e TZ=UTC acurite-weather:local
```

### Unraid

Build the image first (`docker compose up -d --build` in a shell, or `docker build -t acurite-weather:local .`),
then import `unraid/my-AcuRite-Weather.xml` into the Docker tab (or copy it to
`/boot/config/plugins/dockerMan/templates-user/`). Template defaults: port 8787, data path
`/mnt/user/appdata/acurite-weather/data`, timezone `UTC`.

## What the dashboard shows

- Tiles: temperature, humidity, wind speed + direction arrow/cardinal, rain today + last hour,
  battery, lightning (if a 6045M is heard).
- Charts for 1H / 6H / 24H / 7D: temperature, humidity, wind (per-bucket max), rain (per-bucket sum).
- Live/stale pill: green within 180 s, amber when stale. Auto-refresh 10 s. Works offline.

## JSON API

| Endpoint | Returns |
|---|---|
| `GET /api/current` | latest reading: `temp_f, humidity, wind_mph, wind_dir, rain_in` (cumulative counter), `rain_today_in, rain_last_hour_in, battery_ok, age_s, stale, model, lightning{...}` |
| `GET /api/history?hours=24` | `{hours, bucket_s, points:[{ts, temp_f, humidity, wind_mph, wind_dir, rain_in}]}` bucketed to ≤ ~300 points; hours 0.25–720 |
| `GET /api/health` | `{ok, last_message_age_s, rows, jsonl_bytes}` |

Home Assistant: paste `homeassistant/acurite_weather.yaml` into `configuration.yaml` (or a
package) after replacing `YOUR-SERVER-IP`, then reload REST entities. HA's recorder provides
history; `/api/history` is there for dashboards.

### Lightning fields (6045M)

`strike_count` is a **cumulative 8-bit counter** of detection events (non-volatile, wraps
255 → 0) — not "strikes happening now". The API also returns `strikes_last_hour` (counter
delta, mod 256), `storm_dist` (a rough estimate from the last counted event), `active`,
`rfi` (radio-frequency interference flag) and the detector's own `battery_ok`. Treat readings
as unreliable while `rfi` is set or the detector battery is low.

## What the RF carries — and what it doesn't

- Two alternating message types per ~18–36 s cycle: wind + temperature + humidity, and
  wind + direction + rain. The app merges them.
- **No barometric pressure** — that sensor is inside the display, not the outdoor unit.
- Rain is a cumulative 0.01 in counter; the app diffs it (with rollover/reset handling) for
  rain today / last hour.
- rtl_433 emits each 5n1 message 2–3× (repeats) and each 6045M burst ~3× with the same
  timestamp; the ingester dedupes on a signature of the normalised fields.
- The 6045M reports its own indoor temp/humidity/battery; weather fields are filtered to
  `Acurite-5n1` so it can't overwrite the station.

## Ops

```bash
tail -f data/rtl433.jsonl                       # raw decoded messages
docker compose logs -f acurite-weather          # rtl_433 retry lines
sqlite3 data/weather.db "select count(*), max(ts) from messages;"
```

Nothing prunes `rtl433.jsonl` (~1 MB/day) or `weather.db` — add your own retention if you
need it (e.g. `DELETE FROM messages WHERE ts < strftime('%s','now') - 90*86400`). The ingester
tracks its byte offset and restarts from 0 if the JSONL file is truncated.

## Troubleshooting

- **Tuner found, zero decodes.** Prove where the RF dies: stop the container, then
  `docker run --rm --privileged --entrypoint sh acurite-weather:local -c "timeout 70 rtl_433 -d 0 -f 433.92M -R 0 -A -F log"`
  — no pulse lines means nothing reached the tuner: check the antenna, the sensor batteries /
  display readings, and distance. `tools/diag_iq.sh` captures raw IQ and prints burst
  statistics for a quick "is the radio hearing anything" check.
- **`usb_open error -4`** → the container isn't privileged and can't see a hot-plugged dongle.
- **No data in the UI** → `/api/health` still answers; check `data/rtl433.jsonl` is growing.
