# syntax=docker/dockerfile:1

# deps
FROM node:22-bookworm-slim AS deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# build
FROM node:22-bookworm-slim AS builder

WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Builds both dist/stdio.js (tsup) and .next/standalone (Next.js).
RUN npm run build

# run
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3001 \
    HOSTNAME=0.0.0.0 \
    PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
    PDFPOST_MCP_ARTIFACT_DIR=/tmp/pdfpost-mcp-artifacts \
    PDFPOST_MCP_OUTPUT_DIR=/app/output

RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs nextjs \
    && mkdir -p /tmp/pdfpost-mcp-artifacts /app/output \
    && chown -R nextjs:nodejs /tmp/pdfpost-mcp-artifacts /app/output

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/dist ./dist

USER nextjs

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3001/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
