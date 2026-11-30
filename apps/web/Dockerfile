FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY packages/rust-core ./packages/rust-core
COPY apps/rust-ops ./apps/rust-ops
RUN cargo build --release --locked -p rust-core && \
    arch="$(uname -m)" && \
    case "$arch" in \
      x86_64) node_arch="x64" ;; \
      aarch64|arm64) node_arch="arm64" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac && \
    mkdir -p /out && \
    cp /app/target/release/librust_core.so "/out/rust-core.linux-${node_arch}-gnu.node"

FROM node:22-bookworm-slim AS base
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates openssl && \
    rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@12.11.2 --activate

FROM base AS builder
WORKDIR /app
COPY . .
COPY --from=rust-builder /out/*.node ./packages/rust-core/
ENV NEXT_PHASE=phase-production-build
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @repo/database run db:generate
RUN pnpm --filter @repo/web run build
RUN mkdir -p /app/apps/web/.next/standalone/packages/rust-core && \
    cp /app/packages/rust-core/*.node /app/apps/web/.next/standalone/packages/rust-core/ && \
    mkdir -p /app/apps/web/.next/standalone/apps/web/.next/server && \
    cp /app/node_modules/.pnpm/@prisma+client*/node_modules/.prisma/client/libquery_engine-*.so.node /app/apps/web/.next/standalone/apps/web/.next/server/ && \
    node -e "const rc = require('/app/apps/web/.next/standalone/apps/web/node_modules/@repo/rust-core'); if (!rc.isNativeBindingAvailable()) { console.error(rc.getNativeBindingStatus()); process.exit(1); }"

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=1536"

# Create unprivileged system group and user
RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs --no-create-home --shell /usr/sbin/nologin nextjs

# Copy read-only standalone runtime assets owned by root:root (not writable by nextjs user)
COPY --from=builder --chown=root:root /app/apps/web/.next/standalone ./
COPY --from=builder --chown=root:root /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=root:root /app/apps/web/public ./apps/web/public

USER nextjs

WORKDIR /app/apps/web
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
