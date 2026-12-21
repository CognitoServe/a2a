# The A2A server in team mode with the built dashboard (D-038). Used by compose.yaml; see docs/DEPLOYMENT.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN npm --prefix server ci --no-audit --no-fund
COPY dashboard/package.json dashboard/package-lock.json dashboard/
RUN npm --prefix dashboard ci --no-audit --no-fund
COPY . .
RUN cd server && npx tsc -p tsconfig.production.json && npm prune --omit=dev --no-audit --no-fund
RUN npm --prefix dashboard run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/server
COPY --from=build /app/server/package.json ./
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/migrations ./migrations
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/dashboard/dist /app/dashboard/dist
COPY deploy/healthcheck.mjs /app/deploy/healthcheck.mjs
USER node
CMD ["node", "dist/server/src/main.js"]
