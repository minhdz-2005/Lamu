# syntax=docker/dockerfile:1

# Build context is the REPOSITORY ROOT, not frontend/: the app imports
# generated contract types from shared/contracts/http/generated, which lives
# outside frontend/. The workflow sets `context: .` and `file: frontend/Dockerfile`.
FROM node:24-bookworm-slim AS deps
WORKDIR /app/frontend
ENV NEXT_TELEMETRY_DISABLED=1
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
# NEXT_PUBLIC_* values are inlined at build time, so they must be build args.
ARG NEXT_PUBLIC_AUTH_MODE=real
ARG NEXT_PUBLIC_PAYMENT_PROVIDER=none
ARG NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED=true
ARG NEXT_PUBLIC_ORG_COVER_MAX_BYTES=10485760
ARG NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS=60
ARG NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS=5
ENV NEXT_PUBLIC_AUTH_MODE=$NEXT_PUBLIC_AUTH_MODE \
    NEXT_PUBLIC_PAYMENT_PROVIDER=$NEXT_PUBLIC_PAYMENT_PROVIDER \
    NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED=$NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED \
    NEXT_PUBLIC_ORG_COVER_MAX_BYTES=$NEXT_PUBLIC_ORG_COVER_MAX_BYTES \
    NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS=$NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS \
    NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS=$NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS
COPY frontend/ ./
# TypeScript resolves frontend/src/**/../../../shared/... to /app/shared/...
COPY shared/contracts/http/generated /app/shared/contracts/http/generated
RUN npm run build

FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/frontend
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000
COPY --from=production-deps /app/frontend/node_modules ./node_modules
COPY frontend/package.json frontend/package-lock.json ./
COPY --from=build /app/frontend/.next ./.next
COPY --from=build /app/frontend/public ./public
COPY --from=build /app/frontend/next.config.mjs ./next.config.mjs
# `next start` writes the image/ISR cache under .next/cache at runtime.
RUN mkdir -p /app/frontend/.next/cache && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "next", "start", "-H", "0.0.0.0", "-p", "3000"]