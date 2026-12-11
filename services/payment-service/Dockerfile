FROM node:24.19.0-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY gateway/package.json gateway/package.json
COPY shared/libraries/runtime/package.json shared/libraries/runtime/package.json
COPY services/identity-service/package.json services/identity-service/package.json
COPY services/event-service/package.json services/event-service/package.json
COPY services/payment-service/package.json services/payment-service/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY shared/libraries/runtime shared/libraries/runtime
COPY services/payment-service services/payment-service
# The Payment build script runs prisma generate before tsc.
RUN npm run build -w @lamu/runtime && npm run build -w @lamu/payment

# Migration job: docker compose --profile payment run --rm payment-migrate
FROM build AS tools
ENV NODE_ENV=production
USER node
CMD ["npm","run","db:deploy","-w","@lamu/payment"]

FROM build AS production-deps
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# One image, two processes: the HTTP service (default CMD) and the worker
# (compose command: node services/payment-service/dist/messaging/worker.main.js).
FROM node:24.19.0-bookworm-slim AS runtime
WORKDIR /app
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/services/payment-service/dist services/payment-service/dist
COPY --from=build /app/services/payment-service/package.json services/payment-service/package.json
COPY --from=build /app/shared/libraries/runtime/dist shared/libraries/runtime/dist
COPY --from=build /app/shared/libraries/runtime/package.json shared/libraries/runtime/package.json
# Messaging validates envelopes against the catalog and schemas at runtime.
COPY shared/contracts/events shared/contracts/events
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node","services/payment-service/dist/main.js"]
