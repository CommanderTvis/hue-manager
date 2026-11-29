# syntax=docker/dockerfile:1
#
# Builds the web client and compiles the server into a single executable, then ships both on a
# distroless glibc base. Used by `docker compose up --build` and by CI.

FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json vite.config.ts ./
COPY src src
COPY test test

# Commit hash shown by the web client (git isn't available in the image); passed by CI.
ARG BUILD_COMMIT=unknown
ENV BUILD_COMMIT=$BUILD_COMMIT
# The end-to-end tests run once more against the compiled executable: bundling can break what
# works from source.
RUN bun run typecheck && bun test && bun run build && HUE_BIN=dist/hue-manager bun test test/app.test.ts

# Fixed-purpose HTTP healthcheck; the runtime has no shell or curl.
FROM gcc:15 AS healthcheck
COPY container/healthcheck.c /tmp/healthcheck.c
RUN gcc -static -Os -s -Wall -Wextra -Werror -o /tmp/healthcheck /tmp/healthcheck.c \
    && mkdir -p /runtime-data

FROM gcr.io/distroless/cc-debian13
LABEL org.opencontainers.image.source=https://github.com/CommanderTvis/hue-manager
WORKDIR /app

# Only /app/data needs write access; Compose makes the root filesystem read-only.
COPY --from=healthcheck --chown=1001:1001 /runtime-data/ /app/data/
COPY --from=healthcheck --chmod=0755 /tmp/healthcheck /app/healthcheck
COPY --from=build /app/dist/hue-manager /app/server
COPY --from=build /app/dist/web /app/web
USER 1001:1001

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD ["/app/healthcheck"]

ENTRYPOINT ["/app/server"]
