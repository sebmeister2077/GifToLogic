# Build from the repository root: docker build -f apps/server/Dockerfile .
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace packages/core --workspace apps/server
COPY packages/core packages/core
COPY apps/server apps/server
RUN npm run build -w packages/core && npm run build -w apps/server \
  && npm prune --omit=dev --workspace packages/core --workspace apps/server

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/core/package.json packages/core/
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
USER node
EXPOSE 8787
CMD ["node", "apps/server/dist/index.js"]
