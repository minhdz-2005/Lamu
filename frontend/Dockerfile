# syntax=docker/dockerfile:1

# Production image for the Next.js app. The browser only talks to this origin;
# /api/identity/* is proxied server-side to the Gateway at IDENTITY_GATEWAY_URL.
FROM node:24-bookworm-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
# NEXT_PUBLIC_* values are inlined at build time, so they must be build args.
ARG NEXT_PUBLIC_AUTH_MODE=real
ARG NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED=true
ARG NEXT_PUBLIC_ORG_COVER_MAX_BYTES=10485760
ARG NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS=60
ARG NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS=5
ENV NEXT_PUBLIC_AUTH_MODE=$NEXT_PUBLIC_AUTH_MODE \
    NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED=$NEXT_PUBLIC_MEDIA_UPLOAD_ENABLED \
    NEXT_PUBLIC_ORG_COVER_MAX_BYTES=$NEXT_PUBLIC_ORG_COVER_MAX_BYTES \
    NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS=$NEXT_PUBLIC_RECOVERY_COOLDOWN_SECONDS \
    NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS=$NEXT_PUBLIC_MOCK_PAYMENT_DELAY_SECONDS
COPY . .
RUN npm run build

FROM deps AS production-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000
COPY --from=production-deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/next.config.mjs ./next.config.mjs
# `next start` writes the image/ISR cache under .next/cache at runtime.
RUN mkdir -p /app/.next/cache && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "next", "start", "-H", "0.0.0.0", "-p", "3000"]