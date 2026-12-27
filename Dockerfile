FROM hertzg/rtl_433:latest
RUN apk add --no-cache python3 tzdata && python3 -c "import sqlite3"
COPY app/ /app/
RUN chmod +x /app/entrypoint.sh
ENV DATA_DIR=/data PORT=8787 TZ=UTC
EXPOSE 8787
VOLUME /data
ENTRYPOINT ["/app/entrypoint.sh"]
