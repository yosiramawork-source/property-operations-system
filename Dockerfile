# One image for every process (api, worker, poller, migrate). Node 24 runs the
# TypeScript sources directly (type stripping), so there is no build step and
# the image holds exactly the code that the tests ran against.
FROM node:24.19.0-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations

RUN mkdir -p /data/attachments /data/backups && chown -R node:node /data
ENV ATTACHMENT_DIR=/data/attachments

# Never run as root inside the container.
USER node

CMD ["node", "scripts/serve.ts"]
