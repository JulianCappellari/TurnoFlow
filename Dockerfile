# syntax=docker/dockerfile:1
FROM node:24-alpine AS manifests
WORKDIR /opt/turnoflow
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/ai-policy/package.json packages/ai-policy/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/

FROM manifests AS backend
RUN npm ci --omit=dev --no-audit --include-workspace-root --workspace @turnoflow/api --workspace @turnoflow/worker
COPY tsconfig.json ./
COPY packages packages
USER node
ENV NODE_ENV=production

FROM backend AS api
COPY apps/api/src apps/api/src
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]

FROM backend AS worker
COPY apps/worker/src apps/worker/src
CMD ["node", "--import", "tsx", "apps/worker/src/main.ts"]

FROM backend AS migrate
CMD ["node", "--import", "tsx", "packages/db/src/cli-migrate.ts"]

FROM manifests AS build-web
RUN npm ci --no-audit
COPY tsconfig.json ./
COPY apps/web apps/web
COPY packages/contracts/src packages/contracts/src
RUN npm run build

FROM ghcr.io/nginx/nginx-unprivileged:stable-alpine AS web
COPY ops/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build-web /opt/turnoflow/apps/web/dist/ /usr/share/nginx/html/
