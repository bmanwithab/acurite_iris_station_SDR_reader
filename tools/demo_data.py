#!/usr/bin/env python3
"""Fill an EMPTY data directory with made-up AcuRite readings, to try the dashboard without a dongle.

    python3 tools/demo_data.py /tmp/demo && DATA_DIR=/tmp/demo python3 app/server.py

The newest reading is a few seconds old, so the page shows "live" for three minutes.
"""
import json
import math
import os
import random
import sys
import time

out = sys.argv[1] if len(sys.argv) > 1 else sys.exit(__doc__)
days = int(sys.argv[2]) if len(sys.argv) > 2 else 40
os.makedirs(out, exist_ok=True)
path = os.path.join(out, "rtl433.jsonl")
if os.path.exists(path) or os.path.exists(os.path.join(out, "weather.db")):
    sys.exit(f"{out} already holds station data; refusing to touch it")
random.seed(7)
now = int(time.time())
rain, wind, wdir = 12.40, 4.0, 290.0
with open(path, "w") as f:
    for t in range(now - days * 86400, now, 72):
        d = t / 86400
        hour = (time.localtime(t).tm_hour + time.localtime(t).tm_min / 60)
        storm = max(0, math.sin(d * 1.1) * math.sin(d * 0.37 + 1) - .55) * 2.2
        temp = 41 + 9 * math.sin(d * .45) + 11 * math.cos((hour - 15) / 24 * 2 * math.pi) * (1 - storm * .5) + random.gauss(0, .25)
        hum = min(99, max(14, 88 - (temp - 25) * 1.2 + storm * 40 + random.gauss(0, 1)))
        wind = max(0, wind + random.gauss(0, 1.1) + (5 + 6 * storm + 3 * math.sin(hour / 24 * 6.3 - 2) - wind) * .06)
        wdir = (wdir + random.gauss(0, 9) + (290 - 120 * storm - wdir) * .02) % 360
        if random.random() < storm * .35:
            rain += .01
        base = {"time": str(t), "model": "Acurite-5n1", "channel": "A", "id": 1234, "battery_ok": 1}
        f.write(json.dumps({**base, "message_type": 56, "wind_avg_mi_h": round(wind, 1),
                            "temperature_F": round(temp, 1), "humidity": round(hum)}) + "\n")
        f.write(json.dumps({**base, "time": str(t + 18), "message_type": 49, "wind_avg_mi_h": round(wind, 1),
                            "wind_dir_deg": round(wdir / 22.5) % 16 * 22.5, "rain_in": round(rain, 2)}) + "\n")
print(f"wrote {days} days of demo readings to {path}")
