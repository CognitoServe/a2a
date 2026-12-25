# The A2A server in team mode with the built dashboard (D-038). Used by compose.yaml; see docs/DEPLOYMENT.md.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN npm --prefix server ci --no-audit --no-fund
COPY dashboard/package.json dashboard/package-lock.json dashboard/
RUN npm --prefix dashboard ci --no-audit --no-fund
COPY . .
RUN cd server && npx tsc -p tsconfig.production.json && npm prune --omit=dev --no-audit --no-fund
RUN npm --prefix dashboard run build

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
ENV NODE_ENV=production
# npm, npx, corepack and yarn are not used at run time; removing them drops their bundled packages' known CVEs (D-044).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app/server
COPY --from=build /app/server/package.json ./
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/migrations ./migrations
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/dashboard/dist /app/dashboard/dist
COPY deploy/healthcheck.mjs /app/deploy/healthcheck.mjs
USER node
CMD ["node", "dist/server/src/main.js"]
