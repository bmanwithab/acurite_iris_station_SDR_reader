#!/bin/sh
cd /tmp
rm -f /tmp/*.cu8
rtl_433 -d 0 -f 100M -R 0 -S all -T 5 >/dev/null 2>&1
rtl_433 -d 0 -f 433.92M -R 0 -S all -T 6 >/dev/null 2>&1
ls -la /tmp/*.cu8 2>/dev/null
python3 - <<'PY'
import glob, statistics
for f in sorted(glob.glob('/tmp/*.cu8')):
    d = open(f, 'rb').read()
    I = d[0::2]
    n = len(I)
    chunks = [I[i:i+25000] for i in range(0, n, 25000)]
    stds = [statistics.pstdev(c) for c in chunks if len(c) > 100]
    if not stds:
        print(f, "no data", len(d)); continue
    print(f, "bytes", len(d), "stdI", round(statistics.pstdev(I), 1),
          "chunk_std min/med/max", round(min(stds), 1), round(statistics.median(stds), 1), round(max(stds), 1))
PY
