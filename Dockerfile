# One image: Node, ffmpeg, and the source. Node runs the server's TypeScript
# files directly; only the web app is built, in a stage of its own, so its
# build tools stay out of the image.
FROM node:26-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contract/package.json packages/contract/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY packages packages
COPY web web
RUN npm run -s build -w web

FROM node:26-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg util-linux \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/contract/package.json packages/contract/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev -w server -w packages/contract

COPY packages packages
COPY server server
COPY plugins plugins
COPY --from=web /app/web/dist web/dist
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
# `slopify reset-password` and friends, from `docker exec`.
RUN printf '#!/bin/sh\nexec node /app/server/src/cli.ts "$@"\n' > /usr/local/bin/slopify \
 && chmod +x /usr/local/bin/slopify /usr/local/bin/entrypoint.sh

ENV DATA_DIR=/data MUSIC_DIR=/music PORT=8096
EXPOSE 8096
ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "server/src/main.ts"]
