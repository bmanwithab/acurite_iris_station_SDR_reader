FROM hertzg/rtl_433:latest
RUN apk add --no-cache python3 && python3 -c "import sqlite3"
COPY app/server.py app/index.html app/entrypoint.sh /app/
RUN chmod +x /app/entrypoint.sh
ENV DATA_DIR=/data PORT=8787 TZ=UTC
EXPOSE 8787
VOLUME /data
ENTRYPOINT ["/app/entrypoint.sh"]
