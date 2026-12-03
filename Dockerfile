FROM node:22-slim AS browser-assets
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY scripts/prepare-ffmpeg.mjs scripts/prepare-ffmpeg.mjs
RUN npm run prepare:ffmpeg

FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8080 \
    APP_BASE_URL=http://127.0.0.1:8080

WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
RUN groupadd --gid 10001 puremp3 \
    && useradd --uid 10001 --gid puremp3 --no-create-home puremp3 \
    && mkdir /data \
    && chown puremp3:puremp3 /data
COPY --chown=puremp3:puremp3 server.py /app/server.py
COPY --chown=puremp3:puremp3 public/ /app/public/
COPY --from=browser-assets --chown=puremp3:puremp3 /build/public/vendor/ /app/public/vendor/

USER 10001:10001
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["python", "-c", "import os, urllib.parse, urllib.request; r = urllib.request.Request('http://127.0.0.1:' + os.environ['PORT'] + '/api/health', headers={'Host': urllib.parse.urlsplit(os.environ['APP_BASE_URL']).netloc}); urllib.request.urlopen(r, timeout=3).close()"]
ENTRYPOINT ["python", "server.py"]
