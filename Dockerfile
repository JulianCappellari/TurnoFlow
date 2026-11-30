# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS manifests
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
RUN npm ci --ignore-scripts --omit=dev --no-audit --include-workspace-root --workspace @turnoflow/api --workspace @turnoflow/worker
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
RUN npm ci --ignore-scripts --no-audit
COPY tsconfig.json ./
COPY apps/web apps/web
COPY packages/contracts/src packages/contracts/src
RUN npm run build

FROM ghcr.io/nginx/nginx-unprivileged:stable-alpine@sha256:637c35e46af7bc0dd3d3bcf7162e004e13ab3b370fde7cd416e2ac410b5a985a AS web
COPY ops/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build-web /opt/turnoflow/apps/web/dist/ /usr/share/nginx/html/
