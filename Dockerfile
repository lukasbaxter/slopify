# One image: Node, ffmpeg, and the source. Node runs the TypeScript files
# directly, so there is no build step.
FROM node:26-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg util-linux \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/contract/package.json packages/contract/
COPY server/package.json server/
RUN npm ci --omit=dev

COPY packages packages
COPY server server
COPY plugins plugins
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
# `slopify reset-password` and friends, from `docker exec`.
RUN printf '#!/bin/sh\nexec node /app/server/src/cli.ts "$@"\n' > /usr/local/bin/slopify \
 && chmod +x /usr/local/bin/slopify /usr/local/bin/entrypoint.sh

ENV DATA_DIR=/data MUSIC_DIR=/music PORT=8096
EXPOSE 8096
ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "server/src/main.ts"]
