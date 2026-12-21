#!/bin/sh
# Single-container entrypoint: rtl_433 (with retry so a late dongle plug works) + web app.
DATA_DIR=${DATA_DIR:-/data}
mkdir -p "$DATA_DIR"

(
  n=0
  while true; do
    rtl_433 -d 0 -f 433.92M -C customary -M time:unix:usec:utc -F "json:$DATA_DIR/rtl433.jsonl" >/tmp/rtl433.log 2>&1
    rc=$?
    n=$((n + 1))
    if [ $((n % 30)) -eq 1 ]; then
      echo "rtl_433 exited rc=$rc (attempt $n): $(tail -n 1 /tmp/rtl433.log)" >&2
    fi
    sleep 10
  done
) &

exec python3 /app/server.py
